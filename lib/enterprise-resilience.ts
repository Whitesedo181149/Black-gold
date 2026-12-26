import os from 'node:os';

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

interface CircuitRecord {
  state: CircuitState;
  failures: number;
  lastFailureAtMs: number;
  nextAttemptAtMs: number;
  successCount: number;
}

export interface RouteMetricSample {
  route: string;
  durationMs: number;
  status: number;
  timestampMs: number;
}

export interface SystemErrorLog {
  id: string;
  timestampIso: string;
  route: string;
  severity: 'WARN' | 'ERROR' | 'CRITICAL';
  message: string;
  details?: string;
}

export interface SecurityAlertItem {
  id: string;
  timestampIso: string;
  category:
    | 'RATE_LIMIT'
    | 'AUTH_LOCKOUT'
    | 'WEBHOOK_SIGNATURE'
    | 'PAYMENT_MISMATCH'
    | 'CIRCUIT_OPEN';
  ip: string;
  summary: string;
}

export interface WebhookQueueRecord {
  eventId: string;
  event: string;
  orderId?: string;
  paymentId?: string;
  refundId?: string;
  receivedAtIso: string;
  status: 'PROCESSED' | 'QUEUED_FOR_RECONCILE' | 'FAILED';
  attempts: number;
  payloadSummary: string;
}

interface CacheEntry<T> {
  value: T;
  expiresAtMs: number;
}

interface RateBucket {
  count: number;
  resetAtMs: number;
}

interface EnterpriseState {
  startedAtMs: number;
  totalRequests: number;
  totalErrors: number;
  concurrentRequests: number;
  concurrentLogins: number;
  loginSuccessCount: number;
  loginFailureCount: number;
  paymentAttempts: number;
  paymentSuccessCount: number;
  paymentFailureCount: number;
  refundSuccessCount: number;
  refundFailureCount: number;
  activeUsers: Map<string, number>; // uid -> lastSeenMs
  routeSamples: RouteMetricSample[];
  errorLogs: SystemErrorLog[];
  securityAlerts: SecurityAlertItem[];
  webhookEvents: Map<string, WebhookQueueRecord>;
  circuits: Map<string, CircuitRecord>;
  rateBuckets: Map<string, RateBucket>;
  cache: Map<string, CacheEntry<unknown>>;
  prevCpuUsage: NodeJS.CpuUsage;
  prevCpuSampleMs: number;
  lastCpuPercent: number;
}

declare global {
  var _bgEnterpriseState: EnterpriseState | undefined;
}

function getState(): EnterpriseState {
  if (!global._bgEnterpriseState) {
    global._bgEnterpriseState = {
      startedAtMs: Date.now(),
      totalRequests: 0,
      totalErrors: 0,
      concurrentRequests: 0,
      concurrentLogins: 0,
      loginSuccessCount: 0,
      loginFailureCount: 0,
      paymentAttempts: 0,
      paymentSuccessCount: 0,
      paymentFailureCount: 0,
      refundSuccessCount: 0,
      refundFailureCount: 0,
      activeUsers: new Map(),
      routeSamples: [],
      errorLogs: [],
      securityAlerts: [],
      webhookEvents: new Map(),
      circuits: new Map(),
      rateBuckets: new Map(),
      cache: new Map(),
      prevCpuUsage: process.cpuUsage(),
      prevCpuSampleMs: Date.now(),
      lastCpuPercent: 0,
    };
  }
  return global._bgEnterpriseState;
}

// --- Distributed-Ready Upstash/Redis Optional Adapter ---
export function isRedisConfigured(): boolean {
  return Boolean(
    process.env.UPSTASH_REDIS_REST_URL?.trim() && process.env.UPSTASH_REDIS_REST_TOKEN?.trim(),
  );
}

export async function redisCommand<T = unknown>(command: (string | number)[]): Promise<T | null> {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(command),
      signal: controller.signal,
      cache: 'no-store',
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const json = (await res.json()) as { result?: T };
    return json.result ?? null;
  } catch {
    return null;
  }
}

// --- Rate Limiting (Sliding Window / Redis-Ready) ---
export async function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number,
): Promise<{ allowed: boolean; remaining: number; resetAtMs: number; limit: number }> {
  const now = Date.now();
  const state = getState();

  if (isRedisConfigured()) {
    const redisKey = `rl:${key}`;
    const count = await redisCommand<number>(['INCR', redisKey]);
    if (typeof count === 'number') {
      if (count === 1) {
        await redisCommand(['PEXPIRE', redisKey, windowMs]);
      }
      return {
        allowed: count <= maxRequests,
        remaining: Math.max(0, maxRequests - count),
        resetAtMs: now + windowMs,
        limit: maxRequests,
      };
    }
  }

  // Bounded in-memory cleanup
  if (state.rateBuckets.size > 15000) {
    for (const [k, b] of state.rateBuckets.entries()) {
      if (b.resetAtMs <= now) {
        state.rateBuckets.delete(k);
      }
    }
  }

  const existing = state.rateBuckets.get(key);
  if (!existing || existing.resetAtMs <= now) {
    const next: RateBucket = { count: 1, resetAtMs: now + windowMs };
    state.rateBuckets.set(key, next);
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - 1),
      resetAtMs: next.resetAtMs,
      limit: maxRequests,
    };
  }

  existing.count += 1;
  return {
    allowed: existing.count <= maxRequests,
    remaining: Math.max(0, maxRequests - existing.count),
    resetAtMs: existing.resetAtMs,
    limit: maxRequests,
  };
}

// --- Bounded LRU Cache (Memory + Redis Read-Through) ---
export async function getCachedValue<T>(key: string): Promise<T | null> {
  const state = getState();
  const entry = state.cache.get(key);
  const now = Date.now();
  if (entry && entry.expiresAtMs > now) {
    return entry.value as T;
  }
  if (entry) {
    state.cache.delete(key);
  }

  if (isRedisConfigured()) {
    const raw = await redisCommand<string>(['GET', `cache:${key}`]);
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw) as T;
        state.cache.set(key, { value: parsed, expiresAtMs: now + 5000 });
        return parsed;
      } catch {
        // ignore invalid json
      }
    }
  }

  return null;
}

export async function setCachedValue<T>(key: string, value: T, ttlMs: number): Promise<void> {
  const state = getState();
  if (state.cache.size > 2000) {
    const firstKey = state.cache.keys().next().value;
    if (firstKey) state.cache.delete(firstKey);
  }
  state.cache.set(key, { value, expiresAtMs: Date.now() + ttlMs });

  if (isRedisConfigured()) {
    await redisCommand(['SET', `cache:${key}`, JSON.stringify(value), 'PX', ttlMs]);
  }
}

// --- Circuit Breaker + Timeout + Retry with Backoff ---
const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_OPEN_COOLDOWN_MS = 30_000;

function getCircuit(serviceName: string): CircuitRecord {
  const state = getState();
  let rec = state.circuits.get(serviceName);
  if (!rec) {
    rec = {
      state: 'CLOSED',
      failures: 0,
      lastFailureAtMs: 0,
      nextAttemptAtMs: 0,
      successCount: 0,
    };
    state.circuits.set(serviceName, rec);
  }
  if (rec.state === 'OPEN' && Date.now() >= rec.nextAttemptAtMs) {
    rec.state = 'HALF_OPEN';
  }
  return rec;
}

export function getCircuitSnapshot(): Record<string, CircuitRecord> {
  const state = getState();
  const out: Record<string, CircuitRecord> = {};
  for (const name of ['youpi_pg', 'firestore', 'google_certs']) {
    out[name] = { ...getCircuit(name) };
  }
  for (const [k, v] of state.circuits.entries()) {
    out[k] = { ...v };
  }
  return out;
}

export class CircuitOpenError extends Error {
  service: string;
  constructor(service: string) {
    super(`Upstream service "${service}" is temporarily paused for automatic recovery. Please retry shortly.`);
    this.service = service;
  }
}

export async function fetchWithResilience(
  serviceName: string,
  url: string,
  init: RequestInit = {},
  options: {
    timeoutMs?: number;
    maxRetries?: number;
    idempotent?: boolean;
  } = {},
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 8000;
  const maxRetries = options.idempotent ? (options.maxRetries ?? 2) : 0;
  const circuit = getCircuit(serviceName);

  if (circuit.state === 'OPEN') {
    throw new CircuitOpenError(serviceName);
  }

  let lastError: unknown = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        ...init,
        signal: controller.signal,
        cache: 'no-store',
      });
      clearTimeout(timer);

      if (res.status >= 500 && options.idempotent && attempt < maxRetries) {
        const backoff = 150 * Math.pow(2, attempt) + Math.floor(Math.random() * 100);
        await new Promise((r) => setTimeout(r, backoff));
        continue;
      }

      if (res.status >= 500) {
        circuit.failures += 1;
        circuit.lastFailureAtMs = Date.now();
        if (circuit.failures >= CIRCUIT_FAILURE_THRESHOLD) {
          circuit.state = 'OPEN';
          circuit.nextAttemptAtMs = Date.now() + CIRCUIT_OPEN_COOLDOWN_MS;
          recordSecurityAlert(
            'CIRCUIT_OPEN',
            'system',
            `Circuit breaker opened for ${serviceName} after ${circuit.failures} consecutive 5xx responses.`,
          );
        }
      } else {
        circuit.failures = 0;
        circuit.successCount += 1;
        circuit.state = 'CLOSED';
      }
      return res;
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      if (attempt < maxRetries) {
        const backoff = 150 * Math.pow(2, attempt) + Math.floor(Math.random() * 100);
        await new Promise((r) => setTimeout(r, backoff));
        continue;
      }
      circuit.failures += 1;
      circuit.lastFailureAtMs = Date.now();
      if (circuit.failures >= CIRCUIT_FAILURE_THRESHOLD) {
        circuit.state = 'OPEN';
        circuit.nextAttemptAtMs = Date.now() + CIRCUIT_OPEN_COOLDOWN_MS;
        recordSecurityAlert(
          'CIRCUIT_OPEN',
          'system',
          `Circuit breaker opened for ${serviceName} due to network timeout or upstream failure.`,
        );
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`Failed request to ${serviceName}.`);
}

// --- Observability, Metrics, Error Logs & Security Alerts ---
export function beginTrackedRequest(): () => void {
  const state = getState();
  state.totalRequests += 1;
  state.concurrentRequests += 1;
  let ended = false;
  return () => {
    if (!ended) {
      ended = true;
      state.concurrentRequests = Math.max(0, state.concurrentRequests - 1);
    }
  };
}

export function recordRouteMetric(route: string, durationMs: number, status: number): void {
  const state = getState();
  if (status >= 500) {
    state.totalErrors += 1;
  }
  state.routeSamples.push({
    route,
    durationMs: Math.round(durationMs * 10) / 10,
    status,
    timestampMs: Date.now(),
  });
  if (state.routeSamples.length > 500) {
    state.routeSamples.splice(0, state.routeSamples.length - 500);
  }
}

export function recordSystemError(
  route: string,
  severity: 'WARN' | 'ERROR' | 'CRITICAL',
  message: string,
  details?: string,
): void {
  const state = getState();
  state.totalErrors += severity === 'WARN' ? 0 : 1;
  state.errorLogs.unshift({
    id: `err-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestampIso: new Date().toISOString(),
    route: route.slice(0, 120),
    severity,
    message: message.slice(0, 300),
    ...(details ? { details: details.slice(0, 400) } : {}),
  });
  if (state.errorLogs.length > 100) {
    state.errorLogs.length = 100;
  }
}

export function recordSecurityAlert(
  category: SecurityAlertItem['category'],
  ip: string,
  summary: string,
): void {
  const state = getState();
  state.securityAlerts.unshift({
    id: `sec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestampIso: new Date().toISOString(),
    category,
    ip: ip.slice(0, 64),
    summary: summary.slice(0, 300),
  });
  if (state.securityAlerts.length > 100) {
    state.securityAlerts.length = 100;
  }
}

export function touchActiveUser(uid: string): void {
  if (!uid) return;
  const state = getState();
  const now = Date.now();
  state.activeUsers.set(uid, now);
  if (state.activeUsers.size > 10000) {
    const cutoff = now - 5 * 60 * 1000;
    for (const [k, ts] of state.activeUsers.entries()) {
      if (ts < cutoff) state.activeUsers.delete(k);
    }
  }
}

export function recordAuthTelemetry(
  outcome: 'start' | 'end' | 'success' | 'failure',
): void {
  const state = getState();
  if (outcome === 'start') {
    state.concurrentLogins += 1;
  } else if (outcome === 'end') {
    state.concurrentLogins = Math.max(0, state.concurrentLogins - 1);
  } else if (outcome === 'success') {
    state.loginSuccessCount += 1;
  } else if (outcome === 'failure') {
    state.loginFailureCount += 1;
  }
}

export function recordPaymentTelemetry(
  outcome: 'attempt' | 'success' | 'failure' | 'refund_success' | 'refund_failure',
): void {
  const state = getState();
  if (outcome === 'attempt') state.paymentAttempts += 1;
  if (outcome === 'success') state.paymentSuccessCount += 1;
  if (outcome === 'failure') state.paymentFailureCount += 1;
  if (outcome === 'refund_success') state.refundSuccessCount += 1;
  if (outcome === 'refund_failure') state.refundFailureCount += 1;
}

export function recordWebhookEvent(record: WebhookQueueRecord): {
  duplicate: boolean;
  record: WebhookQueueRecord;
} {
  const state = getState();
  const existing = state.webhookEvents.get(record.eventId);
  if (existing && existing.status === 'PROCESSED') {
    return { duplicate: true, record: existing };
  }
  state.webhookEvents.set(record.eventId, record);
  if (state.webhookEvents.size > 500) {
    const oldest = state.webhookEvents.keys().next().value;
    if (oldest) state.webhookEvents.delete(oldest);
  }
  return { duplicate: false, record };
}

export function getTelemetrySnapshot() {
  const state = getState();
  const now = Date.now();

  // Prune active users older than 5 minutes
  const cutoff = now - 5 * 60 * 1000;
  for (const [uid, ts] of state.activeUsers.entries()) {
    if (ts < cutoff) state.activeUsers.delete(uid);
  }

  // Compute latency percentiles
  const durations = state.routeSamples.map((s) => s.durationMs).sort((a, b) => a - b);
  const avgLatencyMs =
    durations.length > 0
      ? Math.round((durations.reduce((a, b) => a + b, 0) / durations.length) * 10) / 10
      : 0;
  const p95LatencyMs =
    durations.length > 0 ? durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.95))] : 0;
  const p99LatencyMs =
    durations.length > 0 ? durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.99))] : 0;

  // CPU % since last sample
  const elapsedMs = Math.max(100, now - state.prevCpuSampleMs);
  const diff = process.cpuUsage(state.prevCpuUsage);
  const cpuTotalMs = (diff.user + diff.system) / 1000;
  const cores = Math.max(1, os.cpus().length);
  const cpuPercent = Math.min(100, Math.round((cpuTotalMs / (elapsedMs * cores)) * 1000) / 10);
  state.prevCpuUsage = process.cpuUsage();
  state.prevCpuSampleMs = now;
  state.lastCpuPercent = cpuPercent;

  const mem = process.memoryUsage();
  const totalSysMemMb = Math.round(os.totalmem() / (1024 * 1024));
  const freeSysMemMb = Math.round(os.freemem() / (1024 * 1024));
  const rssMb = Math.round(mem.rss / (1024 * 1024));
  const heapUsedMb = Math.round(mem.heapUsed / (1024 * 1024));
  const heapTotalMb = Math.round(mem.heapTotal / (1024 * 1024));

  return {
    uptimeSeconds: Math.floor((now - state.startedAtMs) / 1000),
    activeUsers5m: state.activeUsers.size,
    concurrentRequests: state.concurrentRequests,
    concurrentLogins: state.concurrentLogins,
    totalRequests: state.totalRequests,
    totalErrors: state.totalErrors,
    errorRatePercent:
      state.totalRequests > 0
        ? Math.round((state.totalErrors / state.totalRequests) * 10000) / 100
        : 0,
    latency: {
      sampleCount: durations.length,
      avgMs: avgLatencyMs,
      p95Ms: p95LatencyMs,
      p99Ms: p99LatencyMs,
    },
    auth: {
      successfulLogins: state.loginSuccessCount,
      failedLogins: state.loginFailureCount,
    },
    payments: {
      attempts: state.paymentAttempts,
      successful: state.paymentSuccessCount,
      failed: state.paymentFailureCount,
      refundSuccess: state.refundSuccessCount,
      refundFailure: state.refundFailureCount,
    },
    system: {
      cpuPercent,
      cpuCores: cores,
      loadAvg1m: Math.round((os.loadavg()[0] || 0) * 100) / 100,
      rssMb,
      heapUsedMb,
      heapTotalMb,
      systemMemoryUsedPercent:
        totalSysMemMb > 0
          ? Math.round(((totalSysMemMb - freeSysMemMb) / totalSysMemMb) * 1000) / 10
          : 0,
      totalSysMemMb,
      redisMode: isRedisConfigured() ? 'UPSTASH_REDIS' : 'IN_MEMORY_FALLBACK',
    },
    circuits: getCircuitSnapshot(),
    recentRouteSamples: state.routeSamples.slice(-20).reverse(),
    errorLogs: state.errorLogs.slice(0, 30),
    securityAlerts: state.securityAlerts.slice(0, 30),
    webhookEvents: Array.from(state.webhookEvents.values()).slice(-25).reverse(),
  };
}
