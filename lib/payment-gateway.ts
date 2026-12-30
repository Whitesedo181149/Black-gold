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

const PAYQ_DEFAULT_BASE_URL = 'https://payq.cc/api';

export interface ServerPaymentConfirmation {
  orderId: string;
  status: 'PAYMENT_SUCCESSFUL' | 'PAYMENT_FAILED' | 'PAYMENT_CANCELLED';
  amount: number;
  currency: string;
  gatewayOrderId?: string;
  gatewayPaymentId?: string;
  utrNumber?: string;
  failureReason?: string;
  verifiedAtIso: string;
  source: 'WEBHOOK' | 'EXTERNAL_GATEWAY' | 'ADMIN';
}

export interface OrderCheckoutMeta {
  checkoutUrl: string;
  customerMobile: string;
  expiresAtMs: number;
}

interface PaymentStoreState {
  confirmations: Map<string, ServerPaymentConfirmation>;
  checkoutMeta: Map<string, OrderCheckoutMeta>;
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
      checkoutMeta: new Map(),
      idempotency: new Map(),
      utrLocks: new Map(),
      webhookEvents: new Map(),
    };
  }
  if (!global._bgPaymentStore.checkoutMeta) {
    global._bgPaymentStore.checkoutMeta = new Map();
  }
  return global._bgPaymentStore;
}

function resolvePayQBaseUrl(): string {
  const candidates = [
    process.env.PAYQ_API_BASE_URL || '',
    process.env.PAYMENT_GATEWAY_URL || '',
  ];
  for (const candidate of candidates) {
    const cleaned = candidate.trim().replace(/\/+$/, '');
    if (cleaned.startsWith('https://') && cleaned.toLowerCase().includes('payq.cc')) {
      return cleaned.endsWith('/api') ? cleaned : `${cleaned}/api`;
    }
  }
  return PAYQ_DEFAULT_BASE_URL;
}

export function getPaymentGatewayConfig() {
  const apiToken = (
    process.env.PAYMENT_API_TOKEN ||
    process.env.PAYQ_API_TOKEN ||
    ''
  ).trim();
  const webhookSecret = (
    process.env.PAYMENT_WEBHOOK_SECRET ||
    process.env.PAYQ_WEBHOOK_SECRET ||
    ''
  ).trim();
  const payqBaseUrl = resolvePayQBaseUrl();
  const rawEnvVpa = (process.env.MERCHANT_UPI_VPA || '').trim();
  const envMerchantUpiVpa = isValidUpiVpa(rawEnvVpa) ? rawEnvVpa : '';
  const envMerchantPayeeName = (process.env.MERCHANT_PAYEE_NAME || 'BLACK GOLD').trim().slice(0, 50);

  return {
    apiToken,
    webhookSecret,
    payqBaseUrl,
    externalGatewayUrl: payqBaseUrl,
    envMerchantUpiVpa,
    envMerchantPayeeName,
    apiTokenConfigured: apiToken.length >= 8,
    webhookSecretConfigured: webhookSecret.length >= 8,
    externalGatewayConfigured: apiToken.length >= 8,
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

  const mode = cfg.apiTokenConfigured
    ? cfg.webhookSecretConfigured
      ? 'PAYQ_API_WEBHOOK'
      : 'PAYQ_API_POLLING'
    : 'TOKEN_REQUIRED';

  return {
    configured: cfg.apiTokenConfigured,
    apiTokenConfigured: cfg.apiTokenConfigured,
    webhookSecretConfigured: cfg.webhookSecretConfigured,
    externalGatewayConfigured: cfg.externalGatewayConfigured,
    upiConfigured: Boolean(effectiveVpa),
    maskedVpa: effectiveVpa ? maskUpiVpa(effectiveVpa) : '',
    payeeName: effectivePayeeName,
    provider: 'PayQ UPI API',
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

export function signTicketAuthenticityToken(params: {
  ticketId: string;
  ticketNumber: string;
  drawId: string;
  orderId: string;
  userId: string;
}): string {
  const cfg = getPaymentGatewayConfig();
  const key = cfg.webhookSecret || cfg.apiToken || 'blackgold-ticket-integrity';
  const payload = [
    'BG-TKT',
    params.ticketId,
    params.ticketNumber,
    params.drawId,
    params.orderId,
    params.userId,
  ].join('|');
  return crypto.createHmac('sha256', key).update(payload).digest('hex').slice(0, 24);
}

export function verifyTicketAuthenticityToken(
  token: string,
  params: {
    ticketId: string;
    ticketNumber: string;
    drawId: string;
    orderId: string;
    userId: string;
  },
): boolean {
  if (!token) return false;
  const expected = signTicketAuthenticityToken(params);
  if (expected.length !== token.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(token, 'utf8'), Buffer.from(expected, 'utf8'));
  } catch {
    return false;
  }
}

function timingSafeHexOrB64Match(secret: string, message: string, providedRaw: string): boolean {
  const cleanedProvided = providedRaw.trim().replace(/^sha256=/i, '');
  if (!secret || !cleanedProvided) return false;

  const expectedHex = crypto.createHmac('sha256', secret).update(message).digest('hex');
  const expectedB64 = crypto.createHmac('sha256', secret).update(message).digest('base64');

  for (const candidate of [expectedHex, expectedB64, expectedHex.toUpperCase()]) {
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

export function verifyWebhookHmacSignature(
  rawBody: string,
  providedSignature: string,
  options?: { signatureV2?: string; timestampHeader?: string },
): boolean {
  const cfg = getPaymentGatewayConfig();
  if (!cfg.webhookSecret) return false;

  if (providedSignature && timingSafeHexOrB64Match(cfg.webhookSecret, rawBody, providedSignature)) {
    return true;
  }

  const sigV2 = (options?.signatureV2 || '').trim();
  const ts = (options?.timestampHeader || '').trim();
  if (sigV2 && ts && timingSafeHexOrB64Match(cfg.webhookSecret, `${ts}.${rawBody}`, sigV2)) {
    return true;
  }
  if (sigV2 && timingSafeHexOrB64Match(cfg.webhookSecret, rawBody, sigV2)) {
    return true;
  }

  return false;
}

/**
 * Verifies PayQ application/x-www-form-urlencoded webhooks per PayQ documentation:
 *   $data = $_POST;
 *   $receivedHash = $data['hash'] ?? '';
 *   unset($data['hash']);
 *   $expectedHash = hash_hmac('sha256', http_build_query($data), $webhookSecret);
 */
export function verifyPayQFormWebhookHmac(rawBody: string): {
  verified: boolean;
  fields: Record<string, string>;
  nestedResult: Record<string, string>;
} {
  const cfg = getPaymentGatewayConfig();
  const fields: Record<string, string> = {};
  const nestedResult: Record<string, string> = {};
  const rawSegmentsWithoutHash: string[] = [];
  const rebuiltParamsWithoutHash = new URLSearchParams();

  let receivedHash = '';
  const segments = rawBody.split('&').filter(Boolean);

  for (const segment of segments) {
    const eqIdx = segment.indexOf('=');
    const rawKey = eqIdx >= 0 ? segment.slice(0, eqIdx) : segment;
    const rawVal = eqIdx >= 0 ? segment.slice(eqIdx + 1) : '';
    let key = rawKey;
    let val = rawVal;
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      val = decodeURIComponent(rawVal.replace(/\+/g, ' '));
    } catch {
      // keep raw on malformed percent sequence
    }

    if (key === 'hash') {
      receivedHash = val.trim();
      continue;
    }

    rawSegmentsWithoutHash.push(segment);
    rebuiltParamsWithoutHash.append(key, val);

    const nestedMatch = /^result\[([^\]]+)\]$/.exec(key);
    if (nestedMatch) {
      nestedResult[nestedMatch[1]] = val;
    } else {
      fields[key] = val;
    }
  }

  if (!cfg.webhookSecret || !receivedHash) {
    return { verified: false, fields, nestedResult };
  }

  const candidateMessages = [
    rawSegmentsWithoutHash.join('&'),
    rebuiltParamsWithoutHash.toString(),
    rawSegmentsWithoutHash.join('&').replace(/%20/g, '+'),
  ];

  let verified = false;
  for (const msg of candidateMessages) {
    if (msg && timingSafeHexOrB64Match(cfg.webhookSecret, msg, receivedHash)) {
      verified = true;
      break;
    }
  }

  return { verified, fields, nestedResult };
}

export async function saveOrderCheckoutMeta(
  orderId: string,
  meta: OrderCheckoutMeta,
): Promise<void> {
  const cleanId = sanitizeOrderId(orderId);
  if (!cleanId) return;
  const store = getMemStore();
  store.checkoutMeta.set(cleanId, meta);
  if (store.checkoutMeta.size > 5000) {
    const firstKey = store.checkoutMeta.keys().next().value;
    if (firstKey) store.checkoutMeta.delete(firstKey);
  }
  if (isRedisConfigured()) {
    await redisCommand([
      'SET',
      `pay:chk:${cleanId}`,
      JSON.stringify(meta),
      'PX',
      PAYMENT_ORDER_EXPIRY_MS,
    ]);
  }
}

export async function getOrderCheckoutMeta(orderId: string): Promise<OrderCheckoutMeta | null> {
  const cleanId = sanitizeOrderId(orderId);
  if (!cleanId) return null;
  const store = getMemStore();
  const mem = store.checkoutMeta.get(cleanId);
  if (mem) return mem;
  if (isRedisConfigured()) {
    const raw = await redisCommand<string>(['GET', `pay:chk:${cleanId}`]);
    if (typeof raw === 'string' && raw) {
      try {
        const parsed = JSON.parse(raw) as OrderCheckoutMeta;
        store.checkoutMeta.set(cleanId, parsed);
        return parsed;
      } catch {
        // ignore invalid json
      }
    }
  }
  return null;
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
  if (!orderId) return null;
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

export const GATEWAY_SUCCESS_STATUSES = new Set([
  'SUCCESS',
  'COMPLETED',
  'PAID',
  'CAPTURED',
  'PAYMENT_SUCCESSFUL',
  'SETTLED',
  'RECONCILED',
  'OBSERVED_SUCCESS',
  'VERIFIED',
  'APPROVED',
]);

export const GATEWAY_CANCELLED_STATUSES = new Set([
  'CANCELLED',
  'CANCELED',
  'USER_CANCELLED',
  'ABORTED',
  'CANCEL',
  'PAYMENT_CANCELLED',
]);

export const GATEWAY_FAILURE_STATUSES = new Set([
  'FAILED',
  'EXPIRED',
  'PAYMENT_FAILED',
  'DECLINED',
  'REJECTED',
]);

export const GATEWAY_PENDING_STATUSES = new Set([
  'PENDING',
  'INITIATED',
  'CREATED',
  'PROCESSING',
  'OPEN',
  'IN_PROGRESS',
  'AWAITING_PAYMENT',
]);

export interface NormalizedGatewayPayload {
  orderId: string;
  gatewayOrderId: string;
  gatewayPaymentId: string;
  checkoutUrl: string;
  upiUri: string;
  utrNumber: string;
  rawStatus: string;
  isSuccess: boolean;
  isFailure: boolean;
  isCancelled: boolean;
  amount: number;
  failureReason: string;
}

export function normalizeExternalGatewayPayload(
  raw: Record<string, unknown>,
  fallbackAmount = 0,
): NormalizedGatewayPayload {
  const nestedData =
    raw.data && typeof raw.data === 'object' ? (raw.data as Record<string, unknown>) : null;
  const nestedResult =
    raw.result && typeof raw.result === 'object' ? (raw.result as Record<string, unknown>) : null;
  const nestedPayment =
    raw.payment && typeof raw.payment === 'object' ? (raw.payment as Record<string, unknown>) : null;
  const nestedOrder =
    raw.order && typeof raw.order === 'object' ? (raw.order as Record<string, unknown>) : null;

  const d: Record<string, unknown> = {
    ...raw,
    ...(nestedOrder || {}),
    ...(nestedPayment || {}),
    ...(nestedData || {}),
    ...(nestedResult || {}),
  };

  const pickStr = (...vals: unknown[]): string => {
    for (const v of vals) {
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  };

  const orderId = sanitizeOrderId(
    pickStr(
      d.order_id,
      d.orderId,
      d.merchantOrderId,
      d.merchant_order_id,
      d.referenceId,
    ),
  );
  const gatewayOrderId = pickStr(
    d.gatewayOrderId,
    d.gateway_order_id,
    d.orderId,
    d.order_id,
    d.sessionId,
    d.id,
  ).slice(0, 128);
  const gatewayPaymentId = pickStr(
    d.paymentId,
    d.payment_id,
    d.transactionId,
    d.txId,
    d.id,
  ).slice(0, 128);

  const rawCheckoutUrl = pickStr(
    d.payment_url,
    d.checkoutUrl,
    d.checkout_url,
    d.paymentUrl,
    d.redirectUrl,
    d.url,
  );
  const checkoutUrl = rawCheckoutUrl.startsWith('https://') ? rawCheckoutUrl.slice(0, 500) : '';

  const rawUpi = pickStr(
    d.upiUri,
    d.upi_uri,
    d.upiIntent,
    d.upi_intent,
    d.intentUrl,
    d.upiLink,
  );
  const upiUri = rawUpi.startsWith('upi://pay?') ? rawUpi.slice(0, 600) : '';

  const utrNumber = normalizeUtrNumber(
    pickStr(d.utr, d.utrNumber, d.utr_number, d.bankReference, d.rrn),
  );

  const rawStatus = pickStr(
    d.txnStatus,
    d.status,
    d.internalStatus,
    d.event,
    d.state,
    d.paymentStatus,
  ).toUpperCase();

  let amount = fallbackAmount;
  if (typeof d.amountPaise === 'number' && Number.isFinite(d.amountPaise)) {
    amount = d.amountPaise / 100;
  } else if (d.amount !== undefined && d.amount !== null && d.amount !== '') {
    const n = Number(d.amount);
    if (Number.isFinite(n)) amount = n;
  }

  const failureReason = pickStr(
    d.resultInfo,
    d.reason,
    d.failureReason,
    d.message,
    d.error,
  ).slice(0, 200);

  const isCancelled = GATEWAY_CANCELLED_STATUSES.has(rawStatus);
  const isFailure = !isCancelled && GATEWAY_FAILURE_STATUSES.has(rawStatus);
  const isPending = GATEWAY_PENDING_STATUSES.has(rawStatus);

  return {
    orderId,
    gatewayOrderId,
    gatewayPaymentId,
    checkoutUrl,
    upiUri,
    utrNumber,
    rawStatus,
    isSuccess: !isCancelled && !isFailure && !isPending && GATEWAY_SUCCESS_STATUSES.has(rawStatus),
    isFailure,
    isCancelled,
    amount,
    failureReason,
  };
}

/**
 * PayQ Create PayIN Order API:
 *   POST https://payq.cc/api/create-order
 *   Content-Type: application/x-www-form-urlencoded
 */
export async function createPayQOrder(params: {
  orderId: string;
  amount: number;
  customerMobile: string;
  redirectUrl: string;
  remark1?: string;
  remark2?: string;
}): Promise<{
  ok: boolean;
  status: number;
  gatewayOrderId?: string;
  paymentUrl?: string;
  error?: string;
}> {
  const cfg = getPaymentGatewayConfig();
  if (!cfg.apiTokenConfigured) {
    return {
      ok: false,
      status: 503,
      error: 'PAYMENT_API_TOKEN is not configured on the server.',
    };
  }

  const form = new URLSearchParams({
    customer_mobile: params.customerMobile,
    user_token: cfg.apiToken,
    amount: params.amount.toFixed(2),
    order_id: params.orderId,
    redirect_url: params.redirectUrl,
    remark1: (params.remark1 || 'BLACK GOLD Ticket').slice(0, 120),
    remark2: (params.remark2 || 'Participant').slice(0, 120),
  });

  try {
    const res = await fetchWithResilience(
      'payment_gateway',
      `${cfg.payqBaseUrl}/create-order`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      },
      { timeoutMs: 10000, maxRetries: 1, idempotent: true },
    );

    const json = (await res.json().catch(() => null)) as {
      status?: boolean | string;
      message?: string;
      error?: string;
      result?: {
        orderId?: string;
        order_id?: string;
        payment_url?: string;
        paymentUrl?: string;
      };
    } | null;

    const apiOk = json?.status === true || json?.status === 'true';
    const paymentUrl =
      (typeof json?.result?.payment_url === 'string' && json.result.payment_url.trim()) ||
      (typeof json?.result?.paymentUrl === 'string' && json.result.paymentUrl.trim()) ||
      '';
    const gatewayOrderId =
      (typeof json?.result?.orderId === 'string' && json.result.orderId.trim()) ||
      (typeof json?.result?.order_id === 'string' && json.result.order_id.trim()) ||
      params.orderId;

    if (!res.ok || !apiOk || !paymentUrl.startsWith('https://')) {
      const msg =
        (typeof json?.message === 'string' && json.message) ||
        (typeof json?.error === 'string' && json.error) ||
        `Payment gateway rejected order (HTTP ${res.status}).`;
      return {
        ok: false,
        status: res.status === 429 ? 429 : 502,
        error: msg.slice(0, 220),
      };
    }

    return {
      ok: true,
      status: res.status,
      gatewayOrderId: gatewayOrderId.slice(0, 128),
      paymentUrl: paymentUrl.slice(0, 600),
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: err instanceof Error ? err.message : 'Unable to reach PayQ payment gateway.',
    };
  }
}

/**
 * PayQ Check Order Status API:
 *   POST https://payq.cc/api/check-order-status
 *   Content-Type: application/x-www-form-urlencoded
 */
export async function checkPayQOrderStatus(params: {
  orderId: string;
  fallbackAmount: number;
}): Promise<{
  ok: boolean;
  isSuccess: boolean;
  isFailure: boolean;
  isCancelled: boolean;
  isPending: boolean;
  rateLimited?: boolean;
  rawStatus: string;
  amount: number;
  utrNumber: string;
  gatewayOrderId: string;
  failureReason: string;
} | null> {
  const cfg = getPaymentGatewayConfig();
  if (!cfg.apiTokenConfigured) return null;

  const form = new URLSearchParams({
    user_token: cfg.apiToken,
    order_id: params.orderId,
  });

  try {
    const res = await fetchWithResilience(
      'payment_gateway',
      `${cfg.payqBaseUrl}/check-order-status`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      },
      { timeoutMs: 8000, maxRetries: 1, idempotent: true },
    );

    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!json) return null;

    if (res.status === 429) {
      return {
        ok: false,
        isSuccess: false,
        isFailure: false,
        isCancelled: false,
        isPending: true,
        rateLimited: true,
        rawStatus: 'RATE_LIMITED',
        amount: params.fallbackAmount,
        utrNumber: '',
        gatewayOrderId: params.orderId,
        failureReason: '',
      };
    }

    const topStatus = typeof json.status === 'string' ? json.status.trim().toUpperCase() : '';
    const message = typeof json.message === 'string' ? json.message.trim() : '';
    const rawNestedResult =
      json.result && typeof json.result === 'object'
        ? (json.result as Record<string, unknown>)
        : json.data && typeof json.data === 'object'
          ? (json.data as Record<string, unknown>)
          : {};
    const result: Record<string, unknown> = rawNestedResult;

    const pickFieldStr = (...vals: unknown[]): string => {
      for (const v of vals) {
        if (typeof v === 'string' && v.trim()) return v.trim();
      }
      return '';
    };

    const explicitTxnStatus = pickFieldStr(
      result.txnStatus,
      result.txn_status,
      result.paymentStatus,
      result.payment_status,
      result.status,
      result.state,
      json.txnStatus,
      json.txn_status,
      json.paymentStatus,
      json.payment_status,
    ).toUpperCase();

    const rawUtr =
      result.utr ??
      result.utrNumber ??
      result.utr_number ??
      result.bankReference ??
      result.bank_reference ??
      result.rrn ??
      json.utr ??
      json.utrNumber;
    const utrNumber = normalizeUtrNumber(
      rawUtr !== undefined && rawUtr !== null ? String(rawUtr) : '',
    );
    const gatewayOrderId =
      pickFieldStr(
        result.orderId,
        result.order_id,
        result.gatewayOrderId,
        json.orderId,
        json.order_id,
      ) || params.orderId;
    const rawAmt = result.amount ?? json.amount;
    const parsedAmt =
      rawAmt !== undefined && rawAmt !== null && rawAmt !== ''
        ? Number(rawAmt)
        : params.fallbackAmount;
    const amount = Number.isFinite(parsedAmt) ? parsedAmt : params.fallbackAmount;

    const isCancelled =
      GATEWAY_CANCELLED_STATUSES.has(explicitTxnStatus) ||
      message.toLowerCase().includes('cancelled') ||
      message.toLowerCase().includes('canceled');

    // PayQ returns topStatus === 'FAILURE' on HTTP 404/429 API errors too, so only treat real transaction failures as failed.
    const isTxnFailure =
      !isCancelled &&
      (GATEWAY_FAILURE_STATUSES.has(explicitTxnStatus) ||
        (topStatus === 'FAILED' && !message.toLowerCase().includes('not found')));

    const isExplicitPending = GATEWAY_PENDING_STATUSES.has(explicitTxnStatus);

    // Never treat PayQ wrapper topStatus (e.g. status: "COMPLETED" when result.txnStatus is "PENDING") as a paid transaction.
    const isSuccess =
      !isCancelled &&
      !isTxnFailure &&
      !isExplicitPending &&
      (explicitTxnStatus
        ? GATEWAY_SUCCESS_STATUSES.has(explicitTxnStatus)
        : Boolean(utrNumber) && GATEWAY_SUCCESS_STATUSES.has(topStatus));

    const failureReason =
      (typeof result.resultInfo === 'string' && result.resultInfo) ||
      message ||
      (isCancelled ? 'Payment was cancelled before completion.' : 'Payment did not complete.');

    return {
      ok: res.ok,
      isSuccess,
      isFailure: isTxnFailure,
      isCancelled,
      isPending: !isSuccess && !isTxnFailure && !isCancelled,
      rawStatus: explicitTxnStatus || topStatus || 'PENDING',
      amount,
      utrNumber,
      gatewayOrderId: gatewayOrderId.slice(0, 128),
      failureReason: failureReason.slice(0, 200),
    };
  } catch {
    return null;
  }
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
  if (!cfg.payqBaseUrl || !cfg.apiToken) {
    return {
      ok: false,
      status: 503,
      error: 'PayQ payment gateway API token not configured.',
    };
  }
  const url = `${cfg.payqBaseUrl}${path.startsWith('/') ? path : `/${path}`}`;
  try {
    const form = new URLSearchParams();
    form.set('user_token', cfg.apiToken);
    if (options.body) {
      for (const [k, v] of Object.entries(options.body)) {
        if (v !== undefined && v !== null) form.set(k, String(v));
      }
    }
    const res = await fetchWithResilience(
      'payment_gateway',
      url,
      {
        method: options.method || 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        ...(options.method === 'GET' ? {} : { body: form.toString() }),
      },
      { timeoutMs: 8000, maxRetries: options.idempotent ? 1 : 0, idempotent: options.idempotent },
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
