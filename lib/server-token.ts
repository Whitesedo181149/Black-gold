import crypto from 'node:crypto';

const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DATASTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';
const TOKEN_CACHE_TTL_MS = 50 * 60 * 1000;

interface ServiceAccountCredentials {
  client_email: string;
  private_key: string;
}

interface CachedServerToken {
  accessToken: string;
  expiresAtMs: number;
}

declare global {
  var _bgServerTokenCache: CachedServerToken | undefined;
  var _bgServerTokenInFlight: Promise<string> | undefined;
}

function toBase64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function parseServiceAccountFromEnv(): ServiceAccountCredentials {
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (!raw) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT environment variable is not configured.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('FIREBASE_SERVICE_ACCOUNT is not valid JSON.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('FIREBASE_SERVICE_ACCOUNT must be a JSON object.');
  }

  const record = parsed as Record<string, unknown>;
  const clientEmail = typeof record.client_email === 'string' ? record.client_email.trim() : '';
  const rawKey = typeof record.private_key === 'string' ? record.private_key : '';
  const privateKey = rawKey.replace(/\\n/g, '\n').trim();

  if (!clientEmail || !privateKey) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT must contain client_email and private_key.');
  }

  return {
    client_email: clientEmail,
    private_key: privateKey,
  };
}

function createSignedJwt(creds: ServiceAccountCredentials): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = toBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = toBase64Url(
    JSON.stringify({
      iss: creds.client_email,
      sub: creds.client_email,
      aud: OAUTH_TOKEN_URL,
      scope: DATASTORE_SCOPE,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );

  const signingInput = `${header}.${payload}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = toBase64Url(signer.sign(creds.private_key));

  return `${signingInput}.${signature}`;
}

async function fetchNewServerToken(): Promise<string> {
  const creds = parseServiceAccountFromEnv();
  const assertion = createSignedJwt(creds);

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const res = await fetch(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
    cache: 'no-store',
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Failed to exchange service account JWT for access token (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as { access_token?: unknown };
  const accessToken = typeof data.access_token === 'string' ? data.access_token.trim() : '';
  if (!accessToken) {
    throw new Error('Google OAuth token response did not include an access_token.');
  }

  globalThis._bgServerTokenCache = {
    accessToken,
    expiresAtMs: Date.now() + TOKEN_CACHE_TTL_MS,
  };

  return accessToken;
}

export async function getServerToken(): Promise<string> {
  const cached = globalThis._bgServerTokenCache;
  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.accessToken;
  }

  if (globalThis._bgServerTokenInFlight) {
    return globalThis._bgServerTokenInFlight;
  }

  const promise = fetchNewServerToken().finally(() => {
    globalThis._bgServerTokenInFlight = undefined;
  });
  globalThis._bgServerTokenInFlight = promise;
  return promise;
}
