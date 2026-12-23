import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';
import {
  beginTrackedRequest,
  CircuitOpenError,
  fetchWithResilience,
  recordPaymentTelemetry,
  recordRouteMetric,
  recordSecurityAlert,
  recordSystemError,
} from '@/lib/enterprise-resilience';
import { extractClientIp } from '@/lib/login-rate-limit';
import {
  getFirestoreDocUrl,
  readNum,
  readStr,
  updatePaymentTransactionDoc,
  type FirestoreValue,
} from '@/lib/firestore-rest';
import { getRazorpayBasicAuthHeader, getRazorpayConfig } from '@/lib/razorpay-config';

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_ORDER_RE = /^order_[A-Za-z0-9]{6,64}$/;
const VALID_PAYMENT_RE = /^pay_[A-Za-z0-9]{6,64}$/;
const VALID_SIG_RE = /^[a-f0-9]{64}$/i;

export async function POST(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  const ip = extractClientIp(req);

  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/razorpay/verify-payment', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status });
  };

  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';

    const cfg = getRazorpayConfig();
    if (!cfg.configured) {
      return finish({ error: 'Razorpay API keys are not configured on the server.' }, 503);
    }

    const body = (await req.json()) as {
      drawId?: unknown;
      razorpay_order_id?: unknown;
      razorpay_payment_id?: unknown;
      razorpay_signature?: unknown;
    };

    const drawId = typeof body.drawId === 'string' ? body.drawId.trim() : '';
    const orderId = typeof body.razorpay_order_id === 'string' ? body.razorpay_order_id.trim() : '';
    const paymentId =
      typeof body.razorpay_payment_id === 'string' ? body.razorpay_payment_id.trim() : '';
    const signature =
      typeof body.razorpay_signature === 'string' ? body.razorpay_signature.trim() : '';

    if (
      !VALID_ID_RE.test(drawId) ||
      !VALID_ORDER_RE.test(orderId) ||
      !VALID_PAYMENT_RE.test(paymentId) ||
      !VALID_SIG_RE.test(signature)
    ) {
      return finish({ error: 'Invalid Razorpay payment verification payload.' }, 400);
    }

    // 1. Constant-time HMAC-SHA256 signature verification using API Key Secret
    const expectedHex = crypto
      .createHmac('sha256', cfg.keySecret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    const sigBuf = Buffer.from(signature.toLowerCase(), 'hex');
    const expBuf = Buffer.from(expectedHex.toLowerCase(), 'hex');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      recordPaymentTelemetry('failure');
      recordSecurityAlert(
        'PAYMENT_MISMATCH',
        ip,
        `HMAC signature verification failed for order ${orderId} / payment ${paymentId}.`,
      );
      await updatePaymentTransactionDoc(bearerToken, orderId, {
        status: { stringValue: 'PAYMENT_FAILED' },
        failureReason: { stringValue: 'Payment signature verification failed.' },
      }).catch(() => {});
      return finish({ error: 'Razorpay payment signature verification failed.' }, 400);
    }

    // 2. Verify authoritative draw price and Razorpay order/payment records server-side using API Key
    const authHeader = getRazorpayBasicAuthHeader(cfg);
    const [drawRes, rzpOrderRes, rzpPayRes] = await Promise.all([
      fetchWithResilience(
        'firestore',
        getFirestoreDocUrl('demonstrationDraws', drawId),
        { headers: { Authorization: `Bearer ${bearerToken}` } },
        { timeoutMs: 5000, maxRetries: 1, idempotent: true },
      ),
      fetchWithResilience(
        'razorpay',
        `https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}`,
        { headers: { Authorization: authHeader } },
        { timeoutMs: 6000, maxRetries: 2, idempotent: true },
      ),
      fetchWithResilience(
        'razorpay',
        `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
        { headers: { Authorization: authHeader } },
        { timeoutMs: 6000, maxRetries: 2, idempotent: true },
      ),
    ]);

    if (!drawRes.ok) {
      return finish({ error: 'Unable to verify draw details.' }, 404);
    }
    if (!rzpOrderRes.ok || !rzpPayRes.ok) {
      return finish({ error: 'Unable to confirm payment status with Razorpay.' }, 502);
    }

    const drawJson = (await drawRes.json()) as {
      fields?: Record<string, FirestoreValue>;
    };
    const expectedPrice = readNum(drawJson.fields?.ticketPrice);
    const expectedCurrency = (readStr(drawJson.fields?.currency) || 'INR').trim().toUpperCase();

    const rzpOrder = (await rzpOrderRes.json()) as {
      id?: string;
      amount?: number;
      currency?: string;
      notes?: Record<string, string>;
    };
    const rzpPayment = (await rzpPayRes.json()) as {
      id?: string;
      order_id?: string;
      status?: string;
      amount?: number;
      currency?: string;
      method?: string;
      error_description?: string;
    };

    const orderQuantity = Math.max(
      1,
      Math.min(10, Math.floor(Number(rzpOrder.notes?.quantity || 1))),
    );
    const expectedAmountSubunits = Math.round(expectedPrice * orderQuantity * 100);

    if (
      rzpOrder.notes?.drawId !== drawId ||
      rzpOrder.notes?.uid !== authUser.uid ||
      rzpPayment.order_id !== orderId
    ) {
      recordPaymentTelemetry('failure');
      recordSecurityAlert(
        'PAYMENT_MISMATCH',
        ip,
        `Order/UID mismatch for order ${orderId} claimed by uid ${authUser.uid}.`,
      );
      return finish({ error: 'Payment record does not match the current user or draw.' }, 403);
    }

    if (rzpPayment.status !== 'captured' && rzpPayment.status !== 'authorized') {
      const reason = rzpPayment.error_description || `Razorpay payment is ${rzpPayment.status || 'incomplete'}.`;
      recordPaymentTelemetry('failure');
      await updatePaymentTransactionDoc(bearerToken, orderId, {
        status: { stringValue: rzpPayment.status === 'failed' ? 'PAYMENT_FAILED' : 'PAYMENT_PROCESSING' },
        razorpayPaymentId: { stringValue: paymentId },
        failureReason: { stringValue: reason.slice(0, 400) },
      }).catch(() => {});
      return finish({ error: reason }, 402);
    }

    const paidSubunits = Number(rzpPayment.amount || 0);
    const paidCurrency = (rzpPayment.currency || 'INR').toUpperCase();
    if (paidSubunits < expectedAmountSubunits || paidCurrency !== expectedCurrency) {
      recordPaymentTelemetry('failure');
      recordSecurityAlert(
        'PAYMENT_MISMATCH',
        ip,
        `Paid amount (${paidCurrency} ${paidSubunits}) < expected (${expectedCurrency} ${expectedAmountSubunits}) for ${orderId}.`,
      );
      return finish({ error: 'Paid amount or currency does not match the ticket total.' }, 400);
    }

    const rawMethod = (rzpPayment.method || 'gateway').toUpperCase().replace(/[^A-Z0-9_]/g, '');
    const methodLabel = `RAZORPAY_${rawMethod}`.slice(0, 40);

    await updatePaymentTransactionDoc(
      bearerToken,
      orderId,
      {
        status: { stringValue: 'PAYMENT_SUCCESSFUL' },
        paymentMethod: { stringValue: methodLabel },
        razorpayPaymentId: { stringValue: paymentId },
      },
      true,
    ).catch(() => {});

    recordPaymentTelemetry('success');

    return finish({
      verified: true,
      orderId,
      paymentId,
      method: methodLabel,
      amountPaid: paidSubunits / 100,
      currency: paidCurrency,
      quantity: orderQuantity,
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return finish({ error: err.message }, err.status);
    }
    if (err instanceof CircuitOpenError) {
      recordSystemError('/api/razorpay/verify-payment', 'CRITICAL', err.message);
      return finish({ error: err.message }, 503);
    }
    recordSystemError(
      '/api/razorpay/verify-payment',
      'ERROR',
      err instanceof Error ? err.message : 'Verify payment failure',
    );
    return finish({ error: 'Unable to verify Razorpay payment.' }, 500);
  }
}
