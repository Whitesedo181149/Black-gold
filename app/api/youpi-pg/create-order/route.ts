import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';
import {
  beginTrackedRequest,
  checkRateLimit,
  getCachedValue,
  recordPaymentTelemetry,
  recordRouteMetric,
  recordSystemError,
  setCachedValue,
} from '@/lib/enterprise-resilience';
import {
  createPaymentTransactionDoc,
  getFirestoreDocUrl,
  queryUserPaymentTransactionsRest,
  readNum,
  readStr,
  updatePaymentTransactionDoc,
  type FirestoreDocResponse,
} from '@/lib/firestore-rest';
import {
  createExternalYoupiPayment,
  fetchExternalYoupiPayment,
  getRuntimeYoupiPgConfig,
  verifyYoupiGatewayHealth,
} from '@/lib/youpi-pg';
import { buildUpiUri, isValidVpa, toPaise, toRupeesString } from '@/lib/youpi-pg-shared';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  try {
    const verify = req.nextUrl.searchParams.get('verify') === '1';
    const cfg = await getRuntimeYoupiPgConfig();

    let liveCheck: Awaited<ReturnType<typeof verifyYoupiGatewayHealth>> | null = null;
    if (verify) {
      const cacheKey = `yp:health:${cfg.mode}:${cfg.maskedIdentifier}`;
      liveCheck = await getCachedValue<Awaited<ReturnType<typeof verifyYoupiGatewayHealth>>>(cacheKey);
      if (!liveCheck) {
        liveCheck = await verifyYoupiGatewayHealth();
        await setCachedValue(cacheKey, liveCheck, liveCheck.ok ? 15_000 : 5_000);
      }
    }

    const status = 200;
    recordRouteMetric('/api/youpi-pg/create-order:GET', performance.now() - start, status);
    return NextResponse.json(
      {
        configured: cfg.configured,
        provider: 'Youpi PG',
        mode: cfg.mode,
        verificationMode: cfg.verificationMode,
        maskedIdentifier: cfg.maskedIdentifier,
        vpaSource: cfg.vpaSource,
        payeeVpa: cfg.payeeVpa || null,
        payeeName: cfg.payeeName,
        webhookSecretConfigured: cfg.webhookSecretConfigured,
        liveReachable: liveCheck ? liveCheck.ok : cfg.configured,
        liveMessage: liveCheck
          ? liveCheck.message
          : cfg.configured
            ? `Youpi PG ${cfg.mode === 'external_portal' ? 'Portal' : 'Direct UPI'} ready.`
            : 'Merchant UPI VPA or Youpi PG Portal URL required.',
      },
      { status, headers: { 'Cache-Control': 'no-store' } },
    );
  } finally {
    done();
  }
}

export async function POST(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/youpi-pg/create-order', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  };

  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';

    const rl = await checkRateLimit(`yp:create:${authUser.uid}`, 20, 60_000);
    if (!rl.allowed) {
      return finish({ error: 'Too many order attempts. Please wait a minute and retry.' }, 429);
    }

    const body = (await req.json().catch(() => ({}))) as {
      drawId?: string;
      quantity?: number;
      idempotencyKey?: string;
      returnUrl?: string;
    };

    const drawId = String(body.drawId || '').trim();
    const quantity = Number.isFinite(body.quantity) ? Math.floor(Number(body.quantity)) : 1;
    const clientIdem = String(body.idempotencyKey || '').trim().slice(0, 128);

    if (!drawId || !/^[a-zA-Z0-9_-]{1,128}$/.test(drawId)) {
      return finish({ error: 'Invalid draw identifier.' }, 400);
    }
    if (quantity < 1 || quantity > 10) {
      return finish({ error: 'Ticket quantity must be between 1 and 10 per draw.' }, 400);
    }

    const [drawRes, entryRes] = await Promise.all([
      fetch(getFirestoreDocUrl('demonstrationDraws', drawId), {
        headers: { Authorization: `Bearer ${bearerToken}` },
        cache: 'no-store',
      }),
      fetch(getFirestoreDocUrl('demonstrationEntries', `${drawId}_${authUser.uid}`), {
        headers: { Authorization: `Bearer ${bearerToken}` },
        cache: 'no-store',
      }),
    ]);

    if (!drawRes.ok) {
      return finish({ error: 'Selected draw could not be found in Firestore.' }, 404);
    }

    const drawDoc = (await drawRes.json()) as FirestoreDocResponse;
    const df = drawDoc.fields || {};
    const drawName = readStr(df.name) || drawId;
    const drawStatus = readStr(df.status);
    const ticketPrice = readNum(df.ticketPrice);
    const currency = (readStr(df.currency) || 'INR').toUpperCase();
    const currentEntries = readNum(df.currentEntries);
    const maxEntries = readNum(df.maxEntries);

    if (drawStatus !== 'ACTIVE') {
      return finish({ error: 'Bookings are closed for this draw.' }, 400);
    }
    if (currentEntries + quantity > maxEntries) {
      const left = Math.max(0, maxEntries - currentEntries);
      return finish(
        {
          error:
            left === 0
              ? 'This draw is already full.'
              : `Only ${left} ticket slot(s) remaining in this draw.`,
        },
        400,
      );
    }

    let prevUserTickets = 0;
    if (entryRes.ok) {
      const entryDoc = (await entryRes.json()) as FirestoreDocResponse;
      prevUserTickets = Math.max(1, readNum(entryDoc.fields?.ticketCount) || 1);
    }
    if (prevUserTickets + quantity > 10) {
      const left = Math.max(0, 10 - prevUserTickets);
      return finish(
        {
          error:
            left === 0
              ? 'Maximum limit of 10 tickets per user per draw reached.'
              : `You already own ${prevUserTickets} ticket(s). You can buy at most ${left} more.`,
        },
        400,
      );
    }

    if (ticketPrice <= 0) {
      return finish({
        configured: true,
        freeEntry: true,
        mode: 'free',
        amountRupees: '0.00',
        amountPaise: '0',
        currency,
        quantity,
        drawId,
        drawName,
      });
    }

    const cfg = await getRuntimeYoupiPgConfig();
    if (!cfg.configured) {
      return finish(
        {
          error:
            'Youpi PG UPI gateway is not configured yet. Set Merchant UPI VPA in Admin Panel -> K. Site Settings or configure YOUPI_PG_VPA / YOUPI_PG_API_URL in Secrets.',
          requiresSetup: true,
        },
        503,
      );
    }

    const unitPaise = toPaise(ticketPrice);
    const totalPaise = unitPaise * BigInt(quantity);
    const amountRupees = toRupeesString(totalPaise);
    const amountNumber = Number(amountRupees);

    const existingTxs = await queryUserPaymentTransactionsRest(bearerToken, authUser.uid);

    if (clientIdem) {
      const idemMatch = existingTxs.find((t) => t.idempotencyKey === clientIdem);
      if (idemMatch && idemMatch.gateway === 'YOUPI_PG') {
        if (idemMatch.status === 'PAYMENT_SUCCESSFUL' && idemMatch.ticketsIssued) {
          return finish({
            configured: true,
            freeEntry: false,
            alreadyCompleted: true,
            orderId: idemMatch.orderId,
            issuedTicketIds: idemMatch.issuedTicketIds || [],
          });
        }
      }
    }

    const fifteenMinAgo = Date.now() - 15 * 60 * 1000;
    const reusableOrder = existingTxs.find((tx) => {
      if (tx.gateway !== 'YOUPI_PG') return false;
      if (tx.drawId !== drawId || tx.quantity !== quantity) return false;
      if (Math.round(tx.amount * 100) !== Number(totalPaise)) return false;
      if (tx.status !== 'PAYMENT_PENDING' && tx.status !== 'PAYMENT_PROCESSING') return false;
      const createdMs =
        typeof tx.createdAt === 'string'
          ? Date.parse(tx.createdAt)
          : tx.createdAt instanceof Date
            ? tx.createdAt.getTime()
            : 0;
      return createdMs > fifteenMinAgo;
    });

    if (reusableOrder) {
      if (cfg.mode === 'external_portal' && reusableOrder.youpiPaymentId) {
        const upstream = await fetchExternalYoupiPayment(cfg, reusableOrder.youpiPaymentId);
        if (upstream && ['SUCCESS', 'PAID', 'COMPLETED'].includes(upstream.status.toUpperCase())) {
          await updatePaymentTransactionDoc(bearerToken, reusableOrder.orderId, {
            status: { stringValue: 'PAYMENT_SUCCESSFUL' },
            ...(upstream.utr ? { utrNumber: { stringValue: upstream.utr.slice(0, 40) } } : {}),
            paymentMethod: { stringValue: 'YOUPI_PORTAL' },
          });
          return finish({
            configured: true,
            freeEntry: false,
            reconciledCompleted: true,
            orderId: reusableOrder.orderId,
            paymentId: reusableOrder.youpiPaymentId,
            utrNumber: upstream.utr || reusableOrder.utrNumber,
          });
        }
      }

      const upiUri = isValidVpa(cfg.payeeVpa)
        ? buildUpiUri({
            payeeVpa: cfg.payeeVpa,
            payeeName: cfg.payeeName,
            amountPaise: totalPaise,
            transactionRef: reusableOrder.orderId,
            transactionNote: `${drawName} x${quantity}`,
            currency,
          })
        : null;

      return finish({
        configured: true,
        freeEntry: false,
        reusedPendingOrder: true,
        mode: cfg.mode,
        verificationMode: cfg.verificationMode,
        orderId: reusableOrder.orderId,
        paymentId: reusableOrder.youpiPaymentId || null,
        upiUri,
        checkoutUrl: reusableOrder.checkoutUrl || null,
        payeeVpa: cfg.payeeVpa || null,
        payeeName: cfg.payeeName,
        amountRupees,
        amountPaise: totalPaise.toString(),
        currency,
        quantity,
        drawId,
        drawName,
        existingUtr: reusableOrder.utrNumber || null,
        existingStatus: reusableOrder.status,
        expiresInSec: 300,
        idempotencyKey: reusableOrder.idempotencyKey,
      });
    }

    const orderId = `YP-${Date.now().toString(36).toUpperCase()}-${crypto
      .randomBytes(3)
      .toString('hex')
      .toUpperCase()}`;
    const idempotencyKey =
      clientIdem ||
      `idem-${authUser.uid.slice(0, 12)}-${drawId.slice(0, 16)}-${Date.now().toString(36)}`;

    let youpiPaymentId = '';
    let checkoutUrl = '';
    let upiUri: string | null = null;

    if (cfg.mode === 'external_portal') {
      const origin = req.nextUrl.origin || 'https://blackgold.local';
      const safeReturnUrl =
        body.returnUrl && /^https?:\/\//i.test(body.returnUrl)
          ? body.returnUrl
          : `${origin}/dashboard?youpiOrder=${encodeURIComponent(orderId)}`;

      const created = await createExternalYoupiPayment(cfg, {
        orderId,
        amountPaise: totalPaise,
        currency,
        returnUrl: safeReturnUrl,
        idempotencyKey,
        customer: {
          fullName: String(authUser.claims.name || 'Participant').slice(0, 80),
        },
        metadata: {
          drawId,
          drawName,
          quantity: String(quantity),
          userId: authUser.uid,
        },
      });
      youpiPaymentId = created.paymentId || '';
      checkoutUrl = created.checkoutUrl || '';
      upiUri = created.upiUri || null;
      if (!upiUri && isValidVpa(cfg.payeeVpa)) {
        upiUri = buildUpiUri({
          payeeVpa: cfg.payeeVpa,
          payeeName: cfg.payeeName,
          amountPaise: totalPaise,
          transactionRef: orderId,
          transactionNote: `${drawName} x${quantity}`,
          currency,
        });
      }
    } else {
      upiUri = buildUpiUri({
        payeeVpa: cfg.payeeVpa,
        payeeName: cfg.payeeName,
        amountPaise: totalPaise,
        transactionRef: orderId,
        transactionNote: `${drawName} x${quantity}`,
        currency,
      });
    }

    const displayName =
      typeof authUser.claims.name === 'string' && authUser.claims.name.trim()
        ? authUser.claims.name.trim().slice(0, 80)
        : authUser.email.split('@')[0] || 'Participant';

    const persisted = await createPaymentTransactionDoc(bearerToken, {
      orderId,
      idempotencyKey,
      userId: authUser.uid,
      userEmail: authUser.email,
      displayName,
      drawId,
      drawName,
      quantity,
      unitPrice: ticketPrice,
      amount: amountNumber,
      currency,
      status: 'PAYMENT_PENDING',
      gateway: 'YOUPI_PG',
      paymentMethod: cfg.mode === 'external_portal' ? 'YOUPI_PORTAL' : 'YOUPI_UPI',
      ...(youpiPaymentId ? { youpiPaymentId } : {}),
      ...(checkoutUrl ? { checkoutUrl } : {}),
      ticketsIssued: false,
      issuedTicketIds: [],
      refundStatus: 'NONE',
      reconcileAttempts: 0,
      escalatedToAdmin: false,
    });

    if (!persisted) {
      recordSystemError('/api/youpi-pg/create-order', 'ERROR', 'Failed to persist Youpi PG order.');
      return finish({ error: 'Unable to initialize payment ledger in Firestore.' }, 500);
    }

    recordPaymentTelemetry('attempt');

    return finish({
      configured: true,
      freeEntry: false,
      mode: cfg.mode,
      verificationMode: cfg.verificationMode,
      orderId,
      paymentId: youpiPaymentId || null,
      upiUri,
      checkoutUrl: checkoutUrl || null,
      payeeVpa: cfg.payeeVpa || null,
      payeeName: cfg.payeeName,
      amountRupees,
      amountPaise: totalPaise.toString(),
      currency,
      quantity,
      drawId,
      drawName,
      expiresInSec: 300,
      idempotencyKey,
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return finish({ error: err.message }, err.status);
    }
    const msg = err instanceof Error ? err.message : 'Unable to initiate Youpi PG order.';
    recordSystemError('/api/youpi-pg/create-order', 'ERROR', msg);
    return finish({ error: msg }, 500);
  }
}
