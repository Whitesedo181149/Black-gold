import { NextRequest, NextResponse } from 'next/server';
import {
  beginTrackedRequest,
  checkRateLimit,
  recordPaymentTelemetry,
  recordRouteMetric,
  recordSecurityAlert,
  recordWebhookAuditEvent,
} from '@/lib/enterprise-resilience';
import {
  GATEWAY_CANCELLED_STATUSES,
  GATEWAY_FAILURE_STATUSES,
  GATEWAY_SUCCESS_STATUSES,
  getPaymentGatewayConfig,
  isWebhookReplay,
  normalizeExternalGatewayPayload,
  recordServerPaymentConfirmation,
  reserveUtrForOrder,
  verifyPayQFormWebhookHmac,
  verifyWebhookHmacSignature,
} from '@/lib/payment-gateway';
import { normalizeUtrNumber, sanitizeOrderId } from '@/lib/payment-shared';

export const dynamic = 'force-dynamic';

function getClientIp(req: NextRequest): string {
  return (
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip')?.trim() ||
    'unknown'
  ).slice(0, 64);
}

export async function POST(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/payments/webhook', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  };

  try {
    const ip = getClientIp(req);
    const rl = await checkRateLimit(`pay:wh:${ip}`, 120, 60_000);
    if (!rl.allowed) {
      recordSecurityAlert('RATE_LIMIT', ip, 'Webhook endpoint rate limit exceeded');
      return finish({ status: 'rate_limited', error: 'Rate limit exceeded.' }, 429);
    }

    const cfg = getPaymentGatewayConfig();
    if (!cfg.webhookSecretConfigured) {
      recordPaymentTelemetry('webhook_rejected');
      recordWebhookAuditEvent({
        eventId: 'unconfigured',
        orderId: 'unknown',
        status: 'UNCONFIGURED',
        verified: false,
        reason: 'PAYMENT_WEBHOOK_SECRET not configured',
      });
      return finish(
        { status: 'error', error: 'Webhook secret is not configured on the server.' },
        503,
      );
    }

    const rawBody = await req.text();
    if (!rawBody || rawBody.length > 65_536) {
      recordPaymentTelemetry('webhook_rejected');
      return finish({ status: 'error', error: 'Invalid webhook payload size.' }, 400);
    }

    const contentType = (req.headers.get('content-type') || '').toLowerCase();
    const looksLikeJson = rawBody.trim().startsWith('{');

    let orderId = '';
    let gatewayOrderId = '';
    let gatewayPaymentId = '';
    let rawStatus = '';
    let isSuccess = false;
    let isFailure = false;
    let isCancelled = false;
    let amount = 0;
    let currency = 'INR';
    let utr = '';
    let failureReason = '';
    let eventId = '';

    if (!looksLikeJson || contentType.includes('application/x-www-form-urlencoded')) {
      // PayQ Standard Form-Urlencoded Webhook with `hash` HMAC-SHA256
      const formCheck = verifyPayQFormWebhookHmac(rawBody);
      if (!formCheck.verified) {
        recordPaymentTelemetry('webhook_rejected');
        recordSecurityAlert(
          'WEBHOOK_SIGNATURE',
          ip,
          'Rejected PayQ webhook due to missing or invalid HMAC hash',
        );
        recordWebhookAuditEvent({
          eventId: 'invalid-sig',
          orderId: sanitizeOrderId(formCheck.fields.order_id || formCheck.fields.orderId || 'unknown'),
          status: 'REJECTED',
          verified: false,
          reason: 'Invalid HMAC hash',
        });
        return finish({ status: 'invalid_signature', error: 'Invalid webhook signature.' }, 401);
      }

      const f = formCheck.fields;
      const r = formCheck.nestedResult;
      orderId = sanitizeOrderId(f.order_id || f.orderId || r.orderId || r.order_id || '');
      gatewayOrderId = sanitizeOrderId(r.orderId || f.order_id || f.orderId || '');
      rawStatus = (r.txnStatus || r.status || f.status || '').trim().toUpperCase();
      isSuccess = GATEWAY_SUCCESS_STATUSES.has(rawStatus);
      isCancelled = !isSuccess && GATEWAY_CANCELLED_STATUSES.has(rawStatus);
      isFailure = !isSuccess && !isCancelled && (GATEWAY_FAILURE_STATUSES.has(rawStatus) || rawStatus === 'FAILURE');
      const parsedAmt = Number(f.amount || r.amount || 0);
      amount = Number.isFinite(parsedAmt) ? parsedAmt : 0;
      utr = normalizeUtrNumber(f.utr || r.utr || '');
      failureReason = (r.resultInfo || f.message || '').slice(0, 200);
      eventId = sanitizeOrderId(`${orderId}_${rawStatus}_${utr || 'notx'}`);
    } else {
      const signatureHeader =
        req.headers.get('x-gateway-signature') ||
        req.headers.get('x-webhook-signature') ||
        req.headers.get('x-signature') ||
        req.headers.get('x-hub-signature-256') ||
        '';
      const signatureV2 = req.headers.get('x-gateway-signature-v2') || '';
      const timestampHeader = req.headers.get('x-gateway-timestamp') || '';

      if (
        !verifyWebhookHmacSignature(rawBody, signatureHeader, {
          signatureV2,
          timestampHeader,
        })
      ) {
        recordPaymentTelemetry('webhook_rejected');
        recordSecurityAlert(
          'WEBHOOK_SIGNATURE',
          ip,
          'Rejected JSON webhook due to missing or invalid HMAC signature',
        );
        recordWebhookAuditEvent({
          eventId: 'invalid-sig',
          orderId: 'unknown',
          status: 'REJECTED',
          verified: false,
          reason: 'Invalid HMAC signature',
        });
        return finish({ status: 'invalid_signature', error: 'Invalid webhook signature.' }, 401);
      }

      const rawPayload = JSON.parse(rawBody) as Record<string, unknown>;
      const normalized = normalizeExternalGatewayPayload(rawPayload, 0);
      const headerEvent = (req.headers.get('x-gateway-event') || '').trim().toUpperCase();
      rawStatus = normalized.rawStatus || headerEvent;
      isSuccess = normalized.isSuccess;
      isCancelled = normalized.isCancelled;
      isFailure = normalized.isFailure;
      orderId = normalized.orderId || sanitizeOrderId(normalized.gatewayOrderId);
      gatewayOrderId = sanitizeOrderId(normalized.gatewayOrderId);
      gatewayPaymentId = normalized.gatewayPaymentId;
      amount = Number.isFinite(normalized.amount) ? normalized.amount : 0;
      utr = normalized.utrNumber;
      failureReason = normalized.failureReason;
      currency =
        typeof rawPayload.currency === 'string'
          ? rawPayload.currency.trim().toUpperCase()
          : 'INR';
      const deliveryIdHeader = req.headers.get('x-gateway-delivery-id') || '';
      eventId = sanitizeOrderId(
        String(
          deliveryIdHeader ||
            rawPayload.eventId ||
            rawPayload.event_id ||
            `${orderId}_${rawStatus || 'evt'}`,
        ),
      );
    }

    if (!orderId || !rawStatus) {
      return finish({ status: 'error', error: 'Webhook missing order_id or status.' }, 400);
    }

    if (await isWebhookReplay(eventId)) {
      return finish({ status: 'success', received: true, duplicate: true, orderId, eventId });
    }

    if (isSuccess && utr) {
      const utrRes = await reserveUtrForOrder(utr, orderId, 'webhook');
      if (!utrRes.ok) {
        recordSecurityAlert(
          'PAYMENT_ANOMALY',
          ip,
          `Webhook duplicate UTR ${utr} for ${orderId} (already bound to ${utrRes.conflictOrderId})`,
        );
        return finish({ status: 'conflict', error: 'Duplicate UTR detected in webhook.' }, 409);
      }
    }

    if (isSuccess || isFailure || isCancelled) {
      const mappedStatus = isSuccess
        ? 'PAYMENT_SUCCESSFUL'
        : isCancelled
          ? 'PAYMENT_CANCELLED'
          : 'PAYMENT_FAILED';
      const conf = {
        orderId,
        status: mappedStatus as 'PAYMENT_SUCCESSFUL' | 'PAYMENT_FAILED' | 'PAYMENT_CANCELLED',
        amount,
        currency,
        gatewayOrderId: gatewayOrderId || undefined,
        gatewayPaymentId: gatewayPaymentId || undefined,
        ...(utr ? { utrNumber: utr } : {}),
        ...((isFailure || isCancelled) && failureReason ? { failureReason } : {}),
        verifiedAtIso: new Date().toISOString(),
        source: 'WEBHOOK' as const,
      };
      await recordServerPaymentConfirmation(conf);
      if (gatewayOrderId && gatewayOrderId !== orderId) {
        await recordServerPaymentConfirmation({
          ...conf,
          orderId: gatewayOrderId,
        });
      }
    }

    recordPaymentTelemetry('webhook_verified');
    if (isSuccess) recordPaymentTelemetry('payment_confirmed');
    else if (isFailure || isCancelled) recordPaymentTelemetry('payment_failed');

    recordWebhookAuditEvent({
      eventId,
      orderId,
      status: rawStatus,
      verified: true,
    });

    return finish({
      status: 'success',
      received: true,
      verified: true,
      orderId,
      eventId,
      mappedStatus: isSuccess
        ? 'PAYMENT_SUCCESSFUL'
        : isCancelled
          ? 'PAYMENT_CANCELLED'
          : isFailure
            ? 'PAYMENT_FAILED'
            : rawStatus,
    });
  } catch {
    return finish({ status: 'error', error: 'Malformed webhook payload.' }, 400);
  }
}
