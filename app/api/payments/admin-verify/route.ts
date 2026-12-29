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
  queryPaymentTxByUtr,
  readBool,
  readNum,
  readStr,
  writeFirestoreDocWithToken,
} from '@/lib/firestore-rest';
import { getServerToken } from '@/lib/server-token';
import {
  recordServerPaymentConfirmation,
  reserveUtrForOrder,
  signGatewayVerifiedProof,
  signOrderIntegrityToken,
} from '@/lib/payment-gateway';
import {
  isValidUtrNumber,
  normalizeUtrNumber,
  sanitizeOrderId,
} from '@/lib/payment-shared';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/payments/admin-verify', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  };

  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';
    const isAdmin = await isVerifiedAdminFromToken(authUser.uid, authUser.email, bearerToken);
    if (!isAdmin) {
      return finish({ error: 'Admin privileges required.' }, 403);
    }

    const body = (await req.json().catch(() => ({}))) as {
      orderId?: unknown;
      action?: unknown;
      utrNumber?: unknown;
      reason?: unknown;
    };

    const orderId = sanitizeOrderId(typeof body.orderId === 'string' ? body.orderId : '');
    const action = typeof body.action === 'string' ? body.action.trim().toUpperCase() : '';
    const suppliedUtr = normalizeUtrNumber(typeof body.utrNumber === 'string' ? body.utrNumber : '');
    const reason =
      typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';

    if (!orderId || (action !== 'APPROVE' && action !== 'REJECT')) {
      return finish({ error: 'orderId and action (APPROVE or REJECT) are required.' }, 400);
    }

    const txDoc = await getFirestoreDocWithToken('paymentTransactions', orderId, bearerToken);
    if (!txDoc?.fields) {
      return finish({ error: 'Payment order not found.' }, 404);
    }

    const f = txDoc.fields;
    const ownerUid = readStr(f.userId);
    const drawId = readStr(f.drawId);
    const quantity = Math.max(1, readNum(f.quantity));
    const amount = readNum(f.amount);
    const currency = readStr(f.currency) || 'INR';
    const existingUtr = readStr(f.utrNumber);
    const ticketsIssued = readBool(f.ticketsIssued);
    const nowIso = new Date().toISOString();

    const serverToken = await getServerToken();

    if (action === 'REJECT') {
      if (ticketsIssued) {
        return finish(
          { error: 'Tickets were already issued for this order; process a refund instead.' },
          409,
        );
      }
      const patchRes = await writeFirestoreDocWithToken(
        'paymentTransactions',
        orderId,
        {
          status: 'PAYMENT_FAILED',
          failureReason: reason || 'Payment could not be matched with merchant bank statement.',
          verifiedByAdmin: authUser.email || authUser.uid,
          escalatedToAdmin: false,
          updatedAtIso: nowIso,
        },
        serverToken,
        { mode: 'merge', timestamps: ['updatedAt'] },
      );
      if (!patchRes.ok) {
        return finish({ error: 'Failed to reject order in Firestore.' }, 500);
      }
      recordPaymentTelemetry('payment_failed');
      return finish({ rejected: true, orderId, status: 'PAYMENT_FAILED' });
    }

    const finalUtr = suppliedUtr || existingUtr;
    if (suppliedUtr && !isValidUtrNumber(suppliedUtr)) {
      return finish({ error: 'Supplied UTR format is invalid.' }, 400);
    }

    if (finalUtr) {
      const memLock = await reserveUtrForOrder(finalUtr, orderId, ownerUid);
      if (!memLock.ok) {
        return finish(
          { error: `UTR ${finalUtr} is already bound to order ${memLock.conflictOrderId}.` },
          409,
        );
      }
      const fsMatches = await queryPaymentTxByUtr(finalUtr, serverToken);
      if (fsMatches.some((id) => id !== orderId)) {
        return finish(
          { error: `UTR ${finalUtr} is already associated with another payment order in Firestore.` },
          409,
        );
      }
    }

    const nextSig = signOrderIntegrityToken({
      orderId,
      userId: ownerUid,
      drawId,
      quantity,
      amount,
      currency,
    });
    const verifiedProof = signGatewayVerifiedProof({
      orderId,
      userId: ownerUid,
      drawId,
      quantity,
      amount,
      currency,
    });

    const patchRes = await writeFirestoreDocWithToken(
      'paymentTransactions',
      orderId,
      {
        status: 'PAYMENT_SUCCESSFUL',
        ...(finalUtr ? { utrNumber: finalUtr } : {}),
        verifiedByAdmin: authUser.email || authUser.uid,
        paymentSignature: nextSig,
        ...(verifiedProof ? { gatewayVerifiedSig: verifiedProof } : {}),
        escalatedToAdmin: false,
        failureReason: '',
        updatedAtIso: nowIso,
      },
      serverToken,
      { mode: 'merge', timestamps: ['updatedAt'] },
    );

    if (!patchRes.ok) {
      recordSystemError('/api/payments/admin-verify', 'ERROR', `Failed to approve ${orderId}`, patchRes.error);
      return finish({ error: 'Unable to approve payment order in Firestore.' }, 500);
    }

    await recordServerPaymentConfirmation({
      orderId,
      status: 'PAYMENT_SUCCESSFUL',
      amount,
      currency,
      ...(finalUtr ? { utrNumber: finalUtr } : {}),
      verifiedAtIso: nowIso,
      source: 'ADMIN',
    });
    recordPaymentTelemetry('payment_confirmed');

    return finish({
      approved: true,
      orderId,
      status: 'PAYMENT_SUCCESSFUL',
      needsTicketIssuance: !ticketsIssued,
      utrNumber: finalUtr,
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return finish({ error: err.message }, err.status);
    }
    return finish({ error: 'Admin payment verification failed.' }, 500);
  }
}
