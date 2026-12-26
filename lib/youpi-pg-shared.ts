export interface YoupiProviderInfo {
  id: string;
  name: string;
  shortName: string;
  packageName: string;
  brandColor: string;
  iconPath: string;
}

/**
 * Canonical UPI app package allowlist and icon paths from youpi-pg/YouPI-PG.
 */
export const YOUPI_UPI_PROVIDERS: readonly YoupiProviderInfo[] = [
  {
    id: 'google-pay',
    name: 'Google Pay',
    shortName: 'GPay',
    packageName: 'com.google.android.apps.nbu.paisa.user',
    brandColor: '#1a73e8',
    iconPath: '/youpi-icons/gpay.png',
  },
  {
    id: 'phonepe',
    name: 'PhonePe',
    shortName: 'PhonePe',
    packageName: 'com.phonepe.app',
    brandColor: '#5f259f',
    iconPath: '/youpi-icons/phonepe.png',
  },
  {
    id: 'paytm',
    name: 'Paytm',
    shortName: 'Paytm',
    packageName: 'net.one97.paytm',
    brandColor: '#00baf2',
    iconPath: '/youpi-icons/paytm.png',
  },
  {
    id: 'bhim',
    name: 'BHIM UPI',
    shortName: 'BHIM',
    packageName: 'in.org.npci.upiapp',
    brandColor: '#f37021',
    iconPath: '/youpi-icons/bhim.png',
  },
  {
    id: 'amazon-pay',
    name: 'Amazon Pay',
    shortName: 'Amazon Pay',
    packageName: 'in.amazon.mShop.android.shopping',
    brandColor: '#ff9900',
    iconPath: '/youpi-icons/amazonpay.png',
  },
  {
    id: 'cred',
    name: 'CRED',
    shortName: 'CRED',
    packageName: 'com.dreamplug.androidapp',
    brandColor: '#121212',
    iconPath: '/youpi-icons/cred.png',
  },
  {
    id: 'imobile-pay',
    name: 'iMobile Pay',
    shortName: 'iMobile',
    packageName: 'com.csam.icici.bank.imobile',
    brandColor: '#b02a30',
    iconPath: '/youpi-icons/upi.svg',
  },
  {
    id: 'sbi-pay',
    name: 'SBI Pay',
    shortName: 'YONO / SBI',
    packageName: 'com.sbi.upi',
    brandColor: '#280071',
    iconPath: '/youpi-icons/upi.svg',
  },
] as const;

/**
 * Official YouPI PG V2 checkout modal postMessage event names
 * from packages/merchant-sdk/src/youpi-checkout.js.
 */
export const YOUPI_CHECKOUT_EVENTS = {
  MODAL_READY: 'youpi.modal_ready',
  PAYMENT_SUCCESS: 'youpi.payment.success',
  PAYMENT_OBSERVED_SUCCESS: 'youpi.payment.observed_success',
  PAYMENT_RECONCILED: 'youpi.payment.reconciled',
  PAYMENT_FAILED: 'youpi.payment.failed',
  PAYMENT_EXPIRED: 'youpi.payment.expired',
  PAYMENT_CANCELLED: 'youpi.payment.cancelled',
  MODAL_CLOSED: 'youpi.modal.closed',
} as const;

export const YOUPI_PUBLIC_OUTCOMES = [
  'OBSERVED_SUCCESS',
  'RECONCILED',
  'MANUAL_REVIEW',
  'SUCCESS',
  'FAILED',
  'EXPIRED',
  'CANCELLED',
] as const;

export function sanitizeYoupiCheckoutUrl(url: string | null | undefined): string | null {
  if (!url || typeof url !== 'string') return null;
  try {
    const base = typeof window !== 'undefined' ? window.location.href : 'https://localhost';
    const parsed = new URL(url.trim(), base);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    // invalid url
  }
  return null;
}

export function isValidVpa(vpa: string): boolean {
  if (!vpa || typeof vpa !== 'string') return false;
  const clean = vpa.trim();
  return /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z0-9.\-_]{2,64}$/.test(clean);
}

/**
 * Integer minor-unit (paise) conversion adapted from youpi-pg/packages/common/src/money.ts.
 * Floating-point representation is avoided in currency calculations.
 */
export function toPaise(rupees: string | number): bigint {
  if (typeof rupees === 'number') {
    if (!Number.isFinite(rupees) || Number.isNaN(rupees)) {
      throw new Error(`Invalid monetary amount: ${rupees}`);
    }
    rupees = rupees.toFixed(2);
  }
  const clean = rupees.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) {
    throw new Error(
      `Invalid INR rupee format: "${rupees}". Must be non-negative with max 2 decimals.`,
    );
  }
  const parts = clean.split('.');
  const whole = BigInt(parts[0] || '0');
  const fractionStr = parts[1] || '';
  const fraction = BigInt(fractionStr.padEnd(2, '0'));
  const totalPaise = whole * BigInt(100) + fraction;
  if (totalPaise <= BigInt(0)) {
    throw new Error(`Monetary amount must be strictly greater than 0: ${rupees}`);
  }
  return totalPaise;
}

export function toRupeesString(paise: bigint | number): string {
  const p = typeof paise === 'number' ? BigInt(Math.floor(paise)) : paise;
  if (p < BigInt(0)) {
    throw new Error(`Negative paise value not permitted: ${p}`);
  }
  const whole = p / BigInt(100);
  const fraction = p % BigInt(100);
  return `${whole}.${fraction.toString().padStart(2, '0')}`;
}

export function formatINRPaise(paise: bigint | number): string {
  return `₹${toRupeesString(paise)}`;
}

export interface BuildUpiUriOptions {
  payeeVpa: string;
  payeeName: string;
  amountPaise: bigint;
  transactionRef: string;
  transactionNote?: string;
  currency?: string;
}

/**
 * Canonical NPCI upi://pay URI builder adapted from youpi-pg/packages/common/src/upi.ts.
 */
export function buildUpiUri(options: BuildUpiUriOptions): string {
  if (!isValidVpa(options.payeeVpa)) {
    throw new Error(`Invalid payee VPA: ${options.payeeVpa}`);
  }
  const amountStr = toRupeesString(options.amountPaise);
  const params = new URLSearchParams();
  params.set('pa', options.payeeVpa.trim());
  params.set('pn', (options.payeeName || 'BLACK GOLD').trim().slice(0, 60));
  params.set('am', amountStr);
  const txnRef = (options.transactionRef || '').trim().slice(0, 35);
  if (txnRef) {
    params.set('tr', txnRef);
  }
  const txnNote = (options.transactionNote || options.transactionRef || '').trim().slice(0, 60);
  if (txnNote) {
    params.set('tn', txnNote);
  }
  params.set('cu', (options.currency || 'INR').trim().toUpperCase() || 'INR');
  return `upi://pay?${params.toString()}`;
}

export function buildUpiIntentUri(
  options: BuildUpiUriOptions & { packageName: string },
): string {
  if (!options.packageName || !options.packageName.trim()) {
    throw new Error('Package name is required for Android UPI intent URI.');
  }
  const upiUri = buildUpiUri(options);
  const query = upiUri.split('?')[1] || '';
  const cleanPackage = options.packageName.trim();
  return `intent://pay?${query}#Intent;scheme=upi;package=${cleanPackage};end`;
}

export function isValidUtr(utr: string): boolean {
  const clean = utr.trim();
  return /^[0-9]{12}$/.test(clean) || /^[A-Za-z0-9\-_]{8,32}$/.test(clean);
}

export function normalizeUtr(utr: string): string {
  return utr.trim().toUpperCase().replace(/[^A-Z0-9\-_]/g, '').slice(0, 32);
}

export interface StatementMatchCandidate {
  orderId: string;
  utrNumber?: string;
  amount: number;
}

export interface StatementQuickMatch {
  orderId: string;
  matchedUtr: string;
  amountMatched: boolean;
  matchedLine: string;
}

/**
 * Matches submitted UTR numbers (and exact rupee amounts) against pasted bank SMS alerts
 * or bank statement CSV lines to speed up Super Admin YouPI PG verification.
 */
export function matchUtrInStatementText(
  statementText: string,
  candidates: StatementMatchCandidate[],
): StatementQuickMatch[] {
  if (!statementText.trim() || candidates.length === 0) return [];
  const lines = statementText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const matches: StatementQuickMatch[] = [];
  for (const tx of candidates) {
    const cleanUtr = (tx.utrNumber || '').trim().toUpperCase();
    if (!cleanUtr) continue;

    const matchingLine = lines.find((line) => line.toUpperCase().includes(cleanUtr));
    if (!matchingLine) continue;

    const amtFixed = tx.amount.toFixed(2);
    const amtInt = String(Math.round(tx.amount));
    const amountMatched =
      matchingLine.includes(amtFixed) ||
      new RegExp(`(^|[^0-9])${amtInt}(\\.00)?([^0-9]|$)`).test(matchingLine);

    matches.push({
      orderId: tx.orderId,
      matchedUtr: cleanUtr,
      amountMatched,
      matchedLine: matchingLine.slice(0, 180),
    });
  }
  return matches;
}
