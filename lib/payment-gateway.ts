import crypto from 'node:crypto';
import {
  fetchWithResilience,
  isRedisConfigured,
  redisCommand,
} from './enterprise-resilience';
import {
  isValidUpiVpa,
  maskUpiVpa,
  normalizeUtrNumber,
  PAYMENT_ORDER_EXPIRY_MS,
  sanitizeOrderId,
} from './payment-shared';

export interface ServerPaymentConfirmation {
  orderId: string;
  status: 'PAYMENT_SUCCESSFUL' | 'PAYMENT_FAILED';
  amount: number;
  currency: string;
  gatewayOrderId?: string;
  gatewayPaymentId?: string;
  utrNumber?: string;
  failureReason?: string;
  verifiedAtIso: string;
  source: 'WEBHOOK' | 'EXTERNAL_GATEWAY' | 'ADMIN';
}

interface PaymentStoreState {
  confirmations: Map<string, ServerPaymentConfirmation>;
  idempotency: Map<string, { orderId: string; expiresAtMs: number }>;
  utrLocks: Map<string, { orderId: string; userId: string; createdAtMs: number }>;
  webhookEvents: Map<string, number>;
}

declare global {
  var _bgPaymentStore: PaymentStoreState | undefined;
}

function getMemStore(): PaymentStoreState {
  if (!global._bgPaymentStore) {
    global._bgPaymentStore = {
      confirmations: new Map(),
      idempotency: new Map(),
      utrLocks: new Map(),
      webhookEvents: new Map(),
    };
  }
  return global._bgPaymentStore;
}

export function getPaymentGatewayConfig() {
  const apiToken = (
    process.env.PAYMENT_API_TOKEN ||
    process.env.YOUPI_PG_API_TOKEN ||
    ''
  ).trim();
  const webhookSecret = (
    process.env.PAYMENT_WEBHOOK_SECRET ||
    process.env.YOUPI_PG_WEBHOOK_SECRET ||
    ''
  ).trim();
  const rawGatewayUrl = (
    process.env.PAYMENT_GATEWAY_URL ||
    process.env.YOUPI_PG_BASE_URL ||
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  const externalGatewayUrl = rawGatewayUrl.startsWith('https://') ? rawGatewayUrl : '';
  const rawEnvVpa = (process.env.MERCHANT_UPI_VPA || '').trim();
  const envMerchantUpiVpa = isValidUpiVpa(rawEnvVpa) ? rawEnvVpa : '';
  const envMerchantPayeeName = (process.env.MERCHANT_PAYEE_NAME || 'BLACK GOLD').trim().slice(0, 50);

  return {
    apiToken,
    webhookSecret,
    externalGatewayUrl,
    envMerchantUpiVpa,
    envMerchantPayeeName,
    apiTokenConfigured: apiToken.length >= 16,
    webhookSecretConfigured: webhookSecret.length >= 16,
    externalGatewayConfigured: Boolean(externalGatewayUrl && apiToken.length >= 16),
  };
}

export function getSecretFingerprint(secret: string): string {
  if (!secret) return '';
  return crypto.createHash('sha256').update(secret).digest('hex').slice(0, 8);
}

export function getSafePaymentGatewayStatus(overrides?: {
  cmsMerchantUpiVpa?: string;
  cmsMerchantPayeeName?: string;
}) {
  const cfg = getPaymentGatewayConfig();
  const effectiveVpa =
    (isValidUpiVpa(overrides?.cmsMerchantUpiVpa) ? overrides?.cmsMerchantUpiVpa?.trim() : '') ||
    cfg.envMerchantUpiVpa;
  const effectivePayeeName =
    overrides?.cmsMerchantPayeeName?.trim() || cfg.envMerchantPayeeName || 'BLACK GOLD';

  const missingKeys: string[] = [];
  if (!cfg.apiTokenConfigured) missingKeys.push('PAYMENT_API_TOKEN');
  if (!cfg.webhookSecretConfigured) missingKeys.push('PAYMENT_WEBHOOK_SECRET');

  const mode = cfg.externalGatewayConfigured
    ? 'EXTERNAL_GATEWAY_HMAC'
    : effectiveVpa
      ? 'DIRECT_UPI_HMAC_WEBHOOK'
      : 'TOKEN_WEBHOOK_READY';

  return {
    configured: cfg.apiTokenConfigured && cfg.webhookSecretConfigured,
    apiTokenConfigured: cfg.apiTokenConfigured,
    webhookSecretConfigured: cfg.webhookSecretConfigured,
    externalGatewayConfigured: cfg.externalGatewayConfigured,
    upiConfigured: Boolean(effectiveVpa),
    maskedVpa: effectiveVpa ? maskUpiVpa(effectiveVpa) : '',
    payeeName: effectivePayeeName,
    mode,
    missingKeys,
    apiTokenFingerprint: cfg.apiTokenConfigured ? getSecretFingerprint(cfg.apiToken) : '',
    webhookSecretFingerprint: cfg.webhookSecretConfigured
      ? getSecretFingerprint(cfg.webhookSecret)
      : '',
  };
}

export function signOrderIntegrityToken(params: {
  orderId: string;
  userId: string;
  drawId: string;
  quantity: number;
  amount: number;
  currency: string;
}): string {
  const cfg = getPaymentGatewayConfig();
  const key = cfg.apiToken || cfg.webhookSecret;
  if (!key) return '';
  const payload = [
    params.orderId,
    params.userId,
    params.drawId,
    String(params.quantity),
    params.amount.toFixed(2),
    params.currency.toUpperCase(),
  ].join('|');
  return crypto.createHmac('sha256', key).update(payload).digest('hex');
}

export function signGatewayVerifiedProof(params: {
  orderId: string;
  userId: string;
  drawId: string;
  quantity: number;
  amount: number;
  currency: string;
}): string {
  const cfg = getPaymentGatewayConfig();
  const key = cfg.webhookSecret || cfg.apiToken;
  if (!key) return '';
  const payload = [
    'CONFIRMED',
    params.orderId,
    params.userId,
    params.drawId,
    String(params.quantity),
    params.amount.toFixed(2),
    params.currency.toUpperCase(),
  ].join('|');
  return crypto.createHmac('sha256', key).update(payload).digest('hex');
}

export function verifyGatewayVerifiedProof(
  sig: string,
  params: {
    orderId: string;
    userId: string;
    drawId: string;
    quantity: number;
    amount: number;
    currency: string;
  },
): boolean {
  if (!sig) return false;
  const expected = signGatewayVerifiedProof(params);
  if (!expected || expected.length !== sig.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(sig, 'utf8'), Buffer.from(expected, 'utf8'));
  } catch {
    return false;
  }
}

export function verifyWebhookHmacSignature(
  rawBody: string,
  providedSignature: string,
): boolean {
  const cfg = getPaymentGatewayConfig();
  if (!cfg.webhookSecret || !providedSignature) return false;

  const cleanedProvided = providedSignature
    .trim()
    .replace(/^sha256=/i, '');

  const expectedHex = crypto
    .createHmac('sha256', cfg.webhookSecret)
    .update(rawBody)
    .digest('hex');
  const expectedB64 = crypto
    .createHmac('sha256', cfg.webhookSecret)
    .update(rawBody)
    .digest('base64');

  for (const candidate of [expectedHex, expectedB64]) {
    if (candidate.length === cleanedProvided.length) {
      try {
        if (
          crypto.timingSafeEqual(
            Buffer.from(cleanedProvided, 'utf8'),
            Buffer.from(candidate, 'utf8'),
          )
        ) {
          return true;
        }
      } catch {
        // continue
      }
    }
  }
  return false;
}

export async function saveOrderIdempotencyKey(
  uid: string,
  idempotencyKey: string,
  orderId: string,
  ttlMs = PAYMENT_ORDER_EXPIRY_MS,
): Promise<void> {
  const cleanKey = sanitizeOrderId(idempotencyKey);
  if (!cleanKey) return;
  const store = getMemStore();
  const mapKey = `${uid}:${cleanKey}`;
  store.idempotency.set(mapKey, { orderId, expiresAtMs: Date.now() + ttlMs });
  if (store.idempotency.size > 5000) {
    const now = Date.now();
    for (const [k, v] of store.idempotency.entries()) {
      if (v.expiresAtMs <= now) store.idempotency.delete(k);
    }
  }
  if (isRedisConfigured()) {
    await redisCommand(['SET', `pay:idem:${mapKey}`, orderId, 'PX', ttlMs]);
  }
}

export async function getOrderByIdempotencyKey(
  uid: string,
  idempotencyKey: string,
): Promise<string | null> {
  const cleanKey = sanitizeOrderId(idempotencyKey);
  if (!cleanKey) return null;
  const mapKey = `${uid}:${cleanKey}`;
  const store = getMemStore();
  const local = store.idempotency.get(mapKey);
  if (local && local.expiresAtMs > Date.now()) {
    return local.orderId;
  }
  if (isRedisConfigured()) {
    const r = await redisCommand<string>(['GET', `pay:idem:${mapKey}`]);
    if (typeof r === 'string' && r) return r;
  }
  return null;
}

export async function isWebhookReplay(eventId: string): Promise<boolean> {
  const clean = sanitizeOrderId(eventId);
  if (!clean) return false;
  const store = getMemStore();
  const now = Date.now();
  if (store.webhookEvents.size > 5000) {
    for (const [k, exp] of store.webhookEvents.entries()) {
      if (exp <= now) store.webhookEvents.delete(k);
    }
  }
  const existing = store.webhookEvents.get(clean);
  if (existing && existing > now) {
    return true;
  }
  if (isRedisConfigured()) {
    const setRes = await redisCommand<string>([
      'SET',
      `pay:whevt:${clean}`,
      '1',
      'NX',
      'PX',
      24 * 60 * 60 * 1000,
    ]);
    if (setRes === null) {
      return true;
    }
  }
  store.webhookEvents.set(clean, now + 24 * 60 * 60 * 1000);
  return false;
}

export async function reserveUtrForOrder(
  rawUtr: string,
  orderId: string,
  userId: string,
): Promise<{ ok: boolean; conflictOrderId?: string }> {
  const utr = normalizeUtrNumber(rawUtr);
  if (!utr) return { ok: false };
  const store = getMemStore();
  const existing = store.utrLocks.get(utr);
  if (existing && existing.orderId !== orderId) {
    return { ok: false, conflictOrderId: existing.orderId };
  }
  if (isRedisConfigured()) {
    const existingRedis = await redisCommand<string>(['GET', `pay:utr:${utr}`]);
    if (existingRedis && existingRedis !== orderId) {
      return { ok: false, conflictOrderId: existingRedis };
    }
    await redisCommand([
      'SET',
      `pay:utr:${utr}`,
      orderId,
      'PX',
      7 * 24 * 60 * 60 * 1000,
    ]);
  }
  store.utrLocks.set(utr, { orderId, userId, createdAtMs: Date.now() });
  return { ok: true };
}

export async function recordServerPaymentConfirmation(
  conf: ServerPaymentConfirmation,
): Promise<void> {
  const store = getMemStore();
  store.confirmations.set(conf.orderId, conf);
  if (store.confirmations.size > 5000) {
    const firstKey = store.confirmations.keys().next().value;
    if (firstKey) store.confirmations.delete(firstKey);
  }
  if (isRedisConfigured()) {
    await redisCommand([
      'SET',
      `pay:conf:${conf.orderId}`,
      JSON.stringify(conf),
      'PX',
      7 * 24 * 60 * 60 * 1000,
    ]);
  }
}

export async function getServerPaymentConfirmation(
  orderId: string,
): Promise<ServerPaymentConfirmation | null> {
  const store = getMemStore();
  const mem = store.confirmations.get(orderId);
  if (mem) return mem;
  if (isRedisConfigured()) {
    const raw = await redisCommand<string>(['GET', `pay:conf:${orderId}`]);
    if (typeof raw === 'string' && raw) {
      try {
        const parsed = JSON.parse(raw) as ServerPaymentConfirmation;
        store.confirmations.set(orderId, parsed);
        return parsed;
      } catch {
        // ignore invalid json
      }
    }
  }
  return null;
}

export async function callExternalPaymentGateway<T = Record<string, unknown>>(
  path: string,
  options: {
    method?: 'GET' | 'POST';
    body?: Record<string, unknown>;
    idempotent?: boolean;
  } = {},
): Promise<{ ok: boolean; status: number; data?: T; error?: string }> {
  const cfg = getPaymentGatewayConfig();
  if (!cfg.externalGatewayUrl || !cfg.apiToken) {
    return {
      ok: false,
      status: 503,
      error: 'External payment gateway URL or API token not configured.',
    };
  }
  const url = `${cfg.externalGatewayUrl}${path.startsWith('/') ? path : `/${path}`}`;
  try {
    const res = await fetchWithResilience(
      'payment_gateway',
      url,
      {
        method: options.method || 'POST',
        headers: {
          Authorization: `Bearer ${cfg.apiToken}`,
          'X-Api-Token': cfg.apiToken,
          'Content-Type': 'application/json',
        },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      },
      { timeoutMs: 7000, maxRetries: options.idempotent ? 2 : 0, idempotent: options.idempotent },
    );
    const json = (await res.json().catch(() => null)) as T | null;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error:
          (json as { error?: string; message?: string } | null)?.error ||
          (json as { message?: string } | null)?.message ||
          `Gateway returned HTTP ${res.status}`,
      };
    }
    return { ok: true, status: res.status, data: json || undefined };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: err instanceof Error ? err.message : 'External gateway unreachable.',
    };
  }
}
