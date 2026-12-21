import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import firebaseConfig from '../../../../firebase-applet-config.json';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_ORDER_RE = /^order_[A-Za-z0-9]{6,64}$/;
const VALID_PAYMENT_RE = /^pay_[A-Za-z0-9]{6,64}$/;
const VALID_SIG_RE = /^[a-f0-9]{64}$/i;

function getFirestoreDrawUrl(drawId: string): string {
  const projectId = firebaseConfig.projectId;
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents/demonstrationDraws/${encodeURIComponent(drawId)}`;
}

function readFirestoreNumber(field?: { integerValue?: string; doubleValue?: number }): number {
  if (!field) return 0;
  if (typeof field.doubleValue === 'number') return field.doubleValue;
  if (typeof field.integerValue === 'string') return Number(field.integerValue) || 0;
  return 0;
}

export async function POST(req: NextRequest) {
  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';

    const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
    const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
    if (!keyId || !keySecret) {
      return NextResponse.json(
        { error: 'Razorpay keys are not configured on the server.' },
        { status: 503 },
      );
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
      return NextResponse.json(
        { error: 'Invalid Razorpay payment verification payload.' },
        { status: 400 },
      );
    }

    // 1. Constant-time HMAC-SHA256 signature verification
    const expectedHex = crypto
      .createHmac('sha256', keySecret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    const sigBuf = Buffer.from(signature.toLowerCase(), 'hex');
    const expBuf = Buffer.from(expectedHex.toLowerCase(), 'hex');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return NextResponse.json(
        { error: 'Razorpay payment signature verification failed.' },
        { status: 400 },
      );
    }

    // 2. Verify authoritative draw price and Razorpay order/payment records server-side
    const basicAuth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const [drawRes, rzpOrderRes, rzpPayRes] = await Promise.all([
      fetch(getFirestoreDrawUrl(drawId), {
        headers: { Authorization: `Bearer ${bearerToken}` },
        cache: 'no-store',
      }),
      fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}`, {
        headers: { Authorization: `Basic ${basicAuth}` },
        cache: 'no-store',
      }),
      fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
        headers: { Authorization: `Basic ${basicAuth}` },
        cache: 'no-store',
      }),
    ]);

    if (!drawRes.ok) {
      return NextResponse.json({ error: 'Unable to verify draw details.' }, { status: 404 });
    }
    if (!rzpOrderRes.ok || !rzpPayRes.ok) {
      return NextResponse.json(
        { error: 'Unable to confirm payment status with Razorpay.' },
        { status: 502 },
      );
    }

    const drawJson = (await drawRes.json()) as {
      fields?: {
        ticketPrice?: { integerValue?: string; doubleValue?: number };
        currency?: { stringValue?: string };
      };
    };
    const expectedPrice = readFirestoreNumber(drawJson.fields?.ticketPrice);
    const expectedCurrency = (drawJson.fields?.currency?.stringValue || 'INR')
      .trim()
      .toUpperCase();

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
    };

    const orderQuantity = Math.max(1, Math.min(10, Math.floor(Number(rzpOrder.notes?.quantity || 1))));
    const expectedAmountSubunits = Math.round(expectedPrice * orderQuantity * 100);

    if (
      rzpOrder.notes?.drawId !== drawId ||
      rzpOrder.notes?.uid !== authUser.uid ||
      rzpPayment.order_id !== orderId
    ) {
      return NextResponse.json(
        { error: 'Payment record does not match the current user or draw.' },
        { status: 403 },
      );
    }

    if (rzpPayment.status !== 'captured' && rzpPayment.status !== 'authorized') {
      return NextResponse.json(
        { error: `Razorpay payment is ${rzpPayment.status || 'incomplete'}.` },
        { status: 402 },
      );
    }

    const paidSubunits = Number(rzpPayment.amount || 0);
    const paidCurrency = (rzpPayment.currency || 'INR').toUpperCase();
    if (paidSubunits < expectedAmountSubunits || paidCurrency !== expectedCurrency) {
      return NextResponse.json(
        { error: 'Paid amount or currency does not match the ticket total.' },
        { status: 400 },
      );
    }

    const rawMethod = (rzpPayment.method || 'gateway').toUpperCase().replace(/[^A-Z0-9_]/g, '');
    const methodLabel = `RAZORPAY_${rawMethod}`.slice(0, 40);

    return NextResponse.json({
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
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error('Razorpay verify-payment error:', err);
    return NextResponse.json(
      { error: 'Unable to verify Razorpay payment.' },
      { status: 500 },
    );
  }
}
