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
  getFirestoreDocWithToken,
  isVerifiedAdminFromToken,
  readNum,
  readStr,
  writeFirestoreDocWithToken,
} from '@/lib/firestore-rest';
import { getServerToken } from '@/lib/server-token';
import {
  callExternalPaymentGateway,
  getPaymentGatewayConfig,
} from '@/lib/payment-gateway';
import { sanitizeOrderId } from '@/lib/payment-shared';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/payments/refund', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  };

  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';
    const isAdmin = await isVerifiedAdminFromToken(authUser.uid, authUser.email, bearerToken);
    if (!isAdmin) {
      return finish({ error: 'Super Admin privileges required to process refunds.' }, 403);
    }

    const body = (await req.json().catch(() => ({}))) as {
      orderId?: unknown;
      refundAmount?: unknown;
      refundReason?: unknown;
      refundUtr?: unknown;
    };

    const orderId = sanitizeOrderId(typeof body.orderId === 'string' ? body.orderId : '');
    if (!orderId) {
      return finish({ error: 'Valid orderId is required.' }, 400);
    }

    const txDoc = await getFirestoreDocWithToken('paymentTransactions', orderId, bearerToken);
    if (!txDoc?.fields) {
      return finish({ error: 'Payment order not found.' }, 404);
    }

    const f = txDoc.fields;
    const status = readStr(f.status);
    const paidAmount = readNum(f.amount);
    const currency = readStr(f.currency) || 'INR';

    if (status === 'REFUND_COMPLETED') {
      return finish({ error: 'Refund has already been completed for this order.' }, 409);
    }
    if (status !== 'PAYMENT_SUCCESSFUL' && status !== 'REFUND_INITIATED') {
      return finish(
        { error: `Only confirmed paid orders can be refunded (current status: ${status}).` },
        409,
      );
    }

    const requestedAmt =
      typeof body.refundAmount === 'number' || typeof body.refundAmount === 'string'
        ? Number(body.refundAmount)
        : paidAmount;
    const refundAmount = Math.round(requestedAmt * 100) / 100;
    if (!Number.isFinite(refundAmount) || refundAmount <= 0 || refundAmount > paidAmount + 0.01) {
      return finish(
        { error: `Refund amount must be between 1 and ${paidAmount} ${currency}.` },
        400,
      );
    }

    const refundReason =
      typeof body.refundReason === 'string' && body.refundReason.trim()
        ? body.refundReason.trim().slice(0, 200)
        : 'Admin initiated refund';
    const manualRefundUtr =
      typeof body.refundUtr === 'string' ? body.refundUtr.trim().slice(0, 64) : '';

    let refundId = `BG-RFD-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    let nextStatus = manualRefundUtr ? 'REFUND_COMPLETED' : 'REFUND_INITIATED';
    let refundStatus = manualRefundUtr ? 'PROCESSED_MANUAL' : 'INITIATED';

    const cfg = getPaymentGatewayConfig();
    if (cfg.externalGatewayConfigured) {
      const gwRefund = await callExternalPaymentGateway<Record<string, unknown>>(
        '/orders/refund',
        {
          method: 'POST',
          body: {
            orderId,
            gatewayOrderId: readStr(f.gatewayOrderId) || undefined,
            paymentId: readStr(f.gatewayPaymentId) || undefined,
            amount: refundAmount,
            currency,
            reason: refundReason,
          },
          idempotent: true,
        },
      );
      if (gwRefund.ok && gwRefund.data) {
        if (typeof gwRefund.data.refundId === 'string') {
          refundId = gwRefund.data.refundId.slice(0, 128);
        }
        const gwRStatus = String(gwRefund.data.status || '').toUpperCase();
        nextStatus = gwRStatus === 'COMPLETED' || gwRStatus === 'PROCESSED'
          ? 'REFUND_COMPLETED'
          : 'REFUND_INITIATED';
        refundStatus = gwRStatus || 'PROCESSED_GATEWAY';
      } else {
        recordSystemError('/api/payments/refund', 'WARN', `External refund call failed: ${gwRefund.error}`);
        if (!manualRefundUtr) {
          return finish(
            {
              error:
                gwRefund.error ||
                'External refund gateway request failed. Enter a manual bank/UPI refund UTR if refunding directly.',
            },
            502,
          );
        }
      }
    }

    const nowIso = new Date().toISOString();
    const serverToken = await getServerToken();
    const patchRes = await writeFirestoreDocWithToken(
      'paymentTransactions',
      orderId,
      {
        status: nextStatus,
        refundId,
        refundAmount,
        refundStatus,
        refundReason,
        ...(manualRefundUtr ? { refundUtr: manualRefundUtr } : {}),
        refundedByAdmin: authUser.email || authUser.uid,
        updatedAtIso: nowIso,
      },
      serverToken,
      { mode: 'merge', timestamps: ['updatedAt'] },
    );

    if (!patchRes.ok) {
      return finish({ error: 'Unable to record refund in Firestore.' }, 500);
    }

    recordPaymentTelemetry('refund_processed');
    return finish({
      refunded: true,
      orderId,
      refundId,
      refundAmount,
      status: nextStatus,
      refundStatus,
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return finish({ error: err.message }, err.status);
    }
    return finish({ error: 'Failed to process refund.' }, 500);
  }
}
