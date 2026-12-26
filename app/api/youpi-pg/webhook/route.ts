import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  beginTrackedRequest,
  recordPaymentTelemetry,
  recordRouteMetric,
  recordSecurityAlert,
  recordWebhookEvent,
} from '@/lib/enterprise-resilience';
import { getRuntimeYoupiPgConfig, verifyYoupiWebhookRequest } from '@/lib/youpi-pg';

export const dynamic = 'force-dynamic';

export async function GET() {
  const cfg = await getRuntimeYoupiPgConfig();
  return NextResponse.json(
    {
      ok: cfg.configured,
      provider: 'Youpi PG',
      mode: cfg.mode,
      verificationMode: cfg.verificationMode,
      webhookSecretConfigured: cfg.webhookSecretConfigured,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function POST(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/youpi-pg/webhook', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  };

  try {
    const cfg = await getRuntimeYoupiPgConfig();
    if (!cfg.webhookSecret) {
      return finish(
        { error: 'YOUPI_PG_WEBHOOK_SECRET or YOUPI_PG_API_KEY is not configured.' },
        503,
      );
    }

    const rawBody = await req.text();
    const signatureHeader = req.headers.get('x-gateway-signature') || '';
    const timestampHeader = req.headers.get('x-gateway-timestamp');
    const deliveryIdHeader = req.headers.get('x-gateway-delivery');

    const ip =
      req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      req.headers.get('x-real-ip')?.trim() ||
      'unknown';

    let payload: Record<string, unknown>;
    try {
      payload = verifyYoupiWebhookRequest({
        rawBody,
        signatureHeader,
        timestampHeader,
        deliveryIdHeader,
        secret: cfg.webhookSecret,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Invalid Youpi PG webhook signature.';
      recordSecurityAlert('WEBHOOK_SIGNATURE', ip, reason);
      return finish({ error: reason }, 401);
    }

    const event = String(payload.event || 'payment.updated');
    const orderId = String(payload.orderId || '');
    const paymentId = String(payload.paymentId || '');
    const deliveryId =
      deliveryIdHeader?.trim() ||
      String(payload.deliveryId || '') ||
      crypto
        .createHash('sha256')
        .update(`${event}:${orderId}:${rawBody}`)
        .digest('hex')
        .slice(0, 32);

    const eventUpper = event.toUpperCase();
    const status = String(payload.status || '').toUpperCase();
    const settlementState = String(payload.settlementState || '').toUpperCase();
    const dedup = recordWebhookEvent({
      eventId: deliveryId,
      event,
      ...(orderId ? { orderId } : {}),
      ...(paymentId ? { paymentId } : {}),
      receivedAtIso: new Date().toISOString(),
      status: 'PROCESSED',
      attempts: 1,
      payloadSummary: `${event} | order=${orderId || 'N/A'} | status=${status || settlementState || 'N/A'}`,
    });

    if (!dedup.duplicate) {
      if (
        eventUpper === 'RECONCILED' ||
        eventUpper === 'PAYMENT.SUCCESS' ||
        settlementState === 'RECONCILED' ||
        status === 'RECONCILED' ||
        status === 'SUCCESS'
      ) {
        recordPaymentTelemetry('success');
      } else if (
        eventUpper === 'FAILED' ||
        eventUpper === 'EXPIRED' ||
        eventUpper === 'CANCELLED' ||
        eventUpper === 'PAYMENT.FAILED' ||
        status === 'FAILED' ||
        status === 'EXPIRED' ||
        status === 'CANCELLED'
      ) {
        recordPaymentTelemetry('failure');
      }
    }

    return finish({
      ok: true,
      status: 'PROCESSED',
      duplicate: dedup.duplicate,
      event,
      orderId: orderId || null,
    });
  } catch {
    return finish({ error: 'Malformed Youpi PG webhook payload.' }, 400);
  }
}
