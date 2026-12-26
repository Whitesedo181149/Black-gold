import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';
import {
  beginTrackedRequest,
  recordPaymentTelemetry,
  recordRouteMetric,
  recordSystemError,
} from '@/lib/enterprise-resilience';
import {
  getPaymentTransactionDoc,
  isVerifiedAdminFromToken,
  updatePaymentTransactionDoc,
} from '@/lib/firestore-rest';
import { isValidUtr, normalizeUtr } from '@/lib/youpi-pg-shared';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/youpi-pg/refund', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  };

  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';
    const isAdmin = await isVerifiedAdminFromToken(authUser.uid, authUser.email, bearerToken);
    if (!isAdmin) {
      return finish({ error: 'Super Admin privileges required for UPI refunds.' }, 403);
    }

    const body = (await req.json().catch(() => ({}))) as {
      orderId?: string;
      amount?: number;
      reason?: string;
      refundUtr?: string;
    };

    const orderId = String(body.orderId || '').trim();
    if (!orderId || !/^[a-zA-Z0-9_-]{1,128}$/.test(orderId)) {
      return finish({ error: 'Valid orderId is required.' }, 400);
    }

    const tx = await getPaymentTransactionDoc(bearerToken, orderId);
    if (!tx) {
      return finish({ error: 'Payment transaction record not found.' }, 404);
    }

    if (
      tx.refundStatus === 'COMPLETED' ||
      tx.status === 'REFUND_COMPLETED' ||
      tx.status === 'REFUND_PROCESSING' ||
      Boolean(tx.refundId)
    ) {
      return finish(
        {
          error: `Refund has already been recorded for order ${orderId} (${tx.refundId || tx.refundStatus}).`,
        },
        409,
      );
    }

    if (tx.status !== 'PAYMENT_SUCCESSFUL' && tx.status !== 'PAYMENT_PROCESSING') {
      return finish(
        { error: `Only successful or processing orders can be refunded (current status: ${tx.status}).` },
        400,
      );
    }

    const refundAmount =
      typeof body.amount === 'number' && Number.isFinite(body.amount) && body.amount > 0
        ? Math.min(tx.amount, Math.round(body.amount * 100) / 100)
        : tx.amount;
    if (refundAmount <= 0) {
      return finish({ error: 'Refund amount must be greater than zero.' }, 400);
    }

    const reason =
      String(body.reason || '').trim().slice(0, 300) ||
      'Admin UPI refund initiated via Youpi PG ledger.';
    const rawRefundUtr = String(body.refundUtr || '').trim();
    if (rawRefundUtr && !isValidUtr(rawRefundUtr)) {
      return finish({ error: 'Refund UTR format is invalid.' }, 400);
    }
    const cleanRefundUtr = rawRefundUtr ? normalizeUtr(rawRefundUtr) : '';

    const refundId = cleanRefundUtr
      ? `YPREF-${cleanRefundUtr.slice(0, 20)}`
      : `YPREF-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    const nextStatus = cleanRefundUtr ? 'REFUND_COMPLETED' : 'REFUND_PROCESSING';
    const nextRefundStatus = cleanRefundUtr ? 'COMPLETED' : 'PROCESSING';

    const updateRes = await updatePaymentTransactionDoc(bearerToken, orderId, {
      status: { stringValue: nextStatus },
      refundId: { stringValue: refundId.slice(0, 80) },
      refundAmount: { doubleValue: refundAmount },
      refundReason: { stringValue: reason },
      refundStatus: { stringValue: nextRefundStatus },
      escalatedToAdmin: { booleanValue: false },
    });

    if (!updateRes.ok) {
      recordPaymentTelemetry('refund_failure');
      return finish({ error: updateRes.errorText || 'Failed to record refund in Firestore.' }, 500);
    }

    recordPaymentTelemetry('refund_success');

    return finish({
      ok: true,
      orderId,
      refundId,
      refundAmount,
      refundStatus: nextRefundStatus,
      status: nextStatus,
      reason,
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return finish({ error: err.message }, err.status);
    }
    const msg = err instanceof Error ? err.message : 'Unable to process Youpi PG refund.';
    recordSystemError('/api/youpi-pg/refund', 'ERROR', msg);
    return finish({ error: msg }, 500);
  }
}
