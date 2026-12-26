import crypto from 'node:crypto';
import { fetchWithResilience } from '@/lib/enterprise-resilience';
import { fetchWebsiteSettingsRest } from '@/lib/firestore-rest';
import { isValidVpa, toRupeesString } from '@/lib/youpi-pg-shared';

export type YoupiPgMode = 'external_portal' | 'direct_upi' | 'unconfigured';
export type YoupiPgVerificationMode = 'API_AND_WEBHOOK' | 'DIRECT_UPI_UTR' | 'UNCONFIGURED';

export interface YoupiPgServerConfig {
  mode: YoupiPgMode;
  verificationMode: YoupiPgVerificationMode;
  configured: boolean;
  apiUrl: string;
  merchantId: string;
  apiKey: string;
  webhookSecret: string;
  webhookSecretConfigured: boolean;
  payeeVpa: string;
  payeeName: string;
  maskedIdentifier: string;
  vpaSource: 'ENV' | 'CMS' | 'NONE';
}

export interface YoupiPgHealthResult {
  ok: boolean;
  mode: YoupiPgMode;
  verificationMode: YoupiPgVerificationMode;
  maskedIdentifier: string;
  status: number;
  message: string;
  checkedAtIso: string;
}

function cleanSecret(val: string | undefined): string {
  if (!val) return '';
  return val.trim().replace(/^["']|["']$/g, '').trim();
}

export function maskIdentifier(val: string): string {
  if (!val) return 'UNCONFIGURED';
  if (val.includes('@')) {
    const [user, bank] = val.split('@');
    const maskedUser =
      user.length <= 3 ? `${user[0] || '*'}**` : `${user.slice(0, 3)}***${user.slice(-1)}`;
    return `${maskedUser}@${bank}`;
  }
  if (val.length <= 10) return `${val.slice(0, 3)}****`;
  return `${val.slice(0, 6)}****${val.slice(-4)}`;
}

export function getYoupiPgConfig(
  cmsPayeeVpa?: string,
  cmsPayeeName?: string,
): YoupiPgServerConfig {
  let apiUrl =
    cleanSecret(process.env.YOUPI_PG_API_URL) ||
    cleanSecret(process.env.PAYMENT_API_URL) ||
    cleanSecret(process.env.BASE_PAYMENT_API_URL);
  while (apiUrl.endsWith('/')) apiUrl = apiUrl.slice(0, -1);

  const merchantId = cleanSecret(process.env.YOUPI_PG_MERCHANT_ID);
  const apiKey =
    cleanSecret(process.env.YOUPI_PG_API_KEY) || cleanSecret(process.env.YOUPI_PG_MERCHANT_KEY);
  const webhookSecret = cleanSecret(process.env.YOUPI_PG_WEBHOOK_SECRET) || apiKey;

  const envVpa = cleanSecret(process.env.YOUPI_PG_VPA) || cleanSecret(process.env.MERCHANT_VPA);
  const cleanCmsVpa = cleanSecret(cmsPayeeVpa);
  const validEnvVpa = isValidVpa(envVpa) ? envVpa : '';
  const validCmsVpa = isValidVpa(cleanCmsVpa) ? cleanCmsVpa : '';

  const payeeVpa = validCmsVpa || validEnvVpa;
  const vpaSource: 'ENV' | 'CMS' | 'NONE' = validCmsVpa ? 'CMS' : validEnvVpa ? 'ENV' : 'NONE';
  const payeeName =
    cleanSecret(cmsPayeeName) || cleanSecret(process.env.YOUPI_PG_PAYEE_NAME) || 'BLACK GOLD';

  const hasExternalPortal = Boolean(apiUrl && /^https?:\/\//i.test(apiUrl));
  const hasDirectUpi = Boolean(payeeVpa);

  const mode: YoupiPgMode = hasExternalPortal
    ? 'external_portal'
    : hasDirectUpi
      ? 'direct_upi'
      : 'unconfigured';

  const verificationMode: YoupiPgVerificationMode =
    mode === 'external_portal'
      ? 'API_AND_WEBHOOK'
      : mode === 'direct_upi'
        ? 'DIRECT_UPI_UTR'
        : 'UNCONFIGURED';

  const configured = mode !== 'unconfigured';
  const maskedIdentifier =
    mode === 'external_portal'
      ? maskIdentifier(merchantId || apiKey || apiUrl)
      : maskIdentifier(payeeVpa);

  return {
    mode,
    verificationMode,
    configured,
    apiUrl,
    merchantId,
    apiKey,
    webhookSecret,
    webhookSecretConfigured: Boolean(webhookSecret),
    payeeVpa,
    payeeName,
    maskedIdentifier,
    vpaSource,
  };
}

export async function getRuntimeYoupiPgConfig(): Promise<YoupiPgServerConfig> {
  const cms = await fetchWebsiteSettingsRest().catch(
    (): { youpiPayeeVpa?: string; youpiPayeeName?: string } => ({}),
  );
  return getYoupiPgConfig(cms.youpiPayeeVpa, cms.youpiPayeeName);
}

/**
 * Timing-safe HMAC-SHA256 verification matching @youpi/merchant-sdk (youpi-pg/YouPI-PG).
 */
function verifyHmacHex(data: string, secret: string, expectedHex: string): boolean {
  const cleanHex = expectedHex.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(cleanHex)) return false;
  const actualHex = crypto.createHmac('sha256', secret).update(data, 'utf8').digest('hex');
  const a = Buffer.from(actualHex, 'hex');
  const b = Buffer.from(cleanHex, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export interface VerifyYoupiWebhookParams {
  rawBody: string;
  signatureHeader: string;
  timestampHeader?: string | null;
  deliveryIdHeader?: string | null;
  secret?: string;
  toleranceMs?: number;
}

export interface ExternalYoupiCreateResult {
  paymentId: string;
  orderId: string;
  amount: string;
  amountPaise: string;
  currency: string;
  status: string;
  checkoutUrl: string;
  upiUri?: string;
}

export interface ExternalYoupiStatusResult {
  paymentId: string;
  orderId: string;
  amount?: string;
  amountPaise?: string;
  currency?: string;
  status: string;
  settlementState?: string;
  method?: string;
  utr?: string;
  completedAt?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Official @youpi/merchant-sdk YoupiPaymentClient ported cleanly to TypeScript
 * from youpi-pg/YouPI-PG (packages/merchant-sdk/src/client.js).
 */
export class YoupiPaymentClient {
  readonly apiUrl: string;
  readonly merchantId: string | null;
  readonly apiKey: string | null;
  readonly webhookSecret: string | null;

  constructor(options: {
    apiUrl?: string;
    merchantId?: string | null;
    apiKey?: string | null;
    webhookSecret?: string | null;
  }) {
    let url = (options.apiUrl || '').trim();
    while (url.endsWith('/')) url = url.slice(0, -1);
    this.apiUrl = url;
    this.merchantId = options.merchantId || null;
    this.apiKey = options.apiKey || null;
    this.webhookSecret = options.webhookSecret || options.apiKey || null;
  }

  async createPayment(params: {
    orderId: string;
    amount: string;
    currency?: string;
    returnUrl?: string;
    customer?: { fullName?: string; phoneNumber?: string; email?: string };
    metadata?: Record<string, string>;
    idempotencyKey?: string;
    autoActivate?: boolean;
  }): Promise<ExternalYoupiCreateResult> {
    if (!this.apiUrl) {
      throw new Error('YOUPI_PG_API_URL is not configured.');
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.merchantId) headers['X-Merchant-Id'] = this.merchantId;
    if (this.apiKey || this.webhookSecret) {
      headers['X-Merchant-Key'] = this.apiKey || this.webhookSecret || '';
    }
    if (params.idempotencyKey) headers['Idempotency-Key'] = params.idempotencyKey;

    const res = await fetchWithResilience(
      'youpi_pg',
      `${this.apiUrl}/api/v1/payments`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          orderId: params.orderId,
          amount: params.amount,
          currency: params.currency || 'INR',
          returnUrl: params.returnUrl,
          customer: params.customer,
          metadata: params.metadata,
          ...(params.autoActivate ? { autoActivate: true } : {}),
        }),
      },
      { timeoutMs: 8000, idempotent: false },
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(errText || `YouPI PG portal returned HTTP ${res.status}.`);
    }
    return (await res.json()) as ExternalYoupiCreateResult;
  }

  async getPayment(paymentId: string): Promise<ExternalYoupiStatusResult | null> {
    if (!this.apiUrl || !paymentId) return null;
    const headers: Record<string, string> = {};
    if (this.apiKey || this.webhookSecret) {
      headers['X-Merchant-Key'] = this.apiKey || this.webhookSecret || '';
    }
    const res = await fetchWithResilience(
      'youpi_pg',
      `${this.apiUrl}/api/v1/payments/${encodeURIComponent(paymentId)}`,
      { headers },
      { timeoutMs: 6000, maxRetries: 1, idempotent: true },
    );
    if (!res.ok) return null;
    return (await res.json()) as ExternalYoupiStatusResult;
  }

  async cancelPayment(paymentId: string): Promise<boolean> {
    if (!this.apiUrl || !paymentId) return false;
    const headers: Record<string, string> = {};
    if (this.apiKey || this.webhookSecret) {
      headers['X-Merchant-Key'] = this.apiKey || this.webhookSecret || '';
    }
    const res = await fetchWithResilience(
      'youpi_pg',
      `${this.apiUrl}/api/v1/checkout/${encodeURIComponent(paymentId)}/cancel`,
      { method: 'POST', headers },
      { timeoutMs: 6000, idempotent: false },
    );
    return res.ok;
  }

  verifyWebhook(params: VerifyYoupiWebhookParams): Record<string, unknown> {
    const secret = params.secret || this.webhookSecret;
    if (!secret) {
      throw new Error(
        'YOUPI_PG_WEBHOOK_SECRET or YOUPI_PG_API_KEY is not configured on the server.',
      );
    }

    const sigHeader = params.signatureHeader.trim();
    if (!sigHeader.startsWith('sha256=')) {
      throw new Error('Invalid X-Gateway-Signature format. Expected sha256=...');
    }
    const actualSignature = sigHeader.slice('sha256='.length).trim();

    const toleranceMs = Number.isFinite(params.toleranceMs)
      ? Number(params.toleranceMs)
      : 2 * 60 * 60 * 1000;

    const tsRaw = params.timestampHeader?.trim() || null;
    if (tsRaw !== null) {
      const tsNum = Number(tsRaw);
      if (!Number.isFinite(tsNum) || Math.abs(Date.now() - tsNum) > toleranceMs) {
        throw new Error('Webhook timestamp missing or outside replay tolerance window.');
      }
    }

    const matchesRawBody = verifyHmacHex(params.rawBody, secret, actualSignature);
    const matchesTimestampedBody =
      tsRaw !== null && verifyHmacHex(`${tsRaw}.${params.rawBody}`, secret, actualSignature);

    if (!matchesRawBody && !matchesTimestampedBody) {
      throw new Error('Webhook HMAC-SHA256 signature mismatch.');
    }

    const parsed = JSON.parse(params.rawBody) as Record<string, unknown>;
    if (parsed && parsed.timestamp !== undefined && parsed.timestamp !== null) {
      const bodyTs = Number(parsed.timestamp);
      if (!Number.isFinite(bodyTs) || Math.abs(Date.now() - bodyTs) > toleranceMs) {
        throw new Error('Signed webhook payload timestamp outside tolerance window.');
      }
      if (tsRaw !== null && tsRaw !== String(parsed.timestamp).trim()) {
        throw new Error('X-Gateway-Timestamp does not match signed payload timestamp.');
      }
    }

    if (
      params.deliveryIdHeader &&
      parsed &&
      parsed.deliveryId &&
      params.deliveryIdHeader.trim() !== String(parsed.deliveryId).trim()
    ) {
      throw new Error('X-Gateway-Delivery does not match signed payload deliveryId.');
    }

    return parsed;
  }
}

export function createYoupiClientFromConfig(cfg: YoupiPgServerConfig): YoupiPaymentClient {
  return new YoupiPaymentClient({
    apiUrl: cfg.apiUrl,
    merchantId: cfg.merchantId,
    apiKey: cfg.apiKey,
    webhookSecret: cfg.webhookSecret,
  });
}

export function verifyYoupiWebhookRequest(
  params: VerifyYoupiWebhookParams,
): Record<string, unknown> {
  const client = createYoupiClientFromConfig(getYoupiPgConfig());
  return client.verifyWebhook(params);
}

export async function createExternalYoupiPayment(
  cfg: YoupiPgServerConfig,
  params: {
    orderId: string;
    amountPaise: bigint;
    currency: string;
    returnUrl: string;
    idempotencyKey: string;
    customer?: { fullName?: string; phoneNumber?: string };
    metadata?: Record<string, string>;
  },
): Promise<ExternalYoupiCreateResult> {
  const client = createYoupiClientFromConfig(cfg);
  return client.createPayment({
    orderId: params.orderId,
    amount: toRupeesString(params.amountPaise),
    currency: params.currency,
    returnUrl: params.returnUrl,
    customer: params.customer,
    metadata: params.metadata,
    idempotencyKey: params.idempotencyKey,
  });
}

export async function fetchExternalYoupiPayment(
  cfg: YoupiPgServerConfig,
  paymentId: string,
): Promise<ExternalYoupiStatusResult | null> {
  const client = createYoupiClientFromConfig(cfg);
  return client.getPayment(paymentId);
}

export async function verifyYoupiGatewayHealth(): Promise<YoupiPgHealthResult> {
  const cfg = await getRuntimeYoupiPgConfig();
  const checkedAtIso = new Date().toISOString();

  if (!cfg.configured) {
    return {
      ok: false,
      mode: 'unconfigured',
      verificationMode: 'UNCONFIGURED',
      maskedIdentifier: 'UNCONFIGURED',
      status: 503,
      message:
        'Configure Merchant UPI VPA in Admin Panel -> K. Site Settings (or set YOUPI_PG_VPA / YOUPI_PG_API_URL in Secrets).',
      checkedAtIso,
    };
  }

  if (cfg.mode === 'direct_upi') {
    return {
      ok: true,
      mode: 'direct_upi',
      verificationMode: 'DIRECT_UPI_UTR',
      maskedIdentifier: cfg.maskedIdentifier,
      status: 200,
      message: `YouPI PG V2 Direct UPI ready (${cfg.maskedIdentifier} · ${cfg.vpaSource}). Supports dynamic NPCI QR, UPI app intents, and 12-digit UTR bank verification.`,
      checkedAtIso,
    };
  }

  try {
    const res = await fetchWithResilience(
      'youpi_pg',
      `${cfg.apiUrl}/health`,
      {
        headers: cfg.apiKey ? { 'X-Merchant-Key': cfg.apiKey } : {},
      },
      { timeoutMs: 6000, maxRetries: 1, idempotent: true },
    );
    if (res.ok) {
      return {
        ok: true,
        mode: 'external_portal',
        verificationMode: 'API_AND_WEBHOOK',
        maskedIdentifier: cfg.maskedIdentifier,
        status: res.status,
        message: `Connected to YouPI PG V2 Portal (${cfg.apiUrl}) with merchant ${cfg.maskedIdentifier}.`,
        checkedAtIso,
      };
    }
    return {
      ok: false,
      mode: 'external_portal',
      verificationMode: 'API_AND_WEBHOOK',
      maskedIdentifier: cfg.maskedIdentifier,
      status: res.status,
      message: `YouPI PG Portal returned HTTP ${res.status} on /health.`,
      checkedAtIso,
    };
  } catch (err) {
    return {
      ok: false,
      mode: 'external_portal',
      verificationMode: 'API_AND_WEBHOOK',
      maskedIdentifier: cfg.maskedIdentifier,
      status: 502,
      message:
        err instanceof Error ? err.message : 'Unable to reach external YouPI PG Portal.',
      checkedAtIso,
    };
  }
}
