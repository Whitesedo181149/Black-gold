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
  isVerifiedAdminFromToken,
  readBool,
  readNum,
  readStr,
  readStrArray,
  writeFirestoreDocWithToken,
} from '@/lib/firestore-rest';
import {
  callExternalPaymentGateway,
  getPaymentGatewayConfig,
  getServerPaymentConfirmation,
  recordServerPaymentConfirmation,
  signGatewayVerifiedProof,
  signOrderIntegrityToken,
  verifyGatewayVerifiedProof,
} from '@/lib/payment-gateway';
import {
  normalizeUtrNumber,
  PAYMENT_ESCALATION_AGE_MS,
  sanitizeOrderId,
} from '@/lib/payment-shared';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/payments/reconcile', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  };

  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';

    const rl = await checkRateLimit(`pay:rec:${authUser.uid}`, 60, 60_000);
    if (!rl.allowed) {
      return finish({ error: 'Too many status sync requests. Please wait a moment.' }, 429);
    }

    const body = (await req.json().catch(() => ({}))) as { orderId?: unknown };
    const orderId = sanitizeOrderId(typeof body.orderId === 'string' ? body.orderId : '');
    if (!orderId) {
      return finish({ error: 'Valid orderId is required.' }, 400);
    }

    const txDoc = await getFirestoreDocWithToken('paymentTransactions', orderId, bearerToken);
    if (!txDoc?.fields) {
      return finish({ error: 'Payment order not found.' }, 404);
    }

    const f = txDoc.fields;
    const ownerUid = readStr(f.userId);
    const isAdmin = await isVerifiedAdminFromToken(authUser.uid, authUser.email, bearerToken);
    if (ownerUid !== authUser.uid && !isAdmin) {
      return finish({ error: 'Forbidden: you do not own this payment order.' }, 403);
    }

    const currentStatus = readStr(f.status);
    const ticketsIssued = readBool(f.ticketsIssued);
    const issuedTicketIds = readStrArray(f.issuedTicketIds);
    const drawId = readStr(f.drawId);
    const quantity = Math.max(1, readNum(f.quantity));
    const amount = readNum(f.amount);
    const currency = readStr(f.currency) || 'INR';
    const utrNumber = readStr(f.utrNumber);
    const verifiedByAdmin = readStr(f.verifiedByAdmin);
    const gatewayVerifiedSig = readStr(f.gatewayVerifiedSig);
    const expiresAtMs = readNum(f.expiresAtMs);
    const createdAtIso = readStr(f.createdAtIso);
    const escalated = readBool(f.escalatedToAdmin);

    if (ticketsIssued) {
      return finish({
        reconciled: true,
        alreadyIssued: true,
        authorizedForIssuance: false,
        needsTicketIssuance: false,
        orderId,
        status: currentStatus,
        issuedTicketIds,
      });
    }

    if (currentStatus === 'PAYMENT_SUCCESSFUL') {
      const hasValidServerProof =
        Boolean(verifiedByAdmin) ||
        verifyGatewayVerifiedProof(gatewayVerifiedSig, {
          orderId,
          userId: ownerUid,
          drawId,
          quantity,
          amount,
          currency,
        });
      if (!hasValidServerProof) {
        recordSecurityAlert(
          'PAYMENT_ANOMALY',
          'server',
          `Order ${orderId} marked PAYMENT_SUCCESSFUL without valid server or admin proof`,
        );
        return finish(
          {
            error: 'Payment verification proof missing or invalid. Please contact admin or retry verification.',
            authorizedForIssuance: false,
          },
          403,
        );
      }
      return finish({
        reconciled: true,
        alreadyIssued: false,
        authorizedForIssuance: true,
        needsTicketIssuance: true,
        orderId,
        status: 'PAYMENT_SUCCESSFUL',
      });
    }

    if (currentStatus === 'PAYMENT_FAILED' || currentStatus.startsWith('REFUND_')) {
      return finish({
        reconciled: true,
        alreadyIssued: false,
        authorizedForIssuance: false,
        needsTicketIssuance: false,
        orderId,
        status: currentStatus,
        failureReason: readStr(f.failureReason),
      });
    }

    let conf = await getServerPaymentConfirmation(orderId);
    const cfg = getPaymentGatewayConfig();
    if (!conf && cfg.externalGatewayConfigured) {
      const gwStatusRes = await callExternalPaymentGateway<Record<string, unknown>>(
        `/api/orders/status?orderId=${encodeURIComponent(orderId)}`,
        { method: 'GET', idempotent: true },
      );
      if (gwStatusRes.ok && gwStatusRes.data) {
        const d = gwStatusRes.data;
        const rawGwStatus = String(d.status || '').toUpperCase();
        const gwAmt = Number(d.amount ?? amount);
        if (
          ['SUCCESS', 'COMPLETED', 'PAID', 'CAPTURED', 'PAYMENT_SUCCESSFUL'].includes(rawGwStatus) &&
          gwAmt >= amount - 0.01
        ) {
          conf = {
            orderId,
            status: 'PAYMENT_SUCCESSFUL',
            amount: gwAmt,
            currency,
            gatewayOrderId: typeof d.gatewayOrderId === 'string' ? d.gatewayOrderId.slice(0, 128) : undefined,
            gatewayPaymentId: typeof d.paymentId === 'string' ? d.paymentId.slice(0, 128) : undefined,
            utrNumber: typeof d.utr === 'string' ? normalizeUtrNumber(d.utr) : undefined,
            verifiedAtIso: new Date().toISOString(),
            source: 'EXTERNAL_GATEWAY',
          };
          await recordServerPaymentConfirmation(conf);
        } else if (['FAILED', 'EXPIRED', 'CANCELLED'].includes(rawGwStatus)) {
          conf = {
            orderId,
            status: 'PAYMENT_FAILED',
            amount,
            currency,
            failureReason: typeof d.reason === 'string' ? d.reason.slice(0, 200) : 'Gateway reported payment failure.',
            verifiedAtIso: new Date().toISOString(),
            source: 'EXTERNAL_GATEWAY',
          };
          await recordServerPaymentConfirmation(conf);
        }
      }
    }

    const nowMs = Date.now();
    const nowIso = new Date().toISOString();

    if (conf && conf.status === 'PAYMENT_SUCCESSFUL') {
      if (conf.amount > 0 && conf.amount < amount - 0.01) {
        return finish(
          { error: `Gateway amount (${conf.amount}) does not cover order total (${amount}).` },
          409,
        );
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

      const writeRes = await writeFirestoreDocWithToken(
        'paymentTransactions',
        orderId,
        {
          status: 'PAYMENT_SUCCESSFUL',
          ...(conf.gatewayOrderId ? { gatewayOrderId: conf.gatewayOrderId } : {}),
          ...(conf.gatewayPaymentId ? { gatewayPaymentId: conf.gatewayPaymentId } : {}),
          ...(conf.utrNumber && !utrNumber ? { utrNumber: conf.utrNumber } : {}),
          paymentSignature: nextSig,
          ...(verifiedProof ? { gatewayVerifiedSig: verifiedProof } : {}),
          escalatedToAdmin: false,
          updatedAtIso: nowIso,
        },
        bearerToken,
        { mode: 'merge', timestamps: ['updatedAt'] },
      );
      if (!writeRes.ok) {
        recordSystemError('/api/payments/reconcile', 'ERROR', `Failed to promote ${orderId}`, writeRes.error);
        return finish({ error: 'Unable to sync confirmed payment to database.' }, 500);
      }

      return finish({
        reconciled: true,
        authorizedForIssuance: true,
        needsTicketIssuance: true,
        orderId,
        status: 'PAYMENT_SUCCESSFUL',
        gatewayPaymentId: conf.gatewayPaymentId || readStr(f.gatewayPaymentId),
        utrNumber: conf.utrNumber || utrNumber,
      });
    }

    if (conf && conf.status === 'PAYMENT_FAILED') {
      await writeFirestoreDocWithToken(
        'paymentTransactions',
        orderId,
        {
          status: 'PAYMENT_FAILED',
          failureReason: conf.failureReason || 'Payment failed at gateway.',
          escalatedToAdmin: false,
          updatedAtIso: nowIso,
        },
        bearerToken,
        { mode: 'merge', timestamps: ['updatedAt'] },
      );
      recordPaymentTelemetry('payment_failed');
      return finish({
        reconciled: true,
        needsTicketIssuance: false,
        orderId,
        status: 'PAYMENT_FAILED',
        failureReason: conf.failureReason || 'Payment failed at gateway.',
      });
    }

    if (currentStatus === 'PAYMENT_PENDING' && !utrNumber && expiresAtMs > 0 && nowMs > expiresAtMs) {
      await writeFirestoreDocWithToken(
        'paymentTransactions',
        orderId,
        {
          status: 'PAYMENT_FAILED',
          failureReason: 'Payment checkout session expired after 30 minutes.',
          updatedAtIso: nowIso,
        },
        bearerToken,
        { mode: 'merge', timestamps: ['updatedAt'] },
      );
      recordPaymentTelemetry('payment_failed');
      return finish({
        reconciled: true,
        needsTicketIssuance: false,
        orderId,
        status: 'PAYMENT_FAILED',
        failureReason: 'Payment checkout session expired after 30 minutes.',
      });
    }

    const createdMs = createdAtIso ? Date.parse(createdAtIso) : nowMs;
    const ageMs = Number.isNaN(createdMs) ? 0 : nowMs - createdMs;
    const shouldEscalate =
      !escalated &&
      ((currentStatus === 'PAYMENT_PROCESSING' && ageMs > 5 * 60_000) ||
        ageMs > PAYMENT_ESCALATION_AGE_MS);

    if (shouldEscalate) {
      await writeFirestoreDocWithToken(
        'paymentTransactions',
        orderId,
        {
          escalatedToAdmin: true,
          updatedAtIso: nowIso,
        },
        bearerToken,
        { mode: 'merge', timestamps: ['updatedAt'] },
      );
    }

    return finish({
      reconciled: true,
      needsTicketIssuance: false,
      orderId,
      status: currentStatus,
      escalatedToAdmin: escalated || shouldEscalate,
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return finish({ error: err.message }, err.status);
    }
    return finish({ error: 'Unable to reconcile payment status right now.' }, 500);
  }
}
