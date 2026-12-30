import { NextRequest, NextResponse } from 'next/server';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';
import {
  beginTrackedRequest,
  checkRateLimit,
  recordPaymentTelemetry,
  recordRouteMetric,
  recordSecurityAlert,
  recordSystemError,
} from '@/lib/enterprise-resilience';
import {
  getFirestoreDocWithToken,
  queryPaymentTxByUtr,
  readBool,
  readNum,
  readStr,
  writeFirestoreDocWithToken,
} from '@/lib/firestore-rest';
import {
  getPaymentGatewayConfig,
  getServerPaymentConfirmation,
  checkPayQOrderStatus,
  recordServerPaymentConfirmation,
  reserveUtrForOrder,
  signGatewayVerifiedProof,
  signOrderIntegrityToken,
} from '@/lib/payment-gateway';
import { isValidUtrNumber, normalizeUtrNumber, sanitizeOrderId } from '@/lib/payment-shared';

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
    recordRouteMetric('/api/payments/submit-utr', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  };

  try {
    const ip = getClientIp(req);
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';

    const rl = await checkRateLimit(`pay:utr:${authUser.uid}:${ip}`, 20, 60_000);
    if (!rl.allowed) {
      recordSecurityAlert('RATE_LIMIT', ip, `Submit UTR rate limit hit by ${authUser.uid}`);
      return finish({ error: 'Too many UTR submission attempts. Please wait a moment.' }, 429);
    }

    const body = (await req.json().catch(() => ({}))) as {
      orderId?: unknown;
      utrNumber?: unknown;
      upiApp?: unknown;
    };

    const orderId = sanitizeOrderId(typeof body.orderId === 'string' ? body.orderId : '');
    const utrNumber = normalizeUtrNumber(typeof body.utrNumber === 'string' ? body.utrNumber : '');
    const upiApp =
      typeof body.upiApp === 'string'
        ? body.upiApp.trim().replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 40)
        : 'UPI';

    if (!orderId) {
      return finish({ error: 'A valid Payment Order ID is required.' }, 400);
    }
    if (!isValidUtrNumber(utrNumber)) {
      return finish(
        { error: 'Please enter a valid 12-digit UPI UTR / Bank Reference number.' },
        400,
      );
    }

    const txDoc = await getFirestoreDocWithToken('paymentTransactions', orderId, bearerToken);
    if (!txDoc?.fields) {
      return finish({ error: 'Payment order not found.' }, 404);
    }

    const f = txDoc.fields;
    const ownerUid = readStr(f.userId);
    if (ownerUid !== authUser.uid) {
      return finish({ error: 'You are not authorized to update this payment order.' }, 403);
    }

    const currentStatus = readStr(f.status);
    const ticketsIssued = readBool(f.ticketsIssued);
    if (ticketsIssued || currentStatus === 'PAYMENT_SUCCESSFUL') {
      return finish({
        alreadyConfirmed: true,
        needsTicketIssuance: !ticketsIssued,
        orderId,
        status: currentStatus,
      });
    }
    if (
      currentStatus === 'PAYMENT_FAILED' ||
      currentStatus.startsWith('REFUND_')
    ) {
      return finish(
        { error: `Cannot submit UTR for an order in status ${currentStatus}. Please create a fresh order.` },
        409,
      );
    }

    const memReserve = await reserveUtrForOrder(utrNumber, orderId, authUser.uid);
    if (!memReserve.ok) {
      recordSecurityAlert(
        'PAYMENT_ANOMALY',
        ip,
        `Duplicate UTR ${utrNumber} attempted on ${orderId} (already bound to ${memReserve.conflictOrderId})`,
      );
      return finish(
        {
          error: `UTR ${utrNumber} is already linked to another payment order. Each transaction requires a unique UTR.`,
        },
        409,
      );
    }

    const fsMatches = await queryPaymentTxByUtr(utrNumber, bearerToken);
    if (fsMatches.some((id) => id !== orderId)) {
      recordSecurityAlert(
        'PAYMENT_ANOMALY',
        ip,
        `Firestore duplicate UTR ${utrNumber} detected on ${orderId}`,
      );
      return finish(
        {
          error: `UTR ${utrNumber} was already used in another transaction.`,
        },
        409,
      );
    }

    const drawId = readStr(f.drawId);
    const quantity = Math.max(1, readNum(f.quantity));
    const amount = readNum(f.amount);
    const currency = readStr(f.currency) || 'INR';
    const gatewayOrderId = readStr(f.gatewayOrderId);

    let nextStatus = 'PAYMENT_PROCESSING';
    let gatewayPaymentId = readStr(f.gatewayPaymentId);
    let resolvedGatewayOrderId = gatewayOrderId;
    let webhookConfirmed = false;

    const webhookConf =
      (await getServerPaymentConfirmation(orderId)) ||
      (gatewayOrderId ? await getServerPaymentConfirmation(gatewayOrderId) : null);
    if (
      webhookConf &&
      webhookConf.status === 'PAYMENT_SUCCESSFUL' &&
      (webhookConf.amount <= 0 || webhookConf.amount >= amount - 0.01)
    ) {
      nextStatus = 'PAYMENT_SUCCESSFUL';
      gatewayPaymentId = webhookConf.gatewayPaymentId || gatewayPaymentId;
      resolvedGatewayOrderId = webhookConf.gatewayOrderId || resolvedGatewayOrderId;
      webhookConfirmed = true;
    }

    const cfg = getPaymentGatewayConfig();
    if (!webhookConfirmed && cfg.apiTokenConfigured) {
      const polled = await checkPayQOrderStatus({
        orderId,
        fallbackAmount: amount,
      });
      if (polled?.isSuccess && (polled.amount <= 0 || polled.amount >= amount - 0.01)) {
        nextStatus = 'PAYMENT_SUCCESSFUL';
        resolvedGatewayOrderId = polled.gatewayOrderId || resolvedGatewayOrderId;
        webhookConfirmed = true;
        await recordServerPaymentConfirmation({
          orderId,
          status: 'PAYMENT_SUCCESSFUL',
          amount,
          currency,
          gatewayOrderId: resolvedGatewayOrderId || undefined,
          utrNumber: polled.utrNumber || utrNumber,
          verifiedAtIso: new Date().toISOString(),
          source: 'EXTERNAL_GATEWAY',
        });
      }
    }

    const nowIso = new Date().toISOString();
    const paymentSignature = signOrderIntegrityToken({
      orderId,
      userId: authUser.uid,
      drawId,
      quantity,
      amount,
      currency,
    });
    const gatewayVerifiedSig = webhookConfirmed
      ? signGatewayVerifiedProof({
          orderId,
          userId: authUser.uid,
          drawId,
          quantity,
          amount,
          currency,
        })
      : '';

    const patchRes = await writeFirestoreDocWithToken(
      'paymentTransactions',
      orderId,
      {
        status: nextStatus,
        utrNumber,
        upiApp,
        ...(resolvedGatewayOrderId ? { gatewayOrderId: resolvedGatewayOrderId } : {}),
        ...(gatewayPaymentId ? { gatewayPaymentId } : {}),
        ...(gatewayVerifiedSig ? { gatewayVerifiedSig } : {}),
        ...(webhookConfirmed
          ? { ticketGenerationStatus: 'PENDING', paymentConfirmedAtIso: nowIso }
          : {}),
        paymentSignature,
        updatedAtIso: nowIso,
      },
      bearerToken,
      { mode: 'merge', timestamps: ['updatedAt'] },
    );

    if (!patchRes.ok) {
      recordSystemError(
        '/api/payments/submit-utr',
        'ERROR',
        `Firestore update failed for ${orderId}`,
        patchRes.error,
      );
      return finish({ error: 'Unable to save your UTR reference. Please retry.' }, 500);
    }

    recordPaymentTelemetry(webhookConfirmed ? 'payment_confirmed' : 'utr_submitted');

    return finish({
      orderId,
      utrNumber,
      status: nextStatus,
      needsTicketIssuance: webhookConfirmed,
      awaitingVerification: !webhookConfirmed,
      message: webhookConfirmed
        ? 'Payment verified via gateway webhook. Issuing your tickets now.'
        : 'UTR recorded securely. Verification is in progress — once confirmed, your tickets issue automatically.',
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return finish({ error: err.message }, err.status);
    }
    recordSystemError('/api/payments/submit-utr', 'ERROR', 'Unexpected UTR submit failure');
    return finish(
      { error: err instanceof Error ? err.message : 'Unable to submit UTR right now.' },
      500,
    );
  }
}
