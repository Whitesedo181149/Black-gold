import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';
import {
  beginTrackedRequest,
  CircuitOpenError,
  fetchWithResilience,
  recordPaymentTelemetry,
  recordRouteMetric,
  recordSystemError,
} from '@/lib/enterprise-resilience';
import {
  getPaymentTransactionDoc,
  isVerifiedAdminFromToken,
  updatePaymentTransactionDoc,
} from '@/lib/firestore-rest';
import { getRazorpayBasicAuthHeader, getRazorpayConfig } from '@/lib/razorpay-config';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();

  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/razorpay/refund', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status });
  };

  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';

    const adminAuthorized = await isVerifiedAdminFromToken(
      authUser.uid,
      authUser.email,
      bearerToken,
    );
    if (!adminAuthorized) {
      return finish({ error: 'Super Admin privileges are required to issue refunds.' }, 403);
    }

    const cfg = getRazorpayConfig();
    if (!cfg.configured) {
      return finish({ error: 'Razorpay API keys are not configured.' }, 503);
    }

    const body = (await req.json()) as {
      orderId?: unknown;
      amount?: unknown;
      reason?: unknown;
    };
    const orderId = typeof body.orderId === 'string' ? body.orderId.trim() : '';
    const reason =
      typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 300)
        : 'Admin-approved refund';

    if (!orderId) {
      return finish({ error: 'orderId is required to initiate a refund.' }, 400);
    }

    const tx = await getPaymentTransactionDoc(bearerToken, orderId);
    if (!tx) {
      return finish({ error: 'Payment transaction record not found.' }, 404);
    }
    if (!tx.razorpayPaymentId) {
      return finish(
        { error: 'No captured Razorpay payment ID exists on this transaction.' },
        400,
      );
    }

    // Duplicate refund guard
    if (
      tx.refundId ||
      tx.refundStatus === 'INITIATED' ||
      tx.refundStatus === 'PROCESSING' ||
      tx.refundStatus === 'COMPLETED'
    ) {
      return finish(
        {
          error: `Duplicate refund blocked: Refund (${tx.refundId || tx.refundStatus}) already exists for order ${orderId}.`,
          duplicateBlocked: true,
        },
        409,
      );
    }

    if (tx.status !== 'PAYMENT_SUCCESSFUL' && tx.status !== 'REFUND_FAILED') {
      return finish(
        { error: `Only successful payments can be refunded (current status: ${tx.status}).` },
        400,
      );
    }

    const requestedAmount =
      typeof body.amount === 'number' && Number.isFinite(body.amount) && body.amount > 0
        ? Math.min(tx.amount, Math.round(body.amount * 100) / 100)
        : tx.amount;

    const refundSubunits = Math.round(requestedAmount * 100);
    if (refundSubunits < 100 || refundSubunits > Math.round(tx.amount * 100)) {
      return finish(
        { error: `Refund amount must be between 1.00 and ${tx.amount} ${tx.currency}.` },
        400,
      );
    }

    // Mark REFUND_INITIATED before calling gateway to block concurrent clicks
    await updatePaymentTransactionDoc(bearerToken, orderId, {
      status: { stringValue: 'REFUND_INITIATED' },
      refundStatus: { stringValue: 'INITIATED' },
      refundAmount: { doubleValue: requestedAmount },
      refundReason: { stringValue: reason },
    });

    const idempotencyKey = crypto
      .createHash('sha256')
      .update(`refund:${orderId}:${tx.razorpayPaymentId}:${refundSubunits}`)
      .digest('hex')
      .slice(0, 36);

    const authHeader = getRazorpayBasicAuthHeader(cfg);
    const rzpRes = await fetchWithResilience(
      'razorpay',
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(tx.razorpayPaymentId)}/refund`,
      {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
          'X-Razorpay-Idempotency': idempotencyKey,
        },
        body: JSON.stringify({
          amount: refundSubunits,
          speed: 'normal',
          notes: {
            orderId,
            drawId: tx.drawId,
            adminUid: authUser.uid,
            reason,
          },
          receipt: `rf_${orderId.slice(0, 24)}`,
        }),
      },
      { timeoutMs: 8000, idempotent: false },
    );

    const rzpBody = (await rzpRes.json()) as {
      id?: string;
      status?: string;
      amount?: number;
      error?: { description?: string };
    };

    if (!rzpRes.ok || !rzpBody.id) {
      const errMsg = rzpBody.error?.description || 'Razorpay refund request was rejected.';
      recordPaymentTelemetry('refund_failure');
      await updatePaymentTransactionDoc(bearerToken, orderId, {
        status: { stringValue: 'REFUND_FAILED' },
        refundStatus: { stringValue: 'FAILED' },
        failureReason: { stringValue: errMsg.slice(0, 400) },
      });
      return finish({ error: errMsg }, 502);
    }

    const processedNow = rzpBody.status === 'processed';
    const nextStatus = processedNow ? 'REFUND_COMPLETED' : 'REFUND_PROCESSING';
    const nextRefundStatus = processedNow ? 'COMPLETED' : 'PROCESSING';

    await updatePaymentTransactionDoc(
      bearerToken,
      orderId,
      {
        status: { stringValue: nextStatus },
        refundStatus: { stringValue: nextRefundStatus },
        refundId: { stringValue: rzpBody.id.slice(0, 80) },
        refundAmount: { doubleValue: (rzpBody.amount ?? refundSubunits) / 100 },
        refundReason: { stringValue: reason },
      },
      true,
    );

    recordPaymentTelemetry('refund_success');

    return finish({
      ok: true,
      orderId,
      refundId: rzpBody.id,
      refundAmount: (rzpBody.amount ?? refundSubunits) / 100,
      currency: tx.currency,
      status: nextStatus,
      refundStatus: nextRefundStatus,
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return finish({ error: err.message }, err.status);
    }
    if (err instanceof CircuitOpenError) {
      return finish({ error: err.message }, 503);
    }
    recordSystemError(
      '/api/razorpay/refund',
      'ERROR',
      err instanceof Error ? err.message : 'Refund API error',
    );
    return finish({ error: 'Unable to initiate Razorpay refund.' }, 500);
  }
}
