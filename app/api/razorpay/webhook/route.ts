import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  beginTrackedRequest,
  fetchWithResilience,
  recordPaymentTelemetry,
  recordRouteMetric,
  recordSecurityAlert,
  recordSystemError,
  recordWebhookEvent,
} from '@/lib/enterprise-resilience';
import { extractClientIp } from '@/lib/login-rate-limit';
import {
  getRazorpayBasicAuthHeader,
  getRazorpayConfig,
  verifyRazorpayWebhookBodySignature,
} from '@/lib/razorpay-config';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface RazorpayWebhookPayload {
  event?: string;
  payload?: {
    payment?: {
      entity?: { id?: string; order_id?: string; status?: string; amount?: number; method?: string };
    };
    order?: { entity?: { id?: string; status?: string; amount?: number } };
    refund?: {
      entity?: { id?: string; payment_id?: string; status?: string; amount?: number };
    };
  };
}

const VALID_PAY_ID_RE = /^pay_[A-Za-z0-9]{6,64}$/;
const VALID_ORDER_ID_RE = /^order_[A-Za-z0-9]{6,64}$/;
const VALID_REFUND_ID_RE = /^rfnd_[A-Za-z0-9]{6,64}$/;

async function verifyEventViaRazorpayApiKey(params: {
  event: string;
  orderId?: string;
  paymentId?: string;
  refundId?: string;
  basicAuth: string;
}): Promise<{ ok: boolean; reason?: string }> {
  const { event, orderId, paymentId, refundId, basicAuth } = params;

  if (refundId && VALID_REFUND_ID_RE.test(refundId)) {
    const res = await fetchWithResilience(
      'razorpay',
      `https://api.razorpay.com/v1/refunds/${encodeURIComponent(refundId)}`,
      { headers: { Authorization: basicAuth } },
      { timeoutMs: 6000, maxRetries: 1, idempotent: true },
    );
    if (!res.ok) {
      return { ok: false, reason: `Razorpay API Key check failed for refund ${refundId}.` };
    }
    const rzpRefund = (await res.json()) as { id?: string; payment_id?: string; status?: string };
    if (rzpRefund.id !== refundId || (paymentId && rzpRefund.payment_id !== paymentId)) {
      return { ok: false, reason: 'Refund record mismatch against Razorpay API.' };
    }
    if (event === 'refund.processed' && rzpRefund.status !== 'processed') {
      return { ok: false, reason: `Refund status is ${rzpRefund.status}, expected processed.` };
    }
    if (event === 'refund.failed' && rzpRefund.status !== 'failed') {
      return { ok: false, reason: `Refund status is ${rzpRefund.status}, expected failed.` };
    }
    return { ok: true };
  }

  if (paymentId && VALID_PAY_ID_RE.test(paymentId)) {
    const res = await fetchWithResilience(
      'razorpay',
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
      { headers: { Authorization: basicAuth } },
      { timeoutMs: 6000, maxRetries: 1, idempotent: true },
    );
    if (!res.ok) {
      return { ok: false, reason: `Razorpay API Key check failed for payment ${paymentId}.` };
    }
    const rzpPayment = (await res.json()) as { id?: string; order_id?: string; status?: string };
    if (rzpPayment.id !== paymentId || (orderId && rzpPayment.order_id !== orderId)) {
      return { ok: false, reason: 'Payment/Order mismatch against Razorpay API.' };
    }
    if (
      (event === 'payment.captured' || event === 'order.paid') &&
      rzpPayment.status !== 'captured' &&
      rzpPayment.status !== 'authorized'
    ) {
      return {
        ok: false,
        reason: `Razorpay payment status is ${rzpPayment.status}, not captured/authorized.`,
      };
    }
    if (event === 'payment.failed' && rzpPayment.status !== 'failed') {
      return { ok: false, reason: `Razorpay payment status is ${rzpPayment.status}, not failed.` };
    }
    return { ok: true };
  }

  if (orderId && VALID_ORDER_ID_RE.test(orderId)) {
    const res = await fetchWithResilience(
      'razorpay',
      `https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}`,
      { headers: { Authorization: basicAuth } },
      { timeoutMs: 6000, maxRetries: 1, idempotent: true },
    );
    if (!res.ok) {
      return { ok: false, reason: `Razorpay API Key check failed for order ${orderId}.` };
    }
    const rzpOrder = (await res.json()) as { id?: string; status?: string };
    if (rzpOrder.id !== orderId) {
      return { ok: false, reason: 'Order ID mismatch against Razorpay API.' };
    }
    if (event === 'order.paid' && rzpOrder.status !== 'paid') {
      return { ok: false, reason: `Razorpay order status is ${rzpOrder.status}, expected paid.` };
    }
    return { ok: true };
  }

  return { ok: false, reason: 'Event missing valid Razorpay order, payment, or refund ID.' };
}

export async function GET() {
  const cfg = getRazorpayConfig();
  return NextResponse.json(
    {
      ok: cfg.configured,
      provider: 'Razorpay',
      configured: cfg.configured,
      mode: cfg.mode,
      verificationMode: cfg.verificationMode,
    },
    {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      },
    },
  );
}

export async function POST(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  const ip = extractClientIp(req);

  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/razorpay/webhook', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status });
  };

  try {
    const cfg = getRazorpayConfig();
    const signature = (req.headers.get('x-razorpay-signature') || '').trim();
    const rawBody = await req.text();

    let verifiedVia: 'WEBHOOK_SECRET' | 'API_KEY_DIRECT' = 'API_KEY_DIRECT';

    if (cfg.webhookSecretConfigured && signature) {
      if (!/^[a-f0-9]{64}$/i.test(signature)) {
        recordSecurityAlert(
          'WEBHOOK_SIGNATURE',
          ip,
          'Malformed X-Razorpay-Signature header on webhook.',
        );
        return finish({ error: 'Invalid webhook signature format.' }, 401);
      }

      const expectedSig = crypto
        .createHmac('sha256', cfg.webhookSecret)
        .update(rawBody)
        .digest('hex');

      const sigBuf = Buffer.from(signature.toLowerCase(), 'hex');
      const expBuf = Buffer.from(expectedSig.toLowerCase(), 'hex');
      const sdkValid = verifyRazorpayWebhookBodySignature(rawBody, signature, cfg.webhookSecret);
      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf) || !sdkValid) {
        recordSecurityAlert(
          'WEBHOOK_SIGNATURE',
          ip,
          'Rejected forged Razorpay webhook with mismatched HMAC-SHA256 signature.',
        );
        return finish({ error: 'Webhook signature verification failed.' }, 401);
      }
      verifiedVia = 'WEBHOOK_SECRET';
    } else if (!cfg.configured) {
      recordSystemError(
        '/api/razorpay/webhook',
        'WARN',
        'Received Razorpay callback while RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET are unconfigured.',
      );
      return finish(
        { error: 'Razorpay API keys (RAZORPAY_KEY_ID & RAZORPAY_KEY_SECRET) are not configured.' },
        503,
      );
    }

    const parsed = JSON.parse(rawBody) as RazorpayWebhookPayload;
    const event = parsed.event || 'unknown';
    const payment = parsed.payload?.payment?.entity;
    const order = parsed.payload?.order?.entity;
    const refund = parsed.payload?.refund?.entity;

    const orderId = payment?.order_id || order?.id;
    const paymentId = payment?.id || refund?.payment_id;
    const refundId = refund?.id;

    // When operating without a dedicated webhook secret, validate the event directly
    // against Razorpay's servers using RAZORPAY_KEY_ID + RAZORPAY_KEY_SECRET.
    if (verifiedVia === 'API_KEY_DIRECT') {
      const apiCheck = await verifyEventViaRazorpayApiKey({
        event,
        orderId,
        paymentId,
        refundId,
        basicAuth: getRazorpayBasicAuthHeader(cfg),
      });
      if (!apiCheck.ok) {
        recordSecurityAlert(
          'WEBHOOK_SIGNATURE',
          ip,
          apiCheck.reason || 'Rejected unverified Razorpay event during API Key verification.',
        );
        return finish(
          { error: apiCheck.reason || 'Razorpay API Key verification rejected this event.' },
          401,
        );
      }
    }

    const headerEventId = (req.headers.get('x-razorpay-event-id') || '').trim();
    const dedupId =
      headerEventId ||
      crypto
        .createHash('sha256')
        .update(`${event}:${orderId || ''}:${paymentId || ''}:${refundId || ''}:${rawBody}`)
        .digest('hex')
        .slice(0, 48);

    const { duplicate } = recordWebhookEvent({
      eventId: dedupId,
      event,
      orderId,
      paymentId,
      refundId,
      receivedAtIso: new Date().toISOString(),
      status: 'PROCESSED',
      attempts: 1,
      payloadSummary: JSON.stringify({
        event,
        verifiedVia,
        orderId,
        paymentId,
        refundId,
        status: payment?.status || refund?.status || order?.status,
      }).slice(0, 240),
    });

    if (duplicate) {
      return finish({ ok: true, duplicateIgnored: true, eventId: dedupId, verifiedVia });
    }

    if (event === 'payment.captured' || event === 'order.paid') {
      recordPaymentTelemetry('success');
    } else if (event === 'payment.failed') {
      recordPaymentTelemetry('failure');
    } else if (event === 'refund.processed') {
      recordPaymentTelemetry('refund_success');
    } else if (event === 'refund.failed') {
      recordPaymentTelemetry('refund_failure');
    }

    return finish({
      ok: true,
      verified: true,
      verifiedVia,
      eventId: dedupId,
      event,
      orderId,
      paymentId,
      refundId,
    });
  } catch (err) {
    recordSystemError(
      '/api/razorpay/webhook',
      'ERROR',
      err instanceof Error ? err.message : 'Webhook processing failure',
    );
    return finish({ error: 'Unable to process Razorpay event payload.' }, 400);
  }
}
