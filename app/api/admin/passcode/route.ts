import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import firebaseConfig from '../../../../firebase-applet-config.json';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';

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

async function readCloudPasscodeDoc(
  bearerToken: string,
): Promise<{ hash: string; salt: string } | null> {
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
    };
  };
  const hash = json.fields?.hash?.stringValue;
  const salt = json.fields?.salt?.stringValue;
  if (!hash || !salt) return null;
  return { hash, salt };
}

async function writeCloudPasscodeDoc(
  bearerToken: string,
  hash: string,
  salt: string,
  updatedBy: string,
): Promise<void> {
  const docPath = `projects/${firebaseConfig.projectId}/databases/${
    firebaseConfig.firestoreDatabaseId || '(default)'
  }/documents/adminSecurity/passcode`;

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
            fields: {
              hash: { stringValue: hash },
              salt: { stringValue: salt },
              updatedBy: { stringValue: updatedBy.slice(0, 200) },
            },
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

    await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const cloudDoc = await readCloudPasscodeDoc(token);
    if (cloudDoc) {
      return NextResponse.json({ configured: true, mode: 'cloud' });
    }
    if (envConfigured) {
      return NextResponse.json({ configured: true, mode: 'env' });
    }
    return NextResponse.json({ configured: false, mode: 'unclaimed' });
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
      await writeCloudPasscodeDoc(token, hash, salt, verified.email || verified.uid);
      return NextResponse.json({ verified: true, mode: 'cloud' });
    }

    if (action === 'reset') {
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = hashPasscode(passcode, salt);
      await writeCloudPasscodeDoc(token, hash, salt, verified.email || verified.uid);
      return NextResponse.json({ verified: true, reset: true, mode: 'cloud' });
    }

    if (action === 'update') {
      const currentPasscode =
        typeof body.currentPasscode === 'string' ? body.currentPasscode.trim() : '';
      const existing = await readCloudPasscodeDoc(token);
      if (existing) {
        const candidateHash = hashPasscode(currentPasscode, existing.salt);
        const matches = crypto.timingSafeEqual(
          Buffer.from(candidateHash, 'hex'),
          Buffer.from(existing.hash, 'hex'),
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
      await writeCloudPasscodeDoc(token, hash, salt, verified.email || verified.uid);
      return NextResponse.json({ updated: true, mode: 'cloud' });
    }

    const cloudDoc = await readCloudPasscodeDoc(token);
    if (cloudDoc) {
      const candidateHash = hashPasscode(passcode, cloudDoc.salt);
      const valid = crypto.timingSafeEqual(
        Buffer.from(candidateHash, 'hex'),
        Buffer.from(cloudDoc.hash, 'hex'),
      );
      if (!valid) {
        return NextResponse.json({ error: 'Invalid Super Admin 2FA passcode.' }, { status: 403 });
      }
      return NextResponse.json({ verified: true, mode: 'cloud' });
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
