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
}

export interface RazorpayCredentialCheckResult {
  ok: boolean;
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
  const keyId = cleanSecret(
    process.env.RAZORPAY_KEY_ID || process.env.RAZORPAY_API_KEY || process.env.RAZORPAY_KEY,
  );
  const keySecret = cleanSecret(
    process.env.RAZORPAY_KEY_SECRET ||
      process.env.RAZORPAY_SECRET_KEY ||
      process.env.RAZORPAY_API_SECRET,
  );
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
  };
}

export function getRazorpayBasicAuthHeader(cfg: RazorpayServerConfig = getRazorpayConfig()): string {
  if (!cfg.configured) return '';
  return `Basic ${Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString('base64')}`;
}

export async function verifyRazorpayGatewayCredentials(): Promise<RazorpayCredentialCheckResult> {
  const cfg = getRazorpayConfig();
  const checkedAtIso = new Date().toISOString();

  if (!cfg.configured) {
    return {
      ok: false,
      mode: 'unconfigured',
      maskedKeyId: 'UNCONFIGURED',
      verificationMode: 'UNCONFIGURED',
      status: 503,
      message:
        'Razorpay API key and secret are not configured in server secrets (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET).',
      checkedAtIso,
    };
  }

  try {
    const res = await fetchWithResilience(
      'razorpay',
      'https://api.razorpay.com/v1/orders?count=1',
      {
        headers: {
          Authorization: getRazorpayBasicAuthHeader(cfg),
        },
      },
      { timeoutMs: 6000, maxRetries: 1, idempotent: true },
    );

    if (res.ok) {
      return {
        ok: true,
        mode: cfg.mode,
        maskedKeyId: cfg.maskedKeyId,
        verificationMode: cfg.verificationMode,
        status: res.status,
        message: `Razorpay ${cfg.mode.toUpperCase()} API Key (${cfg.maskedKeyId}) authenticated cleanly with Razorpay servers.`,
        checkedAtIso,
      };
    }

    const errJson = (await res.json().catch(() => ({}))) as {
      error?: { description?: string };
    };
    return {
      ok: false,
      mode: cfg.mode,
      maskedKeyId: cfg.maskedKeyId,
      verificationMode: cfg.verificationMode,
      status: res.status,
      message:
        errJson.error?.description ||
        `Razorpay rejected API Key authentication (HTTP ${res.status}).`,
      checkedAtIso,
    };
  } catch (err) {
    return {
      ok: false,
      mode: cfg.mode,
      maskedKeyId: cfg.maskedKeyId,
      verificationMode: cfg.verificationMode,
      status: 502,
      message:
        err instanceof Error
          ? err.message
          : 'Unable to reach Razorpay API to verify key connectivity.',
      checkedAtIso,
    };
  }
}
