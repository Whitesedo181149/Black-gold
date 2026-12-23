import crypto from 'node:crypto';
import type { NextRequest } from 'next/server';
import firebaseConfig from '../firebase-applet-config.json';
import { fetchWithResilience, touchActiveUser } from './enterprise-resilience';

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

interface CertCache {
  certs: Record<string, string>;
  expiresAtMs: number;
}

declare global {
  var _bgFirebaseCertCache: CertCache | undefined;
}

export interface VerifiedFirebaseToken {
  uid: string;
  email: string;
  emailVerified: boolean;
  claims: Record<string, unknown>;
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const raw = Buffer.from(padded, 'base64').toString('utf8');
  return JSON.parse(raw) as Record<string, unknown>;
}

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  const cached = global._bgFirebaseCertCache;
  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.certs;
  }

  const res = await fetchWithResilience(
    'google_certs',
    GOOGLE_CERTS_URL,
    {},
    { timeoutMs: 5000, maxRetries: 2, idempotent: true },
  );
  if (!res.ok) {
    throw new Error('Unable to retrieve Firebase verification certificates.');
  }
  const certs = (await res.json()) as Record<string, string>;
  const cacheControl = res.headers.get('cache-control') || '';
  const match = cacheControl.match(/max-age=(\d+)/i);
  const ttlMs = match ? Number(match[1]) * 1000 : 60 * 60 * 1000;

  global._bgFirebaseCertCache = {
    certs,
    expiresAtMs: Date.now() + Math.max(60_000, ttlMs),
  };

  return certs;
}

export async function verifyFirebaseBearerToken(
  req: NextRequest,
  options: { requireEmailVerified?: boolean } = { requireEmailVerified: true },
): Promise<VerifiedFirebaseToken> {
  const authHeader = req.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new FirebaseTokenError('Missing Bearer authentication token.', 401);
  }

  const token = authHeader.slice(7).trim();
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new FirebaseTokenError('Malformed Firebase ID token.', 401);
  }

  const [headerSeg, payloadSeg, sigSeg] = parts;
  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = decodeBase64UrlJson(headerSeg);
    payload = decodeBase64UrlJson(payloadSeg);
  } catch {
    throw new FirebaseTokenError('Invalid Firebase ID token encoding.', 401);
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string') {
    throw new FirebaseTokenError('Unsupported Firebase ID token header.', 401);
  }

  const certs = await fetchGooglePublicCerts();
  const pem = certs[header.kid];
  if (!pem) {
    // Refresh cert cache once in case keys rotated
    global._bgFirebaseCertCache = undefined;
    const freshCerts = await fetchGooglePublicCerts();
    if (!freshCerts[header.kid]) {
      throw new FirebaseTokenError('Unknown Firebase signing key.', 401);
    }
  }

  const signingCert = (await fetchGooglePublicCerts())[header.kid];
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerSeg}.${payloadSeg}`);
  verifier.end();

  const sigBuf = Buffer.from(sigSeg.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  const signatureValid = verifier.verify(signingCert, sigBuf);
  if (!signatureValid) {
    throw new FirebaseTokenError('Invalid Firebase ID token signature.', 401);
  }

  const projectId = firebaseConfig.projectId;
  const nowSec = Math.floor(Date.now() / 1000);
  const exp = typeof payload.exp === 'number' ? payload.exp : 0;
  const iat = typeof payload.iat === 'number' ? payload.iat : 0;
  const authTime = typeof payload.auth_time === 'number' ? payload.auth_time : 0;
  const aud = payload.aud;
  const iss = payload.iss;
  const sub = payload.sub;

  if (exp <= nowSec) {
    throw new FirebaseTokenError('Firebase ID token has expired.', 401);
  }
  if (iat > nowSec + 300 || authTime > nowSec + 300) {
    throw new FirebaseTokenError('Invalid Firebase ID token timestamps.', 401);
  }
  if (aud !== projectId) {
    throw new FirebaseTokenError('Firebase ID token audience mismatch.', 401);
  }
  if (iss !== `https://securetoken.google.com/${projectId}`) {
    throw new FirebaseTokenError('Firebase ID token issuer mismatch.', 401);
  }
  if (typeof sub !== 'string' || sub.length === 0 || sub.length > 128) {
    throw new FirebaseTokenError('Invalid Firebase subject claim.', 401);
  }

  const emailVerified = payload.email_verified === true;
  if (options.requireEmailVerified && !emailVerified) {
    throw new FirebaseTokenError(
      'Email verification required before accessing this endpoint.',
      403,
    );
  }

  touchActiveUser(sub);

  return {
    uid: sub,
    email: typeof payload.email === 'string' ? payload.email : '',
    emailVerified,
    claims: payload,
  };
}

export class FirebaseTokenError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}
