import type { NextRequest } from 'next/server';

export const MAX_PASSWORD_ATTEMPTS = 5;
export const LOCKOUT_DURATION_MS = 60 * 60 * 1000; // 1 hour

export interface RateLimitRecord {
  attempts: number;
  lockedUntilMs: number;
  updatedAtMs: number;
}

export interface LockStatus {
  locked: boolean;
  attempts: number;
  remainingAttempts: number;
  maxAttempts: number;
  lockedUntilMs: number;
  remainingMs: number;
}

declare global {
  var _bgAuthRateLimitMap: Map<string, RateLimitRecord> | undefined;
}

function getStore(): Map<string, RateLimitRecord> {
  if (!global._bgAuthRateLimitMap) {
    global._bgAuthRateLimitMap = new Map<string, RateLimitRecord>();
  }
  if (global._bgAuthRateLimitMap.size > 5000) {
    const now = Date.now();
    for (const [k, rec] of global._bgAuthRateLimitMap.entries()) {
      const expiredLock = rec.lockedUntilMs > 0 && rec.lockedUntilMs <= now;
      const staleIdle = rec.lockedUntilMs === 0 && now - rec.updatedAtMs > LOCKOUT_DURATION_MS;
      if (expiredLock || staleIdle) {
        global._bgAuthRateLimitMap.delete(k);
      }
    }
  }
  return global._bgAuthRateLimitMap;
}

export function extractClientIp(req: NextRequest): string {
  const candidates = [
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim(),
    req.headers.get('x-real-ip')?.trim(),
    req.headers.get('cf-connecting-ip')?.trim(),
    req.headers.get('x-client-ip')?.trim(),
  ];

  for (const raw of candidates) {
    if (!raw) continue;
    const stripped = raw.replace(/^::ffff:/i, '').replace(/[^a-fA-F0-9.:%]/g, '').slice(0, 64);
    if (stripped) return stripped;
  }
  return 'unknown';
}

export function formatLockCountdown(remainingMs: number): string {
  const totalSec = Math.max(1, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins >= 60) {
    return '1 hour';
  }
  if (mins > 0) {
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${secs}s`;
}

function readActiveRecord(key: string): RateLimitRecord {
  const store = getStore();
  const existing = store.get(key);
  const now = Date.now();
  if (!existing) {
    return { attempts: 0, lockedUntilMs: 0, updatedAtMs: now };
  }
  // Reset automatically once the 1-hour lock expires
  if (existing.lockedUntilMs > 0 && existing.lockedUntilMs <= now) {
    store.delete(key);
    return { attempts: 0, lockedUntilMs: 0, updatedAtMs: now };
  }
  // Also decay stale partial attempts after 1 hour of inactivity
  if (existing.lockedUntilMs === 0 && now - existing.updatedAtMs > LOCKOUT_DURATION_MS) {
    store.delete(key);
    return { attempts: 0, lockedUntilMs: 0, updatedAtMs: now };
  }
  return existing;
}

export function getLockStatusForKeys(keys: string[]): LockStatus {
  const now = Date.now();
  let maxAttempts = 0;
  let maxLockedUntil = 0;

  for (const key of keys) {
    const rec = readActiveRecord(key);
    if (rec.attempts > maxAttempts) maxAttempts = rec.attempts;
    if (rec.lockedUntilMs > maxLockedUntil) maxLockedUntil = rec.lockedUntilMs;
  }

  const locked = maxLockedUntil > now;
  const remainingMs = locked ? maxLockedUntil - now : 0;
  const attempts = locked ? MAX_PASSWORD_ATTEMPTS : Math.min(maxAttempts, MAX_PASSWORD_ATTEMPTS);

  return {
    locked,
    attempts,
    remainingAttempts: locked ? 0 : Math.max(0, MAX_PASSWORD_ATTEMPTS - attempts),
    maxAttempts: MAX_PASSWORD_ATTEMPTS,
    lockedUntilMs: locked ? maxLockedUntil : 0,
    remainingMs,
  };
}

export function recordFailedAttemptForKeys(keys: string[]): LockStatus {
  const store = getStore();
  const now = Date.now();
  const current = getLockStatusForKeys(keys);

  if (current.locked) {
    return current;
  }

  const nextAttempts = Math.min(MAX_PASSWORD_ATTEMPTS, current.attempts + 1);
  const locked = nextAttempts >= MAX_PASSWORD_ATTEMPTS;
  const lockedUntilMs = locked ? now + LOCKOUT_DURATION_MS : 0;

  for (const key of keys) {
    store.set(key, {
      attempts: nextAttempts,
      lockedUntilMs,
      updatedAtMs: now,
    });
  }

  return {
    locked,
    attempts: nextAttempts,
    remainingAttempts: Math.max(0, MAX_PASSWORD_ATTEMPTS - nextAttempts),
    maxAttempts: MAX_PASSWORD_ATTEMPTS,
    lockedUntilMs,
    remainingMs: locked ? LOCKOUT_DURATION_MS : 0,
  };
}

export function clearAttemptsForKeys(keys: string[]): void {
  const store = getStore();
  for (const key of keys) {
    store.delete(key);
  }
}

async function redisFetchRecord(key: string): Promise<RateLimitRecord | null> {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return null;
  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/get/${encodeURIComponent(`bg:lock:${key}`)}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(1500),
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { result?: string | null };
    if (!json.result) return null;
    const parsed = JSON.parse(json.result) as RateLimitRecord;
    if (
      typeof parsed.attempts === 'number' &&
      typeof parsed.lockedUntilMs === 'number' &&
      typeof parsed.updatedAtMs === 'number'
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

async function redisWriteRecord(key: string, record: RateLimitRecord): Promise<void> {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return;
  try {
    const ttlSeconds = Math.ceil(LOCKOUT_DURATION_MS / 1000);
    await fetch(
      `${url.replace(/\/$/, '')}/set/${encodeURIComponent(`bg:lock:${key}`)}/${encodeURIComponent(JSON.stringify(record))}?EX=${ttlSeconds}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(1500),
      },
    );
  } catch {
    // Non-blocking distributed sync
  }
}

async function redisDeleteRecord(key: string): Promise<void> {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return;
  try {
    await fetch(`${url.replace(/\/$/, '')}/del/${encodeURIComponent(`bg:lock:${key}`)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(1500),
    });
  } catch {
    // Non-blocking distributed sync
  }
}

export async function getLockStatusForKeysAsync(keys: string[]): Promise<LockStatus> {
  const local = getLockStatusForKeys(keys);
  if (!process.env.UPSTASH_REDIS_REST_URL?.trim()) return local;

  const now = Date.now();
  const remoteRecords = await Promise.all(keys.map((k) => redisFetchRecord(k)));
  let maxAttempts = local.attempts;
  let maxLockedUntil = local.locked ? local.lockedUntilMs : 0;

  for (const rec of remoteRecords) {
    if (!rec) continue;
    if (rec.lockedUntilMs > now && rec.lockedUntilMs > maxLockedUntil) {
      maxLockedUntil = rec.lockedUntilMs;
    }
    if (rec.lockedUntilMs === 0 && now - rec.updatedAtMs <= LOCKOUT_DURATION_MS) {
      if (rec.attempts > maxAttempts) maxAttempts = rec.attempts;
    }
  }

  const locked = maxLockedUntil > now;
  const remainingMs = locked ? maxLockedUntil - now : 0;
  const attempts = locked ? MAX_PASSWORD_ATTEMPTS : Math.min(maxAttempts, MAX_PASSWORD_ATTEMPTS);

  return {
    locked,
    attempts,
    remainingAttempts: locked ? 0 : Math.max(0, MAX_PASSWORD_ATTEMPTS - attempts),
    maxAttempts: MAX_PASSWORD_ATTEMPTS,
    lockedUntilMs: locked ? maxLockedUntil : 0,
    remainingMs,
  };
}

export async function recordFailedAttemptForKeysAsync(keys: string[]): Promise<LockStatus> {
  const updated = recordFailedAttemptForKeys(keys);
  if (process.env.UPSTASH_REDIS_REST_URL?.trim()) {
    const now = Date.now();
    const record: RateLimitRecord = {
      attempts: updated.attempts,
      lockedUntilMs: updated.lockedUntilMs,
      updatedAtMs: now,
    };
    await Promise.all(keys.map((k) => redisWriteRecord(k, record)));
  }
  return updated;
}

export async function clearAttemptsForKeysAsync(keys: string[]): Promise<void> {
  clearAttemptsForKeys(keys);
  if (process.env.UPSTASH_REDIS_REST_URL?.trim()) {
    await Promise.all(keys.map((k) => redisDeleteRecord(k)));
  }
}
