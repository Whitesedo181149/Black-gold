export const MAX_TICKETS_PER_USER_PER_DRAW = 10;
export const PAYMENT_ORDER_EXPIRY_MS = 30 * 60 * 1000;
export const PAYMENT_ESCALATION_AGE_MS = 15 * 60 * 1000;

export function normalizeUtrNumber(raw?: string | null): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function isValidUtrNumber(raw?: string | null): boolean {
  const cleaned = normalizeUtrNumber(raw);
  if (/^\d{12}$/.test(cleaned)) return true;
  return /^[A-Z0-9]{10,24}$/.test(cleaned) && /\d{6}/.test(cleaned);
}

export function isValidUpiVpa(raw?: string | null): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  return /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9]{2,32}$/.test(trimmed);
}

export function maskUpiVpa(vpa?: string | null): string {
  if (!vpa || !vpa.includes('@')) return '';
  const [handle, provider] = vpa.split('@');
  if (handle.length <= 2) return `**@${provider}`;
  return `${handle.slice(0, 2)}${'•'.repeat(Math.min(6, handle.length - 2))}@${provider}`;
}

export function sanitizeOrderId(raw?: string | null): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
}

export function sanitizeIndianMobile(raw?: string | null): string {
  if (typeof raw !== 'string') return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return digits;
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  if (digits.length > 10) return digits.slice(-10);
  return '';
}

export function isValidIndianMobile(raw?: string | null): boolean {
  const digits = sanitizeIndianMobile(raw);
  return /^[1-9]\d{9}$/.test(digits);
}

export function buildUpiIntentUri(params: {
  pa: string;
  pn: string;
  am: number;
  tr: string;
  tn: string;
  cu?: string;
}): string {
  const cleanVpa = params.pa.trim();
  if (!isValidUpiVpa(cleanVpa)) return '';
  const amountFixed = Math.max(0, Number(params.am) || 0).toFixed(2);
  const query = new URLSearchParams({
    pa: cleanVpa,
    pn: (params.pn || 'BLACK GOLD').trim().slice(0, 50),
    am: amountFixed,
    cu: (params.cu || 'INR').trim().toUpperCase().slice(0, 8),
    tr: sanitizeOrderId(params.tr),
    tn: (params.tn || 'BLACK GOLD Draw Ticket').trim().slice(0, 80),
  });
  return `upi://pay?${query.toString()}`;
}

export function buildUpiAppDeepLinks(upiUri: string): Array<{
  id: 'gpay' | 'phonepe' | 'paytm' | 'bhim';
  label: string;
  href: string;
}> {
  if (!upiUri || !upiUri.startsWith('upi://pay?')) return [];
  const query = upiUri.slice('upi://pay?'.length);
  return [
    { id: 'gpay', label: 'Google Pay', href: `tez://upi/pay?${query}` },
    { id: 'phonepe', label: 'PhonePe', href: `phonepe://pay?${query}` },
    { id: 'paytm', label: 'Paytm', href: `paytmmp://pay?${query}` },
    { id: 'bhim', label: 'BHIM / Any UPI', href: upiUri },
  ];
}

export interface ParsedBankUtrEntry {
  utr: string;
  amount: number | null;
  rawLine: string;
}

export function parseBankStatementUtrEntries(rawText: string): ParsedBankUtrEntry[] {
  if (!rawText || typeof rawText !== 'string') return [];
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const out: ParsedBankUtrEntry[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const utrMatches = line.match(/\b\d{12}\b/g);
    if (!utrMatches) continue;
    const amtMatch = line.match(/(?:rs\.?|inr|₹)\s*([0-9,]+(?:\.[0-9]{1,2})?)/i);
    const parsedAmt = amtMatch ? Number(amtMatch[1].replace(/,/g, '')) : null;
    for (const utr of utrMatches) {
      if (seen.has(utr)) continue;
      seen.add(utr);
      out.push({
        utr,
        amount: Number.isFinite(parsedAmt) ? parsedAmt : null,
        rawLine: line.slice(0, 180),
      });
    }
  }
  return out;
}
