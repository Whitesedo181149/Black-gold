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
    recordRouteMetric('/api/youpi-pg/admin-verify', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  };

  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';
    const isAdmin = await isVerifiedAdminFromToken(authUser.uid, authUser.email, bearerToken);
    if (!isAdmin) {
      return finish({ error: 'Super Admin privileges required to verify UTR payments.' }, 403);
    }

    const body = (await req.json().catch(() => ({}))) as {
      orderId?: string;
      action?: 'APPROVE' | 'REJECT';
      utrNumber?: string;
      reason?: string;
    };

    const orderId = String(body.orderId || '').trim();
    const action = body.action === 'REJECT' ? 'REJECT' : body.action === 'APPROVE' ? 'APPROVE' : null;
    if (!orderId || !/^[a-zA-Z0-9_-]{1,128}$/.test(orderId) || !action) {
      return finish({ error: 'Valid orderId and action (APPROVE or REJECT) are required.' }, 400);
    }

    const tx = await getPaymentTransactionDoc(bearerToken, orderId);
    if (!tx) {
      return finish({ error: 'Order not found.' }, 404);
    }

    if (tx.status.startsWith('REFUND_')) {
      return finish({ error: `Order ${orderId} is already in refund state (${tx.status}).` }, 409);
    }

    if (action === 'REJECT') {
      const reason =
        String(body.reason || '').trim().slice(0, 400) ||
        'UTR could not be matched in merchant bank statement.';
      const res = await updatePaymentTransactionDoc(
        bearerToken,
        orderId,
        {
          status: { stringValue: 'PAYMENT_FAILED' },
          failureReason: { stringValue: reason },
          escalatedToAdmin: { booleanValue: false },
        },
        true,
      );
      if (!res.ok) {
        return finish({ error: res.errorText || 'Failed to reject UTR order.' }, 500);
      }
      recordPaymentTelemetry('failure');
      return finish({
        ok: true,
        rejected: true,
        orderId,
        status: 'PAYMENT_FAILED',
        reason,
      });
    }

    // APPROVE
    const rawUtr = String(body.utrNumber || tx.utrNumber || '').trim();
    let finalUtr = '';
    if (rawUtr) {
      if (!isValidUtr(rawUtr)) {
        return finish({ error: 'Provided UTR number format is invalid.' }, 400);
      }
      finalUtr = normalizeUtr(rawUtr);
    }

    const res = await updatePaymentTransactionDoc(
      bearerToken,
      orderId,
      {
        ...(finalUtr ? { utrNumber: { stringValue: finalUtr } } : {}),
        escalatedToAdmin: { booleanValue: false },
      },
      true,
    );
    if (!res.ok) {
      return finish({ error: res.errorText || 'Failed to update payment order.' }, 500);
    }
    recordPaymentTelemetry('success');

    return finish({
      ok: true,
      approved: true,
      orderId,
      utrNumber: finalUtr || undefined,
      alreadyIssued: tx.ticketsIssued,
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return finish({ error: err.message }, err.status);
    }
    const msg = err instanceof Error ? err.message : 'Admin UTR verification failed.';
    recordSystemError('/api/youpi-pg/admin-verify', 'ERROR', msg);
    return finish({ error: msg }, 500);
  }
}
