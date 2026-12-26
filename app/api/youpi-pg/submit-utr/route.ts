import { NextRequest, NextResponse } from 'next/server';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';
import {
  beginTrackedRequest,
  checkRateLimit,
  recordRouteMetric,
  recordSystemError,
} from '@/lib/enterprise-resilience';
import {
  getPaymentTransactionDoc,
  queryUserPaymentTransactionsRest,
  updatePaymentTransactionDoc,
} from '@/lib/firestore-rest';
import { isValidUtr, normalizeUtr } from '@/lib/youpi-pg-shared';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/youpi-pg/submit-utr', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  };

  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';

    const rl = await checkRateLimit(`yp:utr:${authUser.uid}`, 15, 60_000);
    if (!rl.allowed) {
      return finish({ error: 'Too many UTR submissions. Please wait a minute and retry.' }, 429);
    }

    const body = (await req.json().catch(() => ({}))) as {
      orderId?: string;
      utrNumber?: string;
      upiApp?: string;
    };

    const orderId = String(body.orderId || '').trim();
    const rawUtr = String(body.utrNumber || '').trim();
    const upiApp = String(body.upiApp || '').trim().slice(0, 40);

    if (!orderId || !/^[a-zA-Z0-9_-]{1,128}$/.test(orderId)) {
      return finish({ error: 'Valid orderId is required.' }, 400);
    }
    if (!isValidUtr(rawUtr)) {
      return finish(
        {
          error:
            'Please enter a valid 12-digit UPI UTR / Reference number (or 8–32 character alphanumeric transaction ID).',
        },
        400,
      );
    }

    const cleanUtr = normalizeUtr(rawUtr);
    const tx = await getPaymentTransactionDoc(bearerToken, orderId);
    if (!tx) {
      return finish({ error: 'Payment order not found.' }, 404);
    }
    if (tx.userId !== authUser.uid) {
      return finish({ error: 'You do not have permission to update this payment order.' }, 403);
    }

    if (tx.status === 'PAYMENT_SUCCESSFUL') {
      return finish({
        ok: true,
        alreadyConfirmed: true,
        orderId,
        status: tx.status,
        ticketsIssued: tx.ticketsIssued,
        issuedTicketIds: tx.issuedTicketIds || [],
      });
    }

    if (tx.status.startsWith('REFUND_') || tx.status === 'PAYMENT_FAILED') {
      return finish(
        { error: `Cannot submit UTR for an order in ${tx.status} state.` },
        409,
      );
    }

    const userTxs = await queryUserPaymentTransactionsRest(bearerToken, authUser.uid);
    const duplicateUtrOrder = userTxs.find(
      (other) =>
        other.orderId !== orderId &&
        other.utrNumber &&
        normalizeUtr(other.utrNumber) === cleanUtr,
    );
    if (duplicateUtrOrder) {
      return finish(
        {
          error: `UTR ${cleanUtr} is already linked to order ${duplicateUtrOrder.orderId}. Duplicate UTR reuse is blocked.`,
        },
        409,
      );
    }

    const cleanMethod = upiApp
      ? `YOUPI_UPI_${upiApp.toUpperCase().replace(/[^A-Z0-9]/g, '_').slice(0, 24)}`
      : 'YOUPI_UPI';

    const updateRes = await updatePaymentTransactionDoc(bearerToken, orderId, {
      status: { stringValue: 'PAYMENT_PROCESSING' },
      utrNumber: { stringValue: cleanUtr },
      paymentMethod: { stringValue: cleanMethod },
      ...(upiApp ? { upiApp: { stringValue: upiApp } } : {}),
    });

    if (!updateRes.ok) {
      recordSystemError(
        '/api/youpi-pg/submit-utr',
        'ERROR',
        `Firestore update failed for ${orderId}: ${updateRes.errorText || updateRes.status}`,
      );
      return finish({ error: 'Failed to save your UTR submission. Please try again.' }, 500);
    }

    return finish({
      ok: true,
      orderId,
      status: 'PAYMENT_PROCESSING',
      utrNumber: cleanUtr,
      upiApp: upiApp || null,
      awaitingAdminVerification: true,
      message:
        'UTR submitted successfully. Your payment is under bank verification and your tickets will be issued once verified by Admin.',
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return finish({ error: err.message }, err.status);
    }
    const msg = err instanceof Error ? err.message : 'Unable to submit UTR reference.';
    recordSystemError('/api/youpi-pg/submit-utr', 'ERROR', msg);
    return finish({ error: msg }, 500);
  }
}
