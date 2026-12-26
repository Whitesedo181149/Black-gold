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
  getPaymentGatewayConfig,
  isWebhookReplay,
  recordServerPaymentConfirmation,
  reserveUtrForOrder,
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
      return finish({ error: 'Rate limit exceeded.' }, 429);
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
        { error: 'Webhook secret is not configured on the server.' },
        503,
      );
    }

    const rawBody = await req.text();
    if (!rawBody || rawBody.length > 65_536) {
      recordPaymentTelemetry('webhook_rejected');
      return finish({ error: 'Invalid webhook payload size.' }, 400);
    }

    const signatureHeader =
      req.headers.get('x-webhook-signature') ||
      req.headers.get('x-youpi-signature') ||
      req.headers.get('x-signature') ||
      req.headers.get('x-hub-signature-256') ||
      '';

    if (!verifyWebhookHmacSignature(rawBody, signatureHeader)) {
      recordPaymentTelemetry('webhook_rejected');
      recordSecurityAlert(
        'WEBHOOK_SIGNATURE',
        ip,
        'Rejected payment webhook due to missing or invalid HMAC signature',
      );
      recordWebhookAuditEvent({
        eventId: 'invalid-sig',
        orderId: 'unknown',
        status: 'REJECTED',
        verified: false,
        reason: 'Invalid HMAC signature',
      });
      return finish({ error: 'Invalid webhook signature.' }, 401);
    }

    const payload = JSON.parse(rawBody) as {
      eventId?: unknown;
      event_id?: unknown;
      orderId?: unknown;
      order_id?: unknown;
      gatewayOrderId?: unknown;
      paymentId?: unknown;
      payment_id?: unknown;
      status?: unknown;
      amount?: unknown;
      currency?: unknown;
      utr?: unknown;
      utrNumber?: unknown;
      reason?: unknown;
    };

    const orderId = sanitizeOrderId(
      String(payload.orderId || payload.order_id || ''),
    );
    const eventId = sanitizeOrderId(
      String(payload.eventId || payload.event_id || `${orderId}_${payload.status || 'evt'}`),
    );
    const rawStatus = String(payload.status || '').trim().toUpperCase();
    const amount = Number(payload.amount || 0);
    const currency = typeof payload.currency === 'string' ? payload.currency.trim().toUpperCase() : 'INR';
    const utr = normalizeUtrNumber(
      String(payload.utrNumber || payload.utr || ''),
    );

    if (!orderId || !rawStatus) {
      return finish({ error: 'Webhook missing orderId or status.' }, 400);
    }

    if (await isWebhookReplay(eventId)) {
      return finish({ received: true, duplicate: true, orderId, eventId });
    }

    const isSuccess = [
      'SUCCESS',
      'COMPLETED',
      'PAID',
      'CAPTURED',
      'PAYMENT_SUCCESSFUL',
      'SETTLED',
    ].includes(rawStatus);
    const isFailure = ['FAILED', 'EXPIRED', 'CANCELLED', 'PAYMENT_FAILED', 'DECLINED'].includes(
      rawStatus,
    );

    if (isSuccess && utr) {
      const utrRes = await reserveUtrForOrder(utr, orderId, 'webhook');
      if (!utrRes.ok) {
        recordSecurityAlert(
          'PAYMENT_ANOMALY',
          ip,
          `Webhook duplicate UTR ${utr} for ${orderId} (already bound to ${utrRes.conflictOrderId})`,
        );
        return finish({ error: 'Duplicate UTR detected in webhook.' }, 409);
      }
    }

    if (isSuccess || isFailure) {
      await recordServerPaymentConfirmation({
        orderId,
        status: isSuccess ? 'PAYMENT_SUCCESSFUL' : 'PAYMENT_FAILED',
        amount: Number.isFinite(amount) ? amount : 0,
        currency,
        gatewayOrderId:
          typeof payload.gatewayOrderId === 'string' ? payload.gatewayOrderId.slice(0, 128) : undefined,
        gatewayPaymentId:
          typeof (payload.paymentId || payload.payment_id) === 'string'
            ? String(payload.paymentId || payload.payment_id).slice(0, 128)
            : undefined,
        ...(utr ? { utrNumber: utr } : {}),
        ...(isFailure && typeof payload.reason === 'string'
          ? { failureReason: payload.reason.slice(0, 200) }
          : {}),
        verifiedAtIso: new Date().toISOString(),
        source: 'WEBHOOK',
      });
    }

    recordPaymentTelemetry('webhook_verified');
    if (isSuccess) recordPaymentTelemetry('payment_confirmed');
    else if (isFailure) recordPaymentTelemetry('payment_failed');

    recordWebhookAuditEvent({
      eventId,
      orderId,
      status: rawStatus,
      verified: true,
    });

    return finish({
      received: true,
      verified: true,
      orderId,
      eventId,
      mappedStatus: isSuccess ? 'PAYMENT_SUCCESSFUL' : isFailure ? 'PAYMENT_FAILED' : rawStatus,
    });
  } catch {
    return finish({ error: 'Malformed webhook payload.' }, 400);
  }
}
