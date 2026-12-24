import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';
import {
  beginTrackedRequest,
  CircuitOpenError,
  fetchWithResilience,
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
  type FirestoreValue,
} from '@/lib/firestore-rest';
import {
  createRazorpaySdk,
  extractRazorpaySdkError,
  getRazorpayConfig,
  verifyRazorpayGatewayCredentials,
  type RazorpayCredentialCheckResult,
} from '@/lib/razorpay-config';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export async function GET(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  try {
    const cfg = getRazorpayConfig();
    const shouldVerify = req.nextUrl.searchParams.get('verify') === '1';

    let sdkInitialized = false;
    let liveReachable: boolean | null = null;
    let liveMessage: string | undefined;

    if (cfg.configured) {
      const sdk = createRazorpaySdk(cfg);
      sdkInitialized = Boolean(sdk);

      if (shouldVerify && sdkInitialized) {
        const cacheKey = `rzp_live_probe_${cfg.mode}_${cfg.maskedKeyId}`;
        let probe = await getCachedValue<RazorpayCredentialCheckResult>(cacheKey);
        if (!probe) {
          probe = await verifyRazorpayGatewayCredentials();
          await setCachedValue(cacheKey, probe, probe.ok ? 60_000 : 10_000);
        }
        liveReachable = probe.ok;
        liveMessage = probe.ok ? undefined : probe.message;
      }
    }

    recordRouteMetric('/api/razorpay/create-order', performance.now() - start, 200);
    return NextResponse.json(
      {
        configured: cfg.configured,
        sdkInitialized,
        liveReachable,
        ...(liveMessage ? { liveMessage } : {}),
        mode: cfg.mode,
        maskedKeyId: cfg.maskedKeyId,
        keyIdSource: cfg.keyIdEnvName,
        keySecretSource: cfg.keySecretEnvName,
        verificationMode: cfg.verificationMode,
      },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
          Pragma: 'no-cache',
        },
      },
    );
  } finally {
    done();
  }
}

export async function POST(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  let finalStatus = 200;

  const finish = (body: unknown, status = 200) => {
    finalStatus = status;
    recordRouteMetric('/api/razorpay/create-order', performance.now() - start, finalStatus);
    done();
    return NextResponse.json(body, {
      status,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      },
    });
  };

  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';

    const body = (await req.json()) as {
      drawId?: unknown;
      quantity?: unknown;
      idempotencyKey?: unknown;
      displayName?: unknown;
    };
    const drawId = typeof body.drawId === 'string' ? body.drawId.trim() : '';
    const rawQuantity = typeof body.quantity === 'number' ? Math.floor(body.quantity) : 1;
    const quantity = Number.isFinite(rawQuantity) ? rawQuantity : 1;
    const clientIdem =
      typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim().length >= 8
        ? body.idempotencyKey.trim().slice(0, 128)
        : crypto
            .createHash('sha256')
            .update(`${authUser.uid}:${drawId}:${quantity}:${Math.floor(Date.now() / 600_000)}`)
            .digest('hex')
            .slice(0, 48);

    if (!VALID_ID_RE.test(drawId)) {
      return finish({ error: 'Invalid draw identifier.' }, 400);
    }
    if (quantity < 1 || quantity > 10) {
      return finish({ error: 'You can purchase between 1 and 10 tickets at a time.' }, 400);
    }

    recordPaymentTelemetry('attempt');

    // Fetch authoritative draw details, user's draw entry count, and any existing pending/processing order
    const entryId = `${drawId}_${authUser.uid}`;
    const [drawRes, entryRes, userTxs] = await Promise.all([
      fetchWithResilience(
        'firestore',
        getFirestoreDocUrl('demonstrationDraws', drawId),
        { headers: { Authorization: `Bearer ${bearerToken}` } },
        { timeoutMs: 5000, maxRetries: 1, idempotent: true },
      ),
      fetchWithResilience(
        'firestore',
        getFirestoreDocUrl('demonstrationEntries', entryId),
        { headers: { Authorization: `Bearer ${bearerToken}` } },
        { timeoutMs: 5000, maxRetries: 1, idempotent: true },
      ),
      queryUserPaymentTransactionsRest(bearerToken, authUser.uid),
    ]);

    if (drawRes.status === 404) {
      return finish({ error: 'Selected draw was not found.' }, 404);
    }
    if (!drawRes.ok) {
      return finish({ error: 'Unable to validate draw status with database.' }, 502);
    }

    let existingUserTickets = 0;
    if (entryRes.ok) {
      const entryJson = (await entryRes.json()) as {
        fields?: { ticketCount?: FirestoreValue };
      };
      const recordedCount = readNum(entryJson.fields?.ticketCount);
      existingUserTickets = recordedCount > 0 ? recordedCount : 1;
    }

    if (existingUserTickets >= 10) {
      return finish(
        { error: 'Maximum limit reached: A user can purchase at most 10 tickets per draw.' },
        409,
      );
    }

    if (existingUserTickets + quantity > 10) {
      const allowedLeft = 10 - existingUserTickets;
      return finish(
        {
          error: `You already own ${existingUserTickets} ticket(s) in this draw. You can purchase at most ${allowedLeft} more ticket(s) (10 max per draw).`,
        },
        400,
      );
    }

    const drawJson = (await drawRes.json()) as {
      fields?: Record<string, FirestoreValue>;
    };

    const drawStatus = readStr(drawJson.fields?.status);
    const currentEntries = readNum(drawJson.fields?.currentEntries);
    const maxEntries = readNum(drawJson.fields?.maxEntries);
    const ticketPrice = readNum(drawJson.fields?.ticketPrice);
    const currency = (readStr(drawJson.fields?.currency) || 'INR').trim().toUpperCase();
    const drawName = (readStr(drawJson.fields?.name) || 'BLACK GOLD Draw').trim();

    if (drawStatus !== 'ACTIVE') {
      return finish(
        { error: `This draw is currently ${drawStatus || 'closed'} and not accepting entries.` },
        400,
      );
    }
    if (maxEntries > 0 && currentEntries + quantity > maxEntries) {
      const remainingSlots = Math.max(0, maxEntries - currentEntries);
      return finish(
        {
          error:
            remainingSlots === 0
              ? 'This draw has reached its maximum ticket capacity.'
              : `Only ${remainingSlots} ticket slot(s) remain in this draw.`,
        },
        400,
      );
    }

    if (ticketPrice <= 0) {
      return finish({
        freeEntry: true,
        amount: 0,
        currency,
        quantity,
        drawId,
        drawName,
      });
    }

    const cfg = getRazorpayConfig();
    const sdk = createRazorpaySdk(cfg);
    if (!cfg.configured || !sdk) {
      return finish(
        {
          configured: false,
          error:
            'Razorpay gateway keys are not configured yet. Please add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Settings -> Secrets and redeploy if needed.',
        },
        503,
      );
    }

    // Guard against duplicate charges / interrupted payments:
    // Check if there is an existing unresolved or un-issued transaction for this user + draw!
    const existingForDraw = userTxs.filter(
      (t) =>
        t.drawId === drawId &&
        t.gateway === 'RAZORPAY' &&
        (t.status === 'PAYMENT_PENDING' ||
          t.status === 'PAYMENT_PROCESSING' ||
          (t.status === 'PAYMENT_SUCCESSFUL' && !t.ticketsIssued)),
    );

    for (const pendingTx of existingForDraw) {
      try {
        const payList = (await sdk.orders.fetchPayments(pendingTx.orderId)) as {
          items?: Array<{ id?: string; status?: string; method?: string; amount?: number }>;
        };
        const captured = (payList.items || []).find(
          (p) => p.status === 'captured' || p.status === 'authorized',
        );
        if (captured && captured.id) {
          return finish(
            {
              configured: true,
              alreadyPaidPendingReconcile: true,
              existingOrderId: pendingTx.orderId,
              existingPaymentId: captured.id,
              quantity: pendingTx.quantity,
              message:
                'A completed payment from your previous attempt was detected. Reconciling and issuing your tickets automatically without charging you again.',
            },
            200,
          );
        }
      } catch {
        // Proceed to safe order reuse / creation check below
      }

      const createdAtMs =
        typeof pendingTx.createdAt === 'string' ? Date.parse(pendingTx.createdAt) : 0;
      const isFreshPending = createdAtMs > 0 && Date.now() - createdAtMs < 20 * 60 * 1000;
      if (
        (pendingTx.idempotencyKey === clientIdem || isFreshPending) &&
        pendingTx.quantity === quantity &&
        pendingTx.currency === currency &&
        pendingTx.status === 'PAYMENT_PENDING'
      ) {
        return finish({
          configured: true,
          freeEntry: false,
          reusedPendingOrder: true,
          keyId: cfg.keyId,
          orderId: pendingTx.orderId,
          amount: Math.round(pendingTx.amount * 100),
          currency: pendingTx.currency,
          quantity: pendingTx.quantity,
          drawId,
          drawName,
          idempotencyKey: pendingTx.idempotencyKey,
        });
      }
    }

    const amountSubunits = Math.round(ticketPrice * quantity * 100);
    if (amountSubunits < 100) {
      return finish(
        { error: 'Minimum payable amount for Razorpay checkout is 1.00.' },
        400,
      );
    }

    const receipt = `bg_${drawId.slice(0, 12)}_${authUser.uid.slice(0, 8)}_${Date.now().toString(36)}`.slice(
      0,
      40,
    );

    let createdOrder: { id?: string; amount?: number | string; currency?: string };
    try {
      createdOrder = (await sdk.orders.create({
        amount: amountSubunits,
        currency,
        receipt,
        notes: {
          drawId,
          uid: authUser.uid,
          quantity: String(quantity),
          drawName: drawName.slice(0, 80),
          idempotencyKey: clientIdem,
        },
      })) as { id?: string; amount?: number | string; currency?: string };
    } catch (sdkErr) {
      const parsedErr = extractRazorpaySdkError(sdkErr);
      recordPaymentTelemetry('failure');
      recordSystemError(
        '/api/razorpay/create-order',
        'ERROR',
        'Razorpay SDK order creation rejected',
        parsedErr.description,
      );
      return finish(
        {
          error: parsedErr.description || 'Unable to create Razorpay payment order.',
        },
        parsedErr.statusCode >= 400 && parsedErr.statusCode < 500 ? parsedErr.statusCode : 502,
      );
    }

    if (!createdOrder.id) {
      recordPaymentTelemetry('failure');
      return finish({ error: 'Razorpay returned an incomplete order response.' }, 502);
    }

    const finalAmountSubunits = Number(createdOrder.amount ?? amountSubunits);
    const finalCurrency = (createdOrder.currency || currency).toUpperCase();

    const safeDisplayName =
      typeof body.displayName === 'string' && body.displayName.trim()
        ? body.displayName.trim().slice(0, 80)
        : undefined;

    await createPaymentTransactionDoc(bearerToken, {
      orderId: createdOrder.id,
      idempotencyKey: clientIdem,
      userId: authUser.uid,
      userEmail: authUser.email || undefined,
      displayName: safeDisplayName,
      drawId,
      drawName,
      quantity,
      unitPrice: ticketPrice,
      amount: finalAmountSubunits / 100,
      currency: finalCurrency,
      status: 'PAYMENT_PENDING',
      gateway: 'RAZORPAY',
      ticketsIssued: false,
    }).catch((err) => {
      console.error('Failed to persist initial paymentTransactions record:', err);
    });

    return finish({
      configured: true,
      freeEntry: false,
      mode: cfg.mode,
      keyId: cfg.keyId,
      orderId: createdOrder.id,
      amount: finalAmountSubunits,
      currency: finalCurrency,
      quantity,
      drawId,
      drawName,
      idempotencyKey: clientIdem,
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return finish({ error: err.message }, err.status);
    }
    if (err instanceof CircuitOpenError) {
      recordSystemError('/api/razorpay/create-order', 'CRITICAL', err.message);
      return finish({ error: err.message }, 503);
    }
    recordSystemError(
      '/api/razorpay/create-order',
      'ERROR',
      err instanceof Error ? err.message : 'Unexpected order creation failure',
    );
    return finish({ error: 'Unable to initialize Razorpay payment order.' }, 500);
  }
}
