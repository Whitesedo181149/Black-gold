import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';

declare global {
  var _bgClaimedAdminHash: string | undefined;
  var _bgClaimedAdminSalt: string | undefined;
}

function hashPasscode(passcode: string, salt: string): string {
  return crypto.scryptSync(passcode, salt, 64).toString('hex');
}

export async function GET() {
  const envConfigured = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
  const claimed = Boolean(global._bgClaimedAdminHash);
  return NextResponse.json({
    configured: envConfigured || claimed,
    mode: envConfigured ? 'env' : claimed ? 'claimed' : 'unclaimed',
  });
}

export async function POST(req: NextRequest) {
  try {
    await verifyFirebaseBearerToken(req, { requireEmailVerified: true });

    const body = await req.json();
    const action = body.action === 'claim' ? 'claim' : 'verify';
    const passcode = typeof body.passcode === 'string' ? body.passcode.trim() : '';

    if (passcode.length < 4 || passcode.length > 64) {
      return NextResponse.json(
        { error: 'Passcode must be between 4 and 64 characters.' },
        { status: 400 },
      );
    }

    const envPasscode = process.env.ADMIN_PASSCODE?.trim();

    if (action === 'claim') {
      if (envPasscode) {
        return NextResponse.json(
          { error: 'Admin passcode is already managed by server environment configuration.' },
          { status: 409 },
        );
      }
      if (global._bgClaimedAdminHash) {
        return NextResponse.json(
          { error: 'First-run admin passcode has already been claimed.' },
          { status: 409 },
        );
      }
      const salt = crypto.randomBytes(16).toString('hex');
      global._bgClaimedAdminSalt = salt;
      global._bgClaimedAdminHash = hashPasscode(passcode, salt);
      return NextResponse.json({ verified: true, mode: 'claimed' });
    }

    if (envPasscode) {
      const a = Buffer.from(passcode);
      const b = Buffer.from(envPasscode);
      const valid = a.length === b.length && crypto.timingSafeEqual(a, b);
      if (!valid) {
        return NextResponse.json({ error: 'Invalid Super Admin 2FA passcode.' }, { status: 403 });
      }
      return NextResponse.json({ verified: true, mode: 'env' });
    }

    if (!global._bgClaimedAdminHash || !global._bgClaimedAdminSalt) {
      return NextResponse.json(
        { error: 'Admin passcode has not been initialized yet.', needsSetup: true },
        { status: 400 },
      );
    }

    const candidateHash = hashPasscode(passcode, global._bgClaimedAdminSalt);
    const valid = crypto.timingSafeEqual(
      Buffer.from(candidateHash, 'hex'),
      Buffer.from(global._bgClaimedAdminHash, 'hex'),
    );
    if (!valid) {
      return NextResponse.json({ error: 'Invalid Super Admin 2FA passcode.' }, { status: 403 });
    }

    return NextResponse.json({ verified: true, mode: 'claimed' });
  } catch (error) {
    if (error instanceof FirebaseTokenError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Admin passcode verification failed:', error);
    return NextResponse.json({ error: 'Failed to process admin verification.' }, { status: 500 });
  }
}
