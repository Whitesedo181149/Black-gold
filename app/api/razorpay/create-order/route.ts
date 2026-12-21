import { NextRequest, NextResponse } from 'next/server';
import firebaseConfig from '../../../../firebase-applet-config.json';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function getRazorpayConfig() {
  const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  return {
    keyId,
    keySecret,
    configured: Boolean(keyId && keySecret),
    mode: keyId.startsWith('rzp_live_')
      ? ('live' as const)
      : keyId.startsWith('rzp_test_')
        ? ('test' as const)
        : ('unconfigured' as const),
  };
}

function getFirestoreDocUrl(collection: string, docId: string): string {
  const projectId = firebaseConfig.projectId;
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents/${collection}/${encodeURIComponent(docId)}`;
}

function readFirestoreNumber(field?: { integerValue?: string; doubleValue?: number }): number {
  if (!field) return 0;
  if (typeof field.doubleValue === 'number') return field.doubleValue;
  if (typeof field.integerValue === 'string') return Number(field.integerValue) || 0;
  return 0;
}

export async function GET() {
  const cfg = getRazorpayConfig();
  return NextResponse.json({
    configured: cfg.configured,
    mode: cfg.mode,
  });
}

export async function POST(req: NextRequest) {
  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';

    const body = (await req.json()) as { drawId?: unknown; quantity?: unknown };
    const drawId = typeof body.drawId === 'string' ? body.drawId.trim() : '';
    const rawQuantity = typeof body.quantity === 'number' ? Math.floor(body.quantity) : 1;
    const quantity = Number.isFinite(rawQuantity) ? rawQuantity : 1;
    if (!VALID_ID_RE.test(drawId)) {
      return NextResponse.json({ error: 'Invalid draw identifier.' }, { status: 400 });
    }
    if (quantity < 1 || quantity > 10) {
      return NextResponse.json(
        { error: 'You can purchase between 1 and 10 tickets at a time.' },
        { status: 400 },
      );
    }

    // Fetch authoritative draw details and user's existing draw entry count from Firestore
    const entryId = `${drawId}_${authUser.uid}`;
    const [drawRes, entryRes] = await Promise.all([
      fetch(getFirestoreDocUrl('demonstrationDraws', drawId), {
        headers: { Authorization: `Bearer ${bearerToken}` },
        cache: 'no-store',
      }),
      fetch(getFirestoreDocUrl('demonstrationEntries', entryId), {
        headers: { Authorization: `Bearer ${bearerToken}` },
        cache: 'no-store',
      }),
    ]);

    if (drawRes.status === 404) {
      return NextResponse.json({ error: 'Selected draw was not found.' }, { status: 404 });
    }
    if (!drawRes.ok) {
      return NextResponse.json(
        { error: 'Unable to validate draw status with database.' },
        { status: 502 },
      );
    }

    let existingUserTickets = 0;
    if (entryRes.ok) {
      const entryJson = (await entryRes.json()) as {
        fields?: {
          ticketCount?: { integerValue?: string; doubleValue?: number };
        };
      };
      const recordedCount = readFirestoreNumber(entryJson.fields?.ticketCount);
      existingUserTickets = recordedCount > 0 ? recordedCount : 1;
    }

    if (existingUserTickets >= 10) {
      return NextResponse.json(
        { error: 'Maximum limit reached: A user can purchase at most 10 tickets per draw.' },
        { status: 409 },
      );
    }

    if (existingUserTickets + quantity > 10) {
      const allowedLeft = 10 - existingUserTickets;
      return NextResponse.json(
        {
          error: `You already own ${existingUserTickets} ticket(s) in this draw. You can purchase at most ${allowedLeft} more ticket(s) (10 max per draw).`,
        },
        { status: 400 },
      );
    }

    const drawJson = (await drawRes.json()) as {
      fields?: {
        name?: { stringValue?: string };
        status?: { stringValue?: string };
        ticketPrice?: { integerValue?: string; doubleValue?: number };
        currency?: { stringValue?: string };
        currentEntries?: { integerValue?: string; doubleValue?: number };
        maxEntries?: { integerValue?: string; doubleValue?: number };
      };
    };

    const drawStatus = drawJson.fields?.status?.stringValue || '';
    const currentEntries = readFirestoreNumber(drawJson.fields?.currentEntries);
    const maxEntries = readFirestoreNumber(drawJson.fields?.maxEntries);
    const ticketPrice = readFirestoreNumber(drawJson.fields?.ticketPrice);
    const currency = (drawJson.fields?.currency?.stringValue || 'INR').trim().toUpperCase();
    const drawName = (drawJson.fields?.name?.stringValue || 'BLACK GOLD Draw').trim();

    if (drawStatus !== 'ACTIVE') {
      return NextResponse.json(
        { error: `This draw is currently ${drawStatus || 'closed'} and not accepting entries.` },
        { status: 400 },
      );
    }
    if (maxEntries > 0 && currentEntries + quantity > maxEntries) {
      const remainingSlots = Math.max(0, maxEntries - currentEntries);
      return NextResponse.json(
        {
          error:
            remainingSlots === 0
              ? 'This draw has reached its maximum ticket capacity.'
              : `Only ${remainingSlots} ticket slot(s) remain in this draw.`,
        },
        { status: 400 },
      );
    }

    if (ticketPrice <= 0) {
      return NextResponse.json({
        freeEntry: true,
        amount: 0,
        currency,
        quantity,
        drawId,
        drawName,
      });
    }

    const cfg = getRazorpayConfig();
    if (!cfg.configured) {
      return NextResponse.json(
        {
          configured: false,
          error:
            'Razorpay gateway keys are not configured yet. Please add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Settings -> Secrets.',
        },
        { status: 503 },
      );
    }

    const amountSubunits = Math.round(ticketPrice * quantity * 100);
    if (amountSubunits < 100) {
      return NextResponse.json(
        { error: 'Minimum payable amount for Razorpay checkout is 1.00.' },
        { status: 400 },
      );
    }

    const receipt = `bg_${drawId.slice(0, 12)}_${authUser.uid.slice(0, 8)}_${Date.now().toString(36)}`.slice(
      0,
      40,
    );
    const basicAuth = Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString('base64');

    const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: amountSubunits,
        currency,
        receipt,
        notes: {
          drawId,
          uid: authUser.uid,
          quantity: String(quantity),
          drawName: drawName.slice(0, 80),
        },
      }),
      cache: 'no-store',
    });

    const rzpBody = (await rzpRes.json()) as {
      id?: string;
      amount?: number;
      currency?: string;
      error?: { description?: string; reason?: string };
    };

    if (!rzpRes.ok || !rzpBody.id) {
      return NextResponse.json(
        {
          error:
            rzpBody.error?.description ||
            'Unable to create Razorpay payment order. Please check your Razorpay API keys.',
        },
        { status: 502 },
      );
    }

    return NextResponse.json({
      configured: true,
      freeEntry: false,
      keyId: cfg.keyId,
      orderId: rzpBody.id,
      amount: rzpBody.amount ?? amountSubunits,
      currency: rzpBody.currency ?? currency,
      quantity,
      drawId,
      drawName,
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error('Razorpay create-order error:', err);
    return NextResponse.json(
      { error: 'Unable to initialize Razorpay payment order.' },
      { status: 500 },
    );
  }
}
