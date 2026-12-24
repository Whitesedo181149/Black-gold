import Razorpay from 'razorpay';
import {
  validatePaymentVerification,
  validateWebhookSignature,
} from 'razorpay/dist/utils/razorpay-utils';
import { fetchWithResilience } from '@/lib/enterprise-resilience';

export type RazorpayMode = 'live' | 'test' | 'unconfigured';
export type RazorpayVerificationMode = 'API_KEY_DIRECT' | 'API_KEY_AND_WEBHOOK' | 'UNCONFIGURED';

export interface RazorpayServerConfig {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  configured: boolean;
  webhookSecretConfigured: boolean;
  mode: RazorpayMode;
  verificationMode: RazorpayVerificationMode;
  maskedKeyId: string;
  keyIdEnvName: string | null;
  keySecretEnvName: string | null;
}

export interface RazorpayCredentialCheckResult {
  ok: boolean;
  sdkInitialized: boolean;
  mode: RazorpayMode;
  maskedKeyId: string;
  verificationMode: RazorpayVerificationMode;
  status: number;
  message: string;
  checkedAtIso: string;
}

function cleanSecret(val: string | undefined): string {
  if (!val) return '';
  return val.trim().replace(/^["']|["']$/g, '').trim();
}

export function maskRazorpayKeyId(keyId: string): string {
  if (!keyId) return 'UNCONFIGURED';
  if (keyId.length <= 12) {
    return `${keyId.slice(0, 4)}****${keyId.slice(-2)}`;
  }
  return `${keyId.slice(0, 9)}****${keyId.slice(-4)}`;
}

export function getRazorpayConfig(): RazorpayServerConfig {
  const keyIdCandidates: Array<[string, string | undefined]> = [
    ['RAZORPAY_KEY_ID', process.env.RAZORPAY_KEY_ID],
    ['RAZORPAY_API_KEY', process.env.RAZORPAY_API_KEY],
    ['RAZORPAY_KEY', process.env.RAZORPAY_KEY],
  ];
  const keySecretCandidates: Array<[string, string | undefined]> = [
    ['RAZORPAY_KEY_SECRET', process.env.RAZORPAY_KEY_SECRET],
    ['RAZORPAY_SECRET_KEY', process.env.RAZORPAY_SECRET_KEY],
    ['RAZORPAY_API_SECRET', process.env.RAZORPAY_API_SECRET],
    ['RAZORPAY_KEY_SECRE', process.env.RAZORPAY_KEY_SECRE],
  ];

  const matchedKeyId = keyIdCandidates.find(([, v]) => Boolean(cleanSecret(v)));
  const matchedKeySecret = keySecretCandidates.find(([, v]) => Boolean(cleanSecret(v)));

  const keyId = matchedKeyId ? cleanSecret(matchedKeyId[1]) : '';
  const keySecret = matchedKeySecret ? cleanSecret(matchedKeySecret[1]) : '';
  const webhookSecret = cleanSecret(process.env.RAZORPAY_WEBHOOK_SECRET);

  const configured = Boolean(keyId && keySecret);
  const webhookSecretConfigured = Boolean(webhookSecret);

  const mode: RazorpayMode = !configured
    ? 'unconfigured'
    : keyId.startsWith('rzp_live_')
      ? 'live'
      : 'test';

  const verificationMode: RazorpayVerificationMode = !configured
    ? 'UNCONFIGURED'
    : webhookSecretConfigured
      ? 'API_KEY_AND_WEBHOOK'
      : 'API_KEY_DIRECT';

  return {
    keyId,
    keySecret,
    webhookSecret,
    configured,
    webhookSecretConfigured,
    mode,
    verificationMode,
    maskedKeyId: maskRazorpayKeyId(keyId),
    keyIdEnvName: matchedKeyId ? matchedKeyId[0] : null,
    keySecretEnvName: matchedKeySecret ? matchedKeySecret[0] : null,
  };
}

/**
 * Initializes the official Razorpay Node SDK dynamically from runtime server environment variables.
 * Never caches stale unconfigured instances across secret updates.
 */
export function createRazorpaySdk(cfg: RazorpayServerConfig = getRazorpayConfig()): Razorpay | null {
  if (!cfg.configured) return null;
  return new Razorpay({
    key_id: cfg.keyId,
    key_secret: cfg.keySecret,
  });
}

export function verifyRazorpayCheckoutSignature(params: {
  orderId: string;
  paymentId: string;
  signature: string;
  keySecret: string;
}): boolean {
  try {
    return validatePaymentVerification(
      {
        order_id: params.orderId,
        payment_id: params.paymentId,
      },
      params.signature,
      params.keySecret,
    );
  } catch {
    return false;
  }
}

export function verifyRazorpayWebhookBodySignature(
  rawBody: string,
  signature: string,
  webhookSecret: string,
): boolean {
  try {
    return validateWebhookSignature(rawBody, signature, webhookSecret);
  } catch {
    return false;
  }
}

export function getRazorpayBasicAuthHeader(cfg: RazorpayServerConfig = getRazorpayConfig()): string {
  if (!cfg.configured) return '';
  return `Basic ${Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString('base64')}`;
}

export function extractRazorpaySdkError(err: unknown): {
  statusCode: number;
  description: string;
} {
  if (err && typeof err === 'object') {
    const obj = err as {
      statusCode?: unknown;
      error?: { description?: unknown; reason?: unknown };
      message?: unknown;
    };
    const statusCode = typeof obj.statusCode === 'number' ? obj.statusCode : 502;
    const description =
      (typeof obj.error?.description === 'string' && obj.error.description) ||
      (typeof obj.message === 'string' && obj.message) ||
      'Razorpay API request failed.';
    return { statusCode, description };
  }
  return {
    statusCode: 502,
    description: err instanceof Error ? err.message : 'Razorpay API request failed.',
  };
}

export async function verifyRazorpayGatewayCredentials(): Promise<RazorpayCredentialCheckResult> {
  const cfg = getRazorpayConfig();
  const checkedAtIso = new Date().toISOString();

  if (!cfg.configured) {
    return {
      ok: false,
      sdkInitialized: false,
      mode: 'unconfigured',
      maskedKeyId: 'UNCONFIGURED',
      verificationMode: 'UNCONFIGURED',
      status: 503,
      message:
        'Razorpay API key and secret are not configured in server secrets (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET).',
      checkedAtIso,
    };
  }

  const sdk = createRazorpaySdk(cfg);
  if (!sdk) {
    return {
      ok: false,
      sdkInitialized: false,
      mode: cfg.mode,
      maskedKeyId: cfg.maskedKeyId,
      verificationMode: cfg.verificationMode,
      status: 500,
      message: 'Razorpay SDK failed to initialize.',
      checkedAtIso,
    };
  }

  try {
    // Verify live API authentication through official SDK + circuit breaker probe
    await sdk.orders.all({ count: 1 });
    return {
      ok: true,
      sdkInitialized: true,
      mode: cfg.mode,
      maskedKeyId: cfg.maskedKeyId,
      verificationMode: cfg.verificationMode,
      status: 200,
      message: `Razorpay SDK initialized and ${cfg.mode.toUpperCase()} API Key (${cfg.maskedKeyId}) authenticated with Razorpay servers.`,
      checkedAtIso,
    };
  } catch (err) {
    const sdkErr = extractRazorpaySdkError(err);
    // Fallback resilient HTTP probe in case SDK network error occurred
    try {
      const res = await fetchWithResilience(
        'razorpay',
        'https://api.razorpay.com/v1/orders?count=1',
        { headers: { Authorization: getRazorpayBasicAuthHeader(cfg) } },
        { timeoutMs: 6000, maxRetries: 1, idempotent: true },
      );
      if (res.ok) {
        return {
          ok: true,
          sdkInitialized: true,
          mode: cfg.mode,
          maskedKeyId: cfg.maskedKeyId,
          verificationMode: cfg.verificationMode,
          status: res.status,
          message: `Razorpay SDK initialized and ${cfg.mode.toUpperCase()} API Key (${cfg.maskedKeyId}) authenticated with Razorpay servers.`,
          checkedAtIso,
        };
      }
      const errJson = (await res.json().catch(() => ({}))) as {
        error?: { description?: string };
      };
      return {
        ok: false,
        sdkInitialized: true,
        mode: cfg.mode,
        maskedKeyId: cfg.maskedKeyId,
        verificationMode: cfg.verificationMode,
        status: res.status,
        message:
          errJson.error?.description ||
          sdkErr.description ||
          `Razorpay rejected API Key authentication (HTTP ${res.status}).`,
        checkedAtIso,
      };
    } catch {
      return {
        ok: false,
        sdkInitialized: true,
        mode: cfg.mode,
        maskedKeyId: cfg.maskedKeyId,
        verificationMode: cfg.verificationMode,
        status: sdkErr.statusCode,
        message: sdkErr.description,
        checkedAtIso,
      };
    }
  }
}
