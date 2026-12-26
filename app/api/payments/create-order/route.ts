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
import {
  callExternalPaymentGateway,
  getOrderByIdempotencyKey,
  getPaymentGatewayConfig,
  getSafePaymentGatewayStatus,
  saveOrderIdempotencyKey,
  signOrderIntegrityToken,
} from '@/lib/payment-gateway';
import {
  buildUpiAppDeepLinks,
  buildUpiIntentUri,
  isValidUpiVpa,
  MAX_TICKETS_PER_USER_PER_DRAW,
  PAYMENT_ORDER_EXPIRY_MS,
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
      idempotencyKey?: unknown;
      displayName?: unknown;
    };

    const drawId = typeof body.drawId === 'string' ? body.drawId.trim().replace(/[^a-zA-Z0-9_-]/g, '') : '';
    const quantity = typeof body.quantity === 'number' ? Math.floor(body.quantity) : Number(body.quantity);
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

    const userDoc = await getFirestoreDocWithToken('users', authUser.uid, bearerToken);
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

    const [drawDoc, entryDoc, cmsOverrides] = await Promise.all([
      getFirestoreDocWithToken('demonstrationDraws', drawId, bearerToken),
      getFirestoreDocWithToken('demonstrationEntries', `${drawId}_${authUser.uid}`, bearerToken),
      readCmsMerchantOverrides(),
    ]);

    if (!drawDoc?.fields) {
      return finish({ error: 'Draw not found in Firestore. Please refresh and try again.' }, 404);
    }

    const df = drawDoc.fields;
    const drawStatus = readStr(df.status);
    const drawName = readStr(df.name) || drawId;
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
      const freeOrderId = `BG-FREE-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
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

    const cfg = getPaymentGatewayConfig();
    if (!cfg.apiTokenConfigured || !cfg.webhookSecretConfigured) {
      const safeStatus = getSafePaymentGatewayStatus(cmsOverrides);
      return finish(
        {
          error:
            'Payment API credentials (PAYMENT_API_TOKEN & PAYMENT_WEBHOOK_SECRET) are not configured on the server yet.',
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
            existingExp > Date.now()
          ) {
            const vpa =
              (isValidUpiVpa(cmsOverrides.cmsMerchantUpiVpa)
                ? cmsOverrides.cmsMerchantUpiVpa
                : '') || cfg.envMerchantUpiVpa;
            const upiUri = vpa
              ? buildUpiIntentUri({
                  pa: vpa,
                  pn: cmsOverrides.cmsMerchantPayeeName,
                  am: totalAmount,
                  tr: existingOrderId,
                  tn: `${drawId} x${quantity} Tickets`,
                  cu: currency,
                })
              : '';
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
              upiUri,
              upiLinks: upiUri ? buildUpiAppDeepLinks(upiUri) : [],
              gatewayStatus: getSafePaymentGatewayStatus(cmsOverrides),
            });
          }
        }
      }
    }

    const orderId = `BG-ORD-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const nowIso = new Date().toISOString();
    const expiresAtMs = Date.now() + PAYMENT_ORDER_EXPIRY_MS;

    const effectiveVpa =
      (isValidUpiVpa(cmsOverrides.cmsMerchantUpiVpa) ? cmsOverrides.cmsMerchantUpiVpa : '') ||
      cfg.envMerchantUpiVpa;
    const payeeName = cmsOverrides.cmsMerchantPayeeName || cfg.envMerchantPayeeName || 'BLACK GOLD';

    let gatewayMode = cfg.externalGatewayConfigured
      ? 'EXTERNAL_GATEWAY_HMAC'
      : effectiveVpa
        ? 'DIRECT_UPI_HMAC_WEBHOOK'
        : 'TOKEN_WEBHOOK_READY';
    let gatewayOrderId = '';
    let checkoutUrl = '';
    let upiUri = effectiveVpa
      ? buildUpiIntentUri({
          pa: effectiveVpa,
          pn: payeeName,
          am: totalAmount,
          tr: orderId,
          tn: `${drawId} x${quantity} Tickets`,
          cu: currency,
        })
      : '';

    if (cfg.externalGatewayConfigured) {
      const gwRes = await callExternalPaymentGateway<Record<string, unknown>>(
        '/api/orders/create',
        {
          method: 'POST',
          body: {
            orderId,
            amount: totalAmount,
            currency,
            drawId,
            quantity,
            customerUid: authUser.uid,
            customerName: safeDisplayName,
            note: `${drawName} (${quantity} ticket${quantity > 1 ? 's' : ''})`,
          },
          idempotent: true,
        },
      );
      if (gwRes.ok && gwRes.data) {
        const d = gwRes.data;
        if (typeof d.gatewayOrderId === 'string') gatewayOrderId = d.gatewayOrderId.slice(0, 128);
        else if (typeof d.order_id === 'string') gatewayOrderId = d.order_id.slice(0, 128);
        if (typeof d.checkoutUrl === 'string' && d.checkoutUrl.startsWith('https://')) {
          checkoutUrl = d.checkoutUrl.slice(0, 500);
        } else if (typeof d.payment_url === 'string' && d.payment_url.startsWith('https://')) {
          checkoutUrl = d.payment_url.slice(0, 500);
        }
        if (typeof d.upiUri === 'string' && d.upiUri.startsWith('upi://pay?')) {
          upiUri = d.upiUri.slice(0, 600);
        }
      } else {
        recordSystemError(
          '/api/payments/create-order',
          'WARN',
          `External gateway unavailable: ${gwRes.error || 'unknown'}`,
        );
        if (!upiUri) {
          return finish(
            {
              error:
                'External payment gateway is temporarily unavailable and no fallback merchant UPI VPA is configured.',
            },
            502,
          );
        }
        gatewayMode = 'DIRECT_UPI_FALLBACK';
      }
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
      gatewayMode,
      ...(gatewayOrderId ? { gatewayOrderId } : {}),
      paymentSignature,
      ticketsIssued: false,
      escalatedToAdmin: false,
      expiresAtMs,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };

    const writeRes = await writeFirestoreDocWithToken(
      'paymentTransactions',
      orderId,
      txRecord,
      bearerToken,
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

    if (idempotencyKey) {
      await saveOrderIdempotencyKey(authUser.uid, idempotencyKey, orderId, PAYMENT_ORDER_EXPIRY_MS);
    }
    recordPaymentTelemetry('order_created');

    return finish({
      freeEntryAuthorized: false,
      order: txRecord,
      upiUri,
      upiLinks: upiUri ? buildUpiAppDeepLinks(upiUri) : [],
      checkoutUrl,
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
