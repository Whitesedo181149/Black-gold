import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import firebaseConfig from '../../../../firebase-applet-config.json';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';
import {
  clearAttemptsForKeys,
  extractClientIp,
  formatLockCountdown,
  getLockStatusForKeys,
  LOCKOUT_DURATION_MS,
  MAX_PASSWORD_ATTEMPTS,
  recordFailedAttemptForKeys,
} from '@/lib/login-rate-limit';

function hashPasscode(passcode: string, salt: string): string {
  return crypto.scryptSync(passcode, salt, 64).toString('hex');
}

function getBearerToken(req: NextRequest): string | null {
  const header = req.headers.get('authorization');
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim() || null;
}

function getFirestoreDocUrl(): string {
  const projectId = firebaseConfig.projectId;
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents/adminSecurity/passcode`;
}

function getCommitUrl(): string {
  const projectId = firebaseConfig.projectId;
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents:commit`;
}

interface CloudPasscodeDoc {
  hash: string;
  salt: string;
  updatedBy: string;
  failedAttempts: number;
  lockedUntilMs: number;
}

async function readCloudPasscodeDoc(bearerToken: string): Promise<CloudPasscodeDoc | null> {
  const res = await fetch(getFirestoreDocUrl(), {
    headers: { Authorization: `Bearer ${bearerToken}` },
    cache: 'no-store',
  });
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Firestore read failed (${res.status}): ${errText}`);
  }
  const json = (await res.json()) as {
    fields?: {
      hash?: { stringValue?: string };
      salt?: { stringValue?: string };
      updatedBy?: { stringValue?: string };
      failedAttempts?: { integerValue?: string };
      lockedUntilMs?: { integerValue?: string };
    };
  };
  const hash = json.fields?.hash?.stringValue;
  const salt = json.fields?.salt?.stringValue;
  if (!hash || !salt) return null;
  return {
    hash,
    salt,
    updatedBy: json.fields?.updatedBy?.stringValue || 'admin',
    failedAttempts: Number(json.fields?.failedAttempts?.integerValue || 0),
    lockedUntilMs: Number(json.fields?.lockedUntilMs?.integerValue || 0),
  };
}

async function writeCloudPasscodeDoc(
  bearerToken: string,
  hash: string,
  salt: string,
  updatedBy: string,
  lockFields?: { failedAttempts?: number; lockedUntilMs?: number; lastFailedIp?: string },
): Promise<void> {
  const docPath = `projects/${firebaseConfig.projectId}/databases/${
    firebaseConfig.firestoreDatabaseId || '(default)'
  }/documents/adminSecurity/passcode`;

  const fields: Record<string, unknown> = {
    hash: { stringValue: hash },
    salt: { stringValue: salt },
    updatedBy: { stringValue: updatedBy.slice(0, 200) },
  };
  if (typeof lockFields?.failedAttempts === 'number') {
    fields.failedAttempts = { integerValue: String(Math.max(0, Math.floor(lockFields.failedAttempts))) };
  }
  if (typeof lockFields?.lockedUntilMs === 'number') {
    fields.lockedUntilMs = { integerValue: String(Math.max(0, Math.floor(lockFields.lockedUntilMs))) };
  }
  if (lockFields?.lastFailedIp) {
    fields.lastFailedIp = { stringValue: lockFields.lastFailedIp.slice(0, 64) };
  }

  const res = await fetch(getCommitUrl(), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${bearerToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: docPath,
            fields,
          },
          updateTransforms: [
            {
              fieldPath: 'updatedAt',
              setToServerValue: 'REQUEST_TIME',
            },
          ],
        },
      ],
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Firestore write failed (${res.status}): ${errText}`);
  }
}

export async function GET(req: NextRequest) {
  try {
    const envConfigured = Boolean(
      process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0,
    );

    const token = getBearerToken(req);
    if (!token) {
      return NextResponse.json({
        configured: envConfigured,
        mode: envConfigured ? 'env' : 'auth_required',
      });
    }

    const verified = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const ip = extractClientIp(req);
    const rateKeys = [`admin-passcode:uid:${verified.uid}`, ...(ip !== 'unknown' ? [`admin-passcode:ip:${ip}`] : [])];
    const memStatus = getLockStatusForKeys(rateKeys);

    const cloudDoc = await readCloudPasscodeDoc(token);
    if (cloudDoc) {
      const now = Date.now();
      const cloudLockedUntil = cloudDoc.lockedUntilMs > now ? cloudDoc.lockedUntilMs : 0;
      const lockedUntilMs = Math.max(memStatus.lockedUntilMs, cloudLockedUntil);
      const locked = lockedUntilMs > now;
      const attempts = locked
        ? MAX_PASSWORD_ATTEMPTS
        : Math.max(memStatus.attempts, cloudDoc.lockedUntilMs > 0 && cloudDoc.lockedUntilMs <= now ? 0 : cloudDoc.failedAttempts);
      return NextResponse.json({
        configured: true,
        mode: 'cloud',
        locked,
        attempts,
        remainingAttempts: locked ? 0 : Math.max(0, MAX_PASSWORD_ATTEMPTS - attempts),
        maxAttempts: MAX_PASSWORD_ATTEMPTS,
        lockedUntilMs: locked ? lockedUntilMs : 0,
        remainingMs: locked ? lockedUntilMs - now : 0,
      });
    }
    if (envConfigured) {
      return NextResponse.json({
        configured: true,
        mode: 'env',
        ...memStatus,
      });
    }
    return NextResponse.json({ configured: false, mode: 'unclaimed', ...memStatus });
  } catch (error) {
    if (error instanceof FirebaseTokenError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Failed to read cloud admin passcode status:', error);
    return NextResponse.json({ configured: false, mode: 'unclaimed' });
  }
}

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
    const token = getBearerToken(req);
    if (!token) {
      return NextResponse.json({ error: 'Missing authentication token.' }, { status: 401 });
    }

    const adminAuthorized = await isVerifiedAdminFromToken(
      verified.uid,
      verified.email,
      token,
    );
    if (!adminAuthorized) {
      return NextResponse.json({ error: 'Super Admin privileges required.' }, { status: 403 });
    }

    const ip = extractClientIp(req);
    const rateKeys = [`admin-passcode:uid:${verified.uid}`, ...(ip !== 'unknown' ? [`admin-passcode:ip:${ip}`] : [])];

    const body = await req.json();
    const action =
      body.action === 'claim'
        ? 'claim'
        : body.action === 'update'
          ? 'update'
          : body.action === 'reset'
            ? 'reset'
            : 'verify';
    const passcode = typeof body.passcode === 'string' ? body.passcode.trim() : '';

    if (passcode.length < 4 || passcode.length > 64) {
      return NextResponse.json(
        { error: 'Passcode must be between 4 and 64 characters.' },
        { status: 400 },
      );
    }

    const envPasscode = process.env.ADMIN_PASSCODE?.trim();

    if (action === 'claim') {
      const existing = await readCloudPasscodeDoc(token);
      if (existing) {
        return NextResponse.json(
          { error: 'Admin passcode is already saved in Cloud Firestore. Please verify instead.' },
          { status: 409 },
        );
      }
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = hashPasscode(passcode, salt);
      await writeCloudPasscodeDoc(token, hash, salt, verified.email || verified.uid, {
        failedAttempts: 0,
        lockedUntilMs: 0,
      });
      clearAttemptsForKeys(rateKeys);
      return NextResponse.json({ verified: true, mode: 'cloud' });
    }

    if (action === 'reset') {
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = hashPasscode(passcode, salt);
      await writeCloudPasscodeDoc(token, hash, salt, verified.email || verified.uid, {
        failedAttempts: 0,
        lockedUntilMs: 0,
      });
      clearAttemptsForKeys(rateKeys);
      return NextResponse.json({ verified: true, reset: true, mode: 'cloud' });
    }

    // Check active 1-hour lock before verify/update
    const memStatus = getLockStatusForKeys(rateKeys);
    const cloudDoc = await readCloudPasscodeDoc(token);
    const now = Date.now();
    const cloudLockedUntil = cloudDoc && cloudDoc.lockedUntilMs > now ? cloudDoc.lockedUntilMs : 0;
    const effectiveLockedUntil = Math.max(memStatus.lockedUntilMs, cloudLockedUntil);

    if (effectiveLockedUntil > now) {
      const remainingMs = effectiveLockedUntil - now;
      return NextResponse.json(
        {
          error: `Wrong passcode entered 5 times. Locked for 1 hour — try again in ${formatLockCountdown(remainingMs)}.`,
          locked: true,
          attempts: MAX_PASSWORD_ATTEMPTS,
          remainingAttempts: 0,
          maxAttempts: MAX_PASSWORD_ATTEMPTS,
          lockedUntilMs: effectiveLockedUntil,
          remainingMs,
        },
        { status: 429 },
      );
    }

    if (action === 'update') {
      const currentPasscode =
        typeof body.currentPasscode === 'string' ? body.currentPasscode.trim() : '';
      if (cloudDoc) {
        const candidateHash = hashPasscode(currentPasscode, cloudDoc.salt);
        const matches = crypto.timingSafeEqual(
          Buffer.from(candidateHash, 'hex'),
          Buffer.from(cloudDoc.hash, 'hex'),
        );
        if (!matches) {
          return NextResponse.json(
            { error: 'Current admin passcode is incorrect.' },
            { status: 403 },
          );
        }
      } else if (envPasscode) {
        const a = Buffer.from(currentPasscode);
        const b = Buffer.from(envPasscode);
        const matches = a.length === b.length && crypto.timingSafeEqual(a, b);
        if (!matches) {
          return NextResponse.json(
            { error: 'Current admin passcode is incorrect.' },
            { status: 403 },
          );
        }
      }
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = hashPasscode(passcode, salt);
      await writeCloudPasscodeDoc(token, hash, salt, verified.email || verified.uid, {
        failedAttempts: 0,
        lockedUntilMs: 0,
      });
      clearAttemptsForKeys(rateKeys);
      return NextResponse.json({ updated: true, mode: 'cloud' });
    }

    const handleInvalidPasscode = async () => {
      const memNext = recordFailedAttemptForKeys(rateKeys);
      const prevCloudAttempts =
        cloudDoc && !(cloudDoc.lockedUntilMs > 0 && cloudDoc.lockedUntilMs <= now)
          ? cloudDoc.failedAttempts
          : 0;
      const nextAttempts = Math.min(
        MAX_PASSWORD_ATTEMPTS,
        Math.max(memNext.attempts, prevCloudAttempts + 1),
      );
      const locked = nextAttempts >= MAX_PASSWORD_ATTEMPTS;
      const lockedUntilMs = locked ? Math.max(memNext.lockedUntilMs, now + LOCKOUT_DURATION_MS) : 0;
      const remainingMs = locked ? lockedUntilMs - now : 0;
      const remainingAttempts = Math.max(0, MAX_PASSWORD_ATTEMPTS - nextAttempts);

      if (cloudDoc) {
        await writeCloudPasscodeDoc(token, cloudDoc.hash, cloudDoc.salt, cloudDoc.updatedBy, {
          failedAttempts: nextAttempts,
          lockedUntilMs,
          lastFailedIp: ip,
        });
      }

      if (locked) {
        return NextResponse.json(
          {
            error: `Wrong passcode entered 5 times. Locked for 1 hour — try again in ${formatLockCountdown(remainingMs)}.`,
            locked: true,
            attempts: MAX_PASSWORD_ATTEMPTS,
            remainingAttempts: 0,
            maxAttempts: MAX_PASSWORD_ATTEMPTS,
            lockedUntilMs,
            remainingMs,
          },
          { status: 429 },
        );
      }

      return NextResponse.json(
        {
          error: `Invalid Super Admin 2FA passcode. ${remainingAttempts} attempt${remainingAttempts === 1 ? '' : 's'} remaining before 1-hour lock (${nextAttempts}/${MAX_PASSWORD_ATTEMPTS}).`,
          locked: false,
          attempts: nextAttempts,
          remainingAttempts,
          maxAttempts: MAX_PASSWORD_ATTEMPTS,
          lockedUntilMs: 0,
          remainingMs: 0,
        },
        { status: 403 },
      );
    };

    if (cloudDoc) {
      const candidateHash = hashPasscode(passcode, cloudDoc.salt);
      const valid = crypto.timingSafeEqual(
        Buffer.from(candidateHash, 'hex'),
        Buffer.from(cloudDoc.hash, 'hex'),
      );
      if (!valid) {
        return handleInvalidPasscode();
      }
      clearAttemptsForKeys(rateKeys);
      if (cloudDoc.failedAttempts > 0 || cloudDoc.lockedUntilMs > 0) {
        await writeCloudPasscodeDoc(token, cloudDoc.hash, cloudDoc.salt, cloudDoc.updatedBy, {
          failedAttempts: 0,
          lockedUntilMs: 0,
        });
      }
      return NextResponse.json({ verified: true, mode: 'cloud' });
    }

    if (envPasscode) {
      const a = Buffer.from(passcode);
      const b = Buffer.from(envPasscode);
      const valid = a.length === b.length && crypto.timingSafeEqual(a, b);
      if (!valid) {
        return handleInvalidPasscode();
      }
      clearAttemptsForKeys(rateKeys);
      return NextResponse.json({ verified: true, mode: 'env' });
    }

    return NextResponse.json(
      { error: 'Admin passcode has not been initialized yet.', needsSetup: true },
      { status: 400 },
    );
  } catch (error) {
    if (error instanceof FirebaseTokenError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Admin passcode verification failed:', error);
    return NextResponse.json({ error: 'Failed to process admin verification.' }, { status: 500 });
  }
}
