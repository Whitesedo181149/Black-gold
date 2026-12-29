import crypto from 'node:crypto';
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
  readBool,
  readNum,
  readStr,
  writeFirestoreDocWithToken,
} from '@/lib/firestore-rest';
import { getServerToken } from '@/lib/server-token';
import {
  createPayQOrder,
  getOrderByIdempotencyKey,
  getOrderCheckoutMeta,
  getPaymentGatewayConfig,
  getSafePaymentGatewayStatus,
  saveOrderCheckoutMeta,
  saveOrderIdempotencyKey,
  signOrderIntegrityToken,
} from '@/lib/payment-gateway';
import {
  isValidIndianMobile,
  MAX_TICKETS_PER_USER_PER_DRAW,
  PAYMENT_ORDER_EXPIRY_MS,
  sanitizeIndianMobile,
  sanitizeOrderId,
} from '@/lib/payment-shared';

export const dynamic = 'force-dynamic';

function getClientIp(req: NextRequest): string {
  return (
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip')?.trim() ||
    'unknown'
  ).slice(0, 64);
}

function resolvePublicOrigin(req: NextRequest): string {
  const fwdHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const fwdProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'https';
  if (fwdHost && !fwdHost.includes('localhost') && !fwdHost.startsWith('127.')) {
    return `https://${fwdHost}`;
  }
  const host = req.headers.get('host')?.split(',')[0]?.trim();
  if (host && !host.includes('localhost') && !host.startsWith('127.')) {
    return `${fwdProto === 'http' ? 'https' : fwdProto}://${host}`;
  }
  const appUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (appUrl.startsWith('https://')) {
    return appUrl;
  }
  return req.nextUrl.origin;
}

async function readCmsMerchantOverrides() {
  const doc = await getFirestoreDocWithToken('websiteSettings', 'main').catch(() => null);
  const f = doc?.fields || {};
  return {
    cmsMerchantUpiVpa: readStr(f.merchantUpiVpa),
    cmsMerchantPayeeName: readStr(f.merchantPayeeName) || readStr(f.siteName) || 'BLACK GOLD',
  };
}

export async function GET(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/payments/create-order:GET', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  };

  try {
    const verifyOnly = req.nextUrl.searchParams.get('verify') === '1';
    const cmsOverrides = await readCmsMerchantOverrides();
    const statusPayload = getSafePaymentGatewayStatus(cmsOverrides);
    return finish({
      verify: verifyOnly,
      ...statusPayload,
    });
  } catch (err) {
    recordSystemError('/api/payments/create-order:GET', 'ERROR', 'Failed to inspect gateway config');
    return finish(
      { error: err instanceof Error ? err.message : 'Unable to check payment configuration.' },
      500,
    );
  }
}

export async function POST(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/payments/create-order', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  };

  try {
    const ip = getClientIp(req);
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';

    const rl = await checkRateLimit(`pay:create:${authUser.uid}:${ip}`, 25, 60_000);
    if (!rl.allowed) {
      recordSecurityAlert('RATE_LIMIT', ip, `Payment create-order rate limit hit by ${authUser.uid}`);
      return finish(
        { error: 'Too many order attempts. Please wait a minute before trying again.' },
        429,
      );
    }

    const body = (await req.json().catch(() => ({}))) as {
      drawId?: unknown;
      quantity?: unknown;
      customerMobile?: unknown;
      idempotencyKey?: unknown;
      displayName?: unknown;
    };

    const drawId =
      typeof body.drawId === 'string' ? body.drawId.trim().replace(/[^a-zA-Z0-9_-]/g, '') : '';
    const quantity =
      typeof body.quantity === 'number' ? Math.floor(body.quantity) : Number(body.quantity);
    const rawIdem = typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '';
    const idempotencyKey = sanitizeOrderId(rawIdem);

    if (!drawId || drawId.length > 128) {
      return finish({ error: 'A valid Draw ID is required.' }, 400);
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_TICKETS_PER_USER_PER_DRAW) {
      return finish(
        { error: `You can purchase between 1 and ${MAX_TICKETS_PER_USER_PER_DRAW} tickets at a time.` },
        400,
      );
    }

    const [userDoc, privateProfileDoc, drawDoc, entryDoc, cmsOverrides] = await Promise.all([
      getFirestoreDocWithToken('users', authUser.uid, bearerToken),
      getFirestoreDocWithToken(`users/${authUser.uid}/private`, 'profile', bearerToken),
      getFirestoreDocWithToken('demonstrationDraws', drawId, bearerToken),
      getFirestoreDocWithToken('demonstrationEntries', `${drawId}_${authUser.uid}`, bearerToken),
      readCmsMerchantOverrides(),
    ]);

    if (userDoc?.fields) {
      const acctStatus = readStr(userDoc.fields.accountStatus);
      const isAdult = readBool(userDoc.fields.isAdultConfirmed);
      if (acctStatus === 'SUSPENDED') {
        return finish({ error: 'Your account is suspended and cannot purchase tickets.' }, 403);
      }
      if (!isAdult) {
        return finish(
          { error: 'Please complete 18+ age confirmation in your profile before purchasing tickets.' },
          403,
        );
      }
    }

    if (!drawDoc?.fields) {
      return finish({ error: 'Draw not found in Firestore. Please refresh and try again.' }, 404);
    }

    const df = drawDoc.fields;
    const drawStatus = readStr(df.status);
    const drawName = (readStr(df.name) || drawId).slice(0, 140);
    const maxEntries = readNum(df.maxEntries);
    const currentEntries = readNum(df.currentEntries);
    const unitPrice = Math.max(0, readNum(df.ticketPrice));
    const currency = readStr(df.currency) || 'INR';

    if (drawStatus !== 'ACTIVE') {
      return finish({ error: `Draw is currently ${drawStatus} and not accepting bookings.` }, 409);
    }
    if (currentEntries + quantity > maxEntries) {
      const remaining = Math.max(0, maxEntries - currentEntries);
      return finish(
        {
          error:
            remaining > 0
              ? `Only ${remaining} ticket slot(s) remain in this draw.`
              : 'All ticket slots for this draw are full.',
        },
        409,
      );
    }

    const prevOwned = entryDoc?.fields ? Math.max(1, readNum(entryDoc.fields.ticketCount)) : 0;
    if (prevOwned + quantity > MAX_TICKETS_PER_USER_PER_DRAW) {
      const left = Math.max(0, MAX_TICKETS_PER_USER_PER_DRAW - prevOwned);
      return finish(
        {
          error:
            left > 0
              ? `You already own ${prevOwned}/10 tickets in this draw. You can buy up to ${left} more.`
              : 'Maximum limit reached: You already own 10 tickets for this draw.',
        },
        409,
      );
    }

    const totalAmount = Math.round(unitPrice * quantity * 100) / 100;
    const safeDisplayName = (
      (typeof body.displayName === 'string' && body.displayName.trim()) ||
      readStr(userDoc?.fields?.displayName) ||
      'Participant'
    ).slice(0, 80);

    if (totalAmount <= 0) {
      const freeOrderId = `ORD_FREE_${Date.now()}_${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      return finish({
        freeEntryAuthorized: true,
        mode: 'FREE',
        orderId: freeOrderId,
        drawId,
        drawName,
        quantity,
        unitPrice: 0,
        amount: 0,
        currency,
      });
    }

    if (totalAmount < 1) {
      return finish({ error: 'Minimum payable amount for online UPI checkout is ₹1.00.' }, 400);
    }

    const customerMobile =
      sanitizeIndianMobile(typeof body.customerMobile === 'string' ? body.customerMobile : '') ||
      sanitizeIndianMobile(readStr(privateProfileDoc?.fields?.mobileNumber));
    if (!isValidIndianMobile(customerMobile)) {
      return finish(
        { error: 'Please enter a valid 10-digit mobile number to proceed with payment.' },
        400,
      );
    }

    const cfg = getPaymentGatewayConfig();
    if (!cfg.apiTokenConfigured) {
      const safeStatus = getSafePaymentGatewayStatus(cmsOverrides);
      return finish(
        {
          error:
            'Online PayQ checkout is not active on this host because server payment secrets (PAYMENT_API_TOKEN) are not configured here yet. Please configure environment secrets for your published Cloud Run deployment or test on the Development App URL.',
          gatewayStatus: safeStatus,
        },
        503,
      );
    }

    if (idempotencyKey) {
      const existingOrderId = await getOrderByIdempotencyKey(authUser.uid, idempotencyKey);
      if (existingOrderId) {
        const existingTxDoc = await getFirestoreDocWithToken(
          'paymentTransactions',
          existingOrderId,
          bearerToken,
        );
        if (existingTxDoc?.fields) {
          const ef = existingTxDoc.fields;
          const existingStatus = readStr(ef.status);
          const existingExp = readNum(ef.expiresAtMs);
          if (
            readStr(ef.userId) === authUser.uid &&
            readStr(ef.drawId) === drawId &&
            readNum(ef.quantity) === quantity &&
            existingStatus !== 'PAYMENT_FAILED' &&
            existingStatus !== 'PAYMENT_CANCELLED' &&
            existingExp > Date.now()
          ) {
            const cachedMeta = await getOrderCheckoutMeta(existingOrderId);
            return finish({
              deduplicated: true,
              order: {
                orderId: existingOrderId,
                drawId,
                drawName,
                quantity,
                unitPrice,
                amount: readNum(ef.amount),
                currency,
                status: existingStatus,
                gatewayMode: readStr(ef.gatewayMode),
                gatewayOrderId: readStr(ef.gatewayOrderId),
                utrNumber: readStr(ef.utrNumber),
                ticketsIssued: readBool(ef.ticketsIssued),
                expiresAtMs: existingExp,
                createdAtIso: readStr(ef.createdAtIso),
                updatedAtIso: readStr(ef.updatedAtIso),
              },
              checkoutUrl: cachedMeta?.checkoutUrl || '',
              orderStatusUrl: `/payment/${encodeURIComponent(existingOrderId)}`,
              gatewayStatus: getSafePaymentGatewayStatus(cmsOverrides),
            });
          }
        }
      }
    }

    const orderId = `ORD_${Date.now()}_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const nowIso = new Date().toISOString();
    const expiresAtMs = Math.floor(Date.now() + PAYMENT_ORDER_EXPIRY_MS);
    const publicOrigin = resolvePublicOrigin(req);
    const redirectUrl = `${publicOrigin}/payment/${encodeURIComponent(orderId)}?returned=1`;

    const payqRes = await createPayQOrder({
      orderId,
      amount: totalAmount,
      customerMobile,
      redirectUrl,
      remark1: `${drawName.slice(0, 60)} (${quantity} Ticket${quantity > 1 ? 's' : ''})`,
      remark2: authUser.email || authUser.uid,
    });

    if (!payqRes.ok || !payqRes.paymentUrl) {
      recordSystemError(
        '/api/payments/create-order',
        'ERROR',
        `PayQ create-order failed (${payqRes.status}): ${payqRes.error || 'unknown'}`,
      );
      return finish(
        {
          error:
            payqRes.error ||
            'Unable to create payment link from PayQ gateway right now. Please try again.',
        },
        payqRes.status === 429 ? 429 : 502,
      );
    }

    const paymentSignature = signOrderIntegrityToken({
      orderId,
      userId: authUser.uid,
      drawId,
      quantity,
      amount: totalAmount,
      currency,
    });

    const txRecord: Record<string, unknown> = {
      orderId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      userId: authUser.uid,
      displayName: safeDisplayName,
      drawId,
      drawName,
      quantity,
      unitPrice,
      amount: totalAmount,
      currency,
      status: 'PAYMENT_PENDING',
      gatewayMode: 'PAYQ_UPI_API',
      gatewayOrderId: payqRes.gatewayOrderId || orderId,
      paymentSignature,
      ticketsIssued: false,
      escalatedToAdmin: false,
      expiresAtMs,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };

    const serverToken = await getServerToken();
    const writeRes = await writeFirestoreDocWithToken(
      'paymentTransactions',
      orderId,
      txRecord,
      serverToken,
      { mode: 'create', timestamps: ['createdAt', 'updatedAt'] },
    );

    if (!writeRes.ok) {
      recordSystemError(
        '/api/payments/create-order',
        'ERROR',
        `Firestore create paymentTransactions/${orderId} failed (${writeRes.status})`,
        writeRes.error,
      );
      return finish(
        {
          error:
            writeRes.status === 403
              ? 'Account verification check failed when creating payment order. Please refresh and sign in again.'
              : 'Unable to persist payment order right now. Please retry.',
        },
        writeRes.status === 403 ? 403 : 500,
      );
    }

    await Promise.all([
      saveOrderCheckoutMeta(orderId, {
        checkoutUrl: payqRes.paymentUrl,
        customerMobile,
        expiresAtMs,
      }),
      idempotencyKey
        ? saveOrderIdempotencyKey(authUser.uid, idempotencyKey, orderId, PAYMENT_ORDER_EXPIRY_MS)
        : Promise.resolve(),
    ]);
    recordPaymentTelemetry('order_created');

    return finish({
      freeEntryAuthorized: false,
      order: txRecord,
      checkoutUrl: payqRes.paymentUrl,
      orderStatusUrl: `/payment/${encodeURIComponent(orderId)}`,
      gatewayStatus: getSafePaymentGatewayStatus(cmsOverrides),
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return finish({ error: err.message }, err.status);
    }
    recordSystemError('/api/payments/create-order', 'ERROR', 'Unexpected error creating order');
    return finish(
      { error: err instanceof Error ? err.message : 'Unable to initialize payment order.' },
      500,
    );
  }
}
