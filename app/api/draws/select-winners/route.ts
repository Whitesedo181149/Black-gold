import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import firebaseConfig from '../../../../firebase-applet-config.json';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';

interface CandidateEntry {
  userId: string;
  ticketId: string;
  displayName: string;
}

const POSITION_LABELS = [
  'First Demonstration Winner',
  'Second Demonstration Winner',
  'Third Demonstration Winner',
] as const;

async function isVerifiedAdminFromToken(
  uid: string,
  email: string,
  bearerToken: string,
): Promise<boolean> {
  if (email.toLowerCase() === 'mandeepkumar63558@gmail.com') {
    return true;
  }
  const projectId = firebaseConfig.projectId;
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  const res = await fetch(
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents/admins/${uid}`,
    {
      headers: { Authorization: `Bearer ${bearerToken}` },
      cache: 'no-store',
    },
  );
  return res.ok;
}

export async function POST(req: NextRequest) {
  try {
    const verified = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const header = req.headers.get('authorization');
    const bearerToken = header && header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!bearerToken) {
      return NextResponse.json({ error: 'Missing authentication token.' }, { status: 401 });
    }
    const adminAuthorized = await isVerifiedAdminFromToken(
      verified.uid,
      verified.email,
      bearerToken,
    );
    if (!adminAuthorized) {
      return NextResponse.json({ error: 'Super Admin privileges required.' }, { status: 403 });
    }

    const body = await req.json();
    const drawId = typeof body.drawId === 'string' ? body.drawId.trim() : '';
    const drawName = typeof body.drawName === 'string' ? body.drawName.trim() : 'Demonstration Draw';
    const rawEntries = Array.isArray(body.entries) ? body.entries : [];

    if (!drawId) {
      return NextResponse.json({ error: 'drawId is required.' }, { status: 400 });
    }

    // Deduplicate participants by userId
    const uniqueByUser = new Map<string, CandidateEntry>();
    for (const item of rawEntries) {
      if (
        item &&
        typeof item.userId === 'string' &&
        typeof item.ticketId === 'string' &&
        typeof item.displayName === 'string' &&
        !uniqueByUser.has(item.userId)
      ) {
        uniqueByUser.set(item.userId, {
          userId: item.userId,
          ticketId: item.ticketId,
          displayName: item.displayName.slice(0, 80),
        });
      }
    }

    const pool: CandidateEntry[] = Array.from(uniqueByUser.values());
    if (pool.length === 0) {
      return NextResponse.json(
        { error: 'At least one participant entry is required to run simulated winner selection.' },
        { status: 400 },
      );
    }

    // Fisher-Yates partial shuffle using Node CSPRNG crypto.randomInt
    const selected: CandidateEntry[] = [];
    const remaining = [...pool];
    const targetCount = Math.min(3, remaining.length);

    for (let i = 0; i < targetCount; i++) {
      const idx = crypto.randomInt(0, remaining.length);
      selected.push(remaining[idx]);
      remaining.splice(idx, 1);
    }

    const auditSeed = `csprng-${crypto.randomBytes(12).toString('hex')}`;
    const auditHash = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          drawId,
          drawName,
          participantCount: pool.length,
          auditSeed,
          selectedTickets: selected.map((s) => s.ticketId),
          timestamp: new Date().toISOString(),
        }),
      )
      .digest('hex');

    const winners = selected.map((entry, idx) => ({
      winnerId: `${drawId}-pos-${idx + 1}`,
      drawId,
      drawName,
      userId: entry.userId,
      displayName: entry.displayName,
      ticketId: entry.ticketId,
      position: (idx + 1) as 1 | 2 | 3,
      positionLabel: POSITION_LABELS[idx],
      auditSeed,
      simulated: true,
    }));

    return NextResponse.json({
      drawId,
      auditHash,
      auditSeed,
      participantPoolSize: pool.length,
      winners,
    });
  } catch (error) {
    if (error instanceof FirebaseTokenError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Winner selection failed:', error);
    return NextResponse.json({ error: 'Server-side selection failed.' }, { status: 500 });
  }
}
