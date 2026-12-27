import { NextRequest, NextResponse } from 'next/server';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';
import {
  getFirestoreDocWithToken,
  isVerifiedAdminFromToken,
  readStr,
} from '@/lib/firestore-rest';
import { sanitizeOrderId } from '@/lib/payment-shared';
import { verifyTicketPayloadSignature } from '@/lib/server-ticket-issuer';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';
    const isAdmin = await isVerifiedAdminFromToken(authUser.uid, authUser.email, bearerToken);
    if (!isAdmin) {
      return NextResponse.json({ error: 'Admin privileges required.' }, { status: 403 });
    }

    const body = (await req.json().catch(() => ({}))) as { ticketId?: unknown };
    const ticketId = sanitizeOrderId(typeof body.ticketId === 'string' ? body.ticketId : '');
    if (!ticketId) {
      return NextResponse.json({ error: 'Valid ticketId is required.' }, { status: 400 });
    }

    const ticketDoc = await getFirestoreDocWithToken('tickets', ticketId, bearerToken);
    if (!ticketDoc?.fields) {
      return NextResponse.json({ authentic: false, error: 'Ticket not found.' }, { status: 404 });
    }

    const f = ticketDoc.fields;
    const qrPayload = readStr(f.qrCodeData) || readStr(f.qrPayload);
    const ticketNumber = readStr(f.ticketNumber) || ticketId;
    const drawId = readStr(f.drawId);
    const orderId = readStr(f.orderId) || readStr(f.paymentOrderId);
    const userId = readStr(f.userId);
    const paymentStatus = readStr(f.paymentStatus);

    const hmacValid = verifyTicketPayloadSignature({
      ticketId,
      ticketNumber,
      drawId,
      orderId,
      userId,
      qrPayload,
    });

    const isLegacyOrAdminGift =
      !qrPayload.startsWith('BG|') && (paymentStatus === 'FREE' || readStr(f.paymentMethod) === 'ADMIN_GIFT');

    return NextResponse.json({
      authentic: hmacValid || isLegacyOrAdminGift,
      signatureType: hmacValid ? 'HMAC_SHA256_VERIFIED' : isLegacyOrAdminGift ? 'LEGACY_OR_GIFT_RECORD' : 'UNVERIFIED_FORMAT',
      ticketId,
      ticketNumber,
      drawId,
      orderId,
      userId,
      paymentStatus: paymentStatus || 'PAID',
      ticketStatus: readStr(f.ticketStatus),
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: 'Unable to verify ticket authenticity.' }, { status: 500 });
  }
}
