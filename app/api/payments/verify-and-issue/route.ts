import { NextRequest, NextResponse } from 'next/server';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';
import {
  beginTrackedRequest,
  checkRateLimit,
  recordRouteMetric,
  recordSystemError,
} from '@/lib/enterprise-resilience';
import { isVerifiedAdminFromToken, queryPaymentTxByUtr } from '@/lib/firestore-rest';
import { normalizeUtrNumber, sanitizeOrderId } from '@/lib/payment-shared';
import { verifyAndIssueOrder } from '@/lib/server-ticket-issuer';

export const dynamic = 'force-dynamic';

async function handleVerifyAndIssue(
  req: NextRequest,
  rawOrderId: string,
  rawTransactionRef: string,
  source: 'STATUS_PAGE' | 'ADMIN_RETRY' | 'RECONCILE',
) {
  const start = performance.now();
  const done = beginTrackedRequest();
  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/payments/verify-and-issue', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  };

  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';

    const rl = await checkRateLimit(`pay:issue:${authUser.uid}`, 60, 60_000);
    if (!rl.allowed) {
      return finish(
        { error: 'Too many verification requests. Please wait a few seconds and retry.' },
        429,
      );
    }

    const isAdmin = await isVerifiedAdminFromToken(authUser.uid, authUser.email, bearerToken);
    let orderId = sanitizeOrderId(rawOrderId);
    const cleanRef = normalizeUtrNumber(rawTransactionRef);

    if (!orderId && cleanRef) {
      const matched = await queryPaymentTxByUtr(
        cleanRef,
        bearerToken,
        isAdmin ? undefined : authUser.uid,
      );
      if (matched.length > 0) {
        orderId = sanitizeOrderId(matched[0]);
      }
    }

    if (!orderId) {
      return finish({ error: 'A valid orderId or verified transaction reference is required.' }, 400);
    }

    const result = await verifyAndIssueOrder({
      bearerToken,
      authUid: authUser.uid,
      authEmail: authUser.email,
      isAdmin,
      orderId,
      triggerSource: source,
    });

    const { httpStatus, ...payload } = result;
    return finish(payload, httpStatus);
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return finish({ error: err.message }, err.status);
    }
    recordSystemError('/api/payments/verify-and-issue', 'ERROR', 'Unexpected error verifying payment order');
    return finish(
      { error: err instanceof Error ? err.message : 'Unable to verify payment status right now.' },
      500,
    );
  }
}

export async function GET(req: NextRequest) {
  const orderId = req.nextUrl.searchParams.get('orderId') || '';
  const transactionRef = req.nextUrl.searchParams.get('transactionRef') || '';
  return handleVerifyAndIssue(req, orderId, transactionRef, 'STATUS_PAGE');
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as {
    orderId?: unknown;
    transactionRef?: unknown;
    triggerSource?: unknown;
  };
  const orderId = typeof body.orderId === 'string' ? body.orderId : '';
  const transactionRef = typeof body.transactionRef === 'string' ? body.transactionRef : '';
  const triggerSource =
    body.triggerSource === 'ADMIN_RETRY'
      ? 'ADMIN_RETRY'
      : body.triggerSource === 'RECONCILE'
        ? 'RECONCILE'
        : 'STATUS_PAGE';
  return handleVerifyAndIssue(req, orderId, transactionRef, triggerSource);
}
