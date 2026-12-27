'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { BadgeCheck, Download, Printer, ShieldCheck, Ticket, X } from 'lucide-react';
import { formatTicketPrice } from '@/lib/image-compress';
import type { TicketRecord } from '@/lib/types';

function formatTicketIssuedDate(entryDate: unknown): string {
  if (!entryDate) return 'Verified Instant Issue';
  let date: Date | null = null;
  if (typeof entryDate === 'object') {
    const obj = entryDate as { toDate?: () => Date; seconds?: number };
    if (typeof obj.toDate === 'function') {
      date = obj.toDate();
    } else if (typeof obj.seconds === 'number') {
      date = new Date(obj.seconds * 1000);
    } else if (entryDate instanceof Date) {
      date = entryDate;
    }
  } else if (typeof entryDate === 'number' && Number.isFinite(entryDate)) {
    date = new Date(entryDate);
  } else if (typeof entryDate === 'string') {
    const parsed = Date.parse(entryDate);
    if (Number.isFinite(parsed)) date = new Date(parsed);
  }
  if (!date || Number.isNaN(date.getTime())) return 'Verified Instant Issue';
  return date.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function escapeTicketHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function resolveQrDataUrl(ticket: TicketRecord, override?: string): Promise<string> {
  if (override && override.startsWith('data:image/')) return override;
  const withQr = ticket as TicketRecord & { qrImageDataUrl?: string };
  if (withQr.qrImageDataUrl && withQr.qrImageDataUrl.startsWith('data:image/')) {
    return withQr.qrImageDataUrl;
  }
  const payload = ticket.qrCodeData || ticket.qrPayload || `BG|${ticket.ticketId}|${ticket.drawId}`;
  try {
    return await QRCode.toDataURL(payload, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 240,
      color: { dark: '#09090b', light: '#ffffff' },
    });
  } catch {
    return '';
  }
}

function buildPrintableTicketHtml(ticket: TicketRecord, qrDataUrl: string): string {
  const isAdminGift = ticket.paymentMethod === 'ADMIN_GIFT';
  const priceDisplay =
    typeof ticket.ticketPrice === 'number' && ticket.ticketPrice > 0
      ? formatTicketPrice(ticket.ticketPrice, ticket.currency)
      : isAdminGift
        ? 'FREE (Admin Gift)'
        : 'Free Entry';
  const issuedDateDisplay = formatTicketIssuedDate(ticket.entryDate || ticket.createdAt);

  const safeTicketNumber = escapeTicketHtml(ticket.ticketNumber || ticket.ticketId);
  const safeTicketId = escapeTicketHtml(ticket.ticketId);
  const safeDrawName = escapeTicketHtml(ticket.drawName);
  const safeDrawId = escapeTicketHtml(ticket.drawId);
  const safeHolder = escapeTicketHtml(ticket.displayName);
  const safeMethod = escapeTicketHtml(ticket.paymentMethod || 'VERIFIED');
  const safeStatus = escapeTicketHtml(`${ticket.ticketStatus} · ${ticket.resultStatus}`);
  const safeRef = escapeTicketHtml(ticket.paymentId || ticket.paymentRef || ticket.ticketId);
  const safeOrderId = escapeTicketHtml(ticket.orderId || ticket.paymentOrderId || '—');
  const safeUtr = escapeTicketHtml(ticket.utrNumber || '—');
  const safePrice = escapeTicketHtml(priceDisplay);
  const safeIssued = escapeTicketHtml(issuedDateDisplay);
  const qrHtml = qrDataUrl
    ? `<img src="${qrDataUrl}" alt="Ticket Verification QR" style="width:128px;height:128px;border-radius:10px;border:2px solid #d4af37;background:#fff;padding:4px;" />`
    : '';

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${safeTicketNumber} - BLACK GOLD Official Ticket</title>
  <style>
    @page { size: auto; margin: 14mm; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Arial, Helvetica, sans-serif; background: #09090b; color: #f3f1eb; display: flex; justify-content: center; padding: 28px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .card { width: 600px; border: 2px solid #d4af37; border-radius: 18px; overflow: hidden; background: linear-gradient(155deg, #1b160b, #0e0e12); }
    .head { background: linear-gradient(90deg, #a87f17, #f3d27a, #b88b1e); color: #09090b; padding: 14px 24px; display: flex; justify-content: space-between; align-items: center; font-weight: bold; font-size: 13px; letter-spacing: 0.8px; }
    .body { padding: 24px 28px; }
    .topRow { display: flex; justify-content: space-between; align-items: flex-start; gap: 18px; }
    .code { font-family: monospace; font-size: 28px; color: #f3d27a; margin: 6px 0 4px; letter-spacing: 2px; font-weight: bold; }
    .subId { font-family: monospace; font-size: 12px; color: #c9c5bc; margin-bottom: 14px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; font-size: 13px; border-top: 1px dashed rgba(212,175,55,0.45); padding-top: 16px; margin-top: 14px; }
    .label { color: #a8a49c; font-size: 11px; margin-bottom: 2px; }
    .stub { border-top: 2px dashed rgba(212,175,55,0.5); padding: 18px 28px; text-align: center; background: rgba(0,0,0,0.45); }
    .seal { display: inline-block; padding: 6px 14px; border: 1px solid #d4af37; border-radius: 8px; color: #f3d27a; font-weight: bold; font-size: 12px; letter-spacing: 1px; }
    .notice { margin-top: 10px; font-size: 11px; color: #a8a49c; }
    @media print { body { background: #ffffff; padding: 0; } }
  </style>
</head>
<body>
  <div class="card">
    <div class="head">
      <span>BLACK GOLD · OFFICIAL VERIFIED TICKET</span>
      <span>18+ ADULTS ONLY</span>
    </div>
    <div class="body">
      <div class="topRow">
        <div>
          <div class="label">UNIQUE TICKET NUMBER</div>
          <div class="code">${safeTicketNumber}</div>
          <div class="subId">Ticket ID: ${safeTicketId}</div>
        </div>
        ${qrHtml}
      </div>
      <div class="grid">
        <div><div class="label">Draw Name</div><div>${safeDrawName}</div></div>
        <div><div class="label">Ticket Price &amp; Status</div><div>${safePrice} (${safeMethod})</div></div>
        <div><div class="label">Draw ID</div><div>${safeDrawId}</div></div>
        <div><div class="label">Participant</div><div>${safeHolder}</div></div>
        <div><div class="label">Ticket / Result Status</div><div>${safeStatus}</div></div>
        <div><div class="label">Issued Date &amp; Time</div><div>${safeIssued}</div></div>
        <div><div class="label">Order ID</div><div>${safeOrderId}</div></div>
        <div><div class="label">Transaction / UTR Ref</div><div>${safeUtr !== '—' ? safeUtr : safeRef}</div></div>
      </div>
    </div>
    <div class="stub">
      <div class="seal">CRYPTOGRAPHICALLY SIGNED TICKET PASS</div>
      <div class="notice">BLACK GOLD 18+ Draw Platform. Scan QR code to verify ticket authenticity against server records.</div>
    </div>
  </div>
</body>
</html>`;
}

export async function downloadTicketPassHtml(
  ticket: TicketRecord,
  qrDataUrlOverride?: string,
): Promise<void> {
  const qrDataUrl = await resolveQrDataUrl(ticket, qrDataUrlOverride);
  const html = buildPrintableTicketHtml(ticket, qrDataUrl);

  const blob = new Blob([html], { type: 'text/html' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${ticket.ticketNumber || ticket.ticketId}-BLACK-GOLD.html`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function printTicketPdf(
  ticket: TicketRecord,
  qrDataUrlOverride?: string,
): Promise<void> {
  if (typeof document === 'undefined') return;
  const qrDataUrl = await resolveQrDataUrl(ticket, qrDataUrlOverride);
  const html = buildPrintableTicketHtml(ticket, qrDataUrl);

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.setAttribute('aria-hidden', 'true');
  document.body.appendChild(iframe);

  const cleanup = () => {
    setTimeout(() => {
      iframe.remove();
    }, 1500);
  };

  iframe.onload = () => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      cleanup();
    }
  };
  iframe.srcdoc = html;
}

export function TicketPassModal({
  ticket,
  onClose,
}: {
  ticket: TicketRecord | null;
  onClose: () => void;
}) {
  const ticketKey = ticket
    ? `${ticket.ticketId}|${ticket.qrCodeData || ticket.qrPayload || ''}`
    : '';
  const [qrEntry, setQrEntry] = useState<{ key: string; url: string }>({ key: '', url: '' });

  useEffect(() => {
    if (!ticket || !ticketKey) return;
    let cancelled = false;
    void resolveQrDataUrl(ticket).then((url) => {
      if (!cancelled) setQrEntry({ key: ticketKey, url });
    });
    return () => {
      cancelled = true;
    };
  }, [ticket, ticketKey]);

  const qrUrl = ticket && qrEntry.key === ticketKey ? qrEntry.url : '';

  if (!ticket) return null;

  const isAdminGift = ticket.paymentMethod === 'ADMIN_GIFT';
  const priceDisplay =
    typeof ticket.ticketPrice === 'number' && ticket.ticketPrice > 0
      ? formatTicketPrice(ticket.ticketPrice, ticket.currency)
      : isAdminGift
        ? 'FREE · Admin Gift'
        : 'Free Entry';
  const issuedDateDisplay = formatTicketIssuedDate(ticket.entryDate || ticket.createdAt);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/85 p-2.5 backdrop-blur-md sm:items-center sm:p-4">
      <div className="relative my-auto max-h-[92dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl border border-[#d4af37]/70 bg-gradient-to-br from-[#1b160c] via-[#101014] to-[#08080a] shadow-[0_28px_70px_-15px_rgba(212,175,55,0.45)]">
        {/* Metallic Gold Top Ribbon */}
        <div className="flex items-center justify-between gap-2 bg-gradient-to-r from-[#9e7514] via-[#f3d27a] to-[#b5861a] px-4 py-3 text-[#09090b] sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <Ticket className="h-4 w-4 shrink-0" />
            <span className="font-display truncate text-[11px] font-extrabold tracking-widest sm:text-xs">
              BLACK GOLD · OFFICIAL TICKET
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close ticket modal"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[#09090b]/80 hover:bg-black/15 hover:text-[#09090b]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Main Ticket Section */}
        <div className="px-4 pt-5 pb-5 sm:px-6">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-950/50 px-2.5 py-0.5 text-[10px] font-bold tracking-wider text-emerald-300">
              <BadgeCheck className="h-3.5 w-3.5" />
              {isAdminGift ? 'ADMIN GIFT PASS' : 'VERIFIED PASS'}
            </span>
            <span className="font-mono-tabular text-[11px] font-semibold text-[#e6c25a]">
              18+ ADULTS ONLY
            </span>
          </div>

          <div className="mt-4 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] uppercase tracking-wider text-[#a8a49c]">
                Unique Ticket Number
              </p>
              <h3 className="font-mono-tabular gold-metallic-text mt-0.5 break-all text-xl font-extrabold tracking-wider sm:text-2xl">
                {ticket.ticketNumber || ticket.ticketId}
              </h3>
              {ticket.ticketNumber && ticket.ticketNumber !== ticket.ticketId && (
                <p className="font-mono-tabular mt-0.5 truncate text-[11px] text-[#a8a49c]">
                  ID: {ticket.ticketId}
                </p>
              )}
            </div>
            {qrUrl && (
              <div className="shrink-0 rounded-xl border border-[#d4af37]/60 bg-white p-1.5">
                <img
                  src={qrUrl}
                  alt={`QR Code for ${ticket.ticketNumber || ticket.ticketId}`}
                  className="h-20 w-20 object-contain"
                />
              </div>
            )}
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 text-xs sm:gap-3.5">
            <div className="min-w-0">
              <p className="text-[11px] text-[#8d8980]">Draw Name</p>
              <p className="mt-0.5 truncate font-semibold text-[#f3f1eb]">{ticket.drawName}</p>
            </div>
            <div className="min-w-0">
              <p className="text-[11px] text-[#8d8980]">Draw Price</p>
              <p className="font-mono-tabular mt-0.5 truncate font-semibold text-emerald-300">
                {priceDisplay} {!isAdminGift ? `· ${ticket.paymentStatus || 'PAID'}` : ''}
              </p>
            </div>
            <div className="min-w-0">
              <p className="text-[11px] text-[#8d8980]">Draw ID</p>
              <p className="font-mono-tabular mt-0.5 truncate text-[#f3d27a]">{ticket.drawId}</p>
            </div>
            <div className="min-w-0">
              <p className="text-[11px] text-[#8d8980]">Ticket Holder</p>
              <p className="mt-0.5 truncate font-medium text-[#f3f1eb]">{ticket.displayName}</p>
            </div>
          </div>
        </div>

        {/* Perforated Stub Divider */}
        <div className="relative flex items-center">
          <span className="h-6 w-3 rounded-r-full border-y border-r border-[#d4af37]/60 bg-[#08080a]" />
          <div className="flex-1 border-t-2 border-dashed border-[#d4af37]/45" />
          <span className="h-6 w-3 rounded-l-full border-y border-l border-[#d4af37]/60 bg-[#08080a]" />
        </div>

        {/* Stub & Actions */}
        <div className="bg-black/45 px-4 pt-4 pb-5 sm:px-6 sm:pb-6">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3 rounded-xl border border-[#d4af37]/30 bg-black/50 px-3.5 py-3 sm:px-4">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#f3d27a]">
                  <ShieldCheck className="h-4 w-4 shrink-0" />
                  <span>Official Verified Ticket Seal</span>
                </div>
                <p className="mt-1 text-[11px] text-[#a8a49c]">
                  Status: {ticket.ticketStatus} · Result: {ticket.resultStatus}
                </p>
                <p className="mt-0.5 text-[10px] text-[#a8a49c]">
                  Issued On: {issuedDateDisplay}
                </p>
                {(ticket.paymentId || ticket.paymentRef) && (
                  <p className="font-mono-tabular mt-0.5 truncate text-[10px] text-[#8d8980]">
                    Payment ID: {ticket.paymentId || ticket.paymentRef}
                  </p>
                )}
                {(ticket.orderId || ticket.paymentOrderId) && (
                  <p className="font-mono-tabular mt-0.5 truncate text-[10px] text-[#8d8980]">
                    Order ID: {ticket.orderId || ticket.paymentOrderId}
                  </p>
                )}
                {ticket.utrNumber && (
                  <p className="font-mono-tabular mt-0.5 truncate text-[10px] text-emerald-300/80">
                    UTR: {ticket.utrNumber}
                  </p>
                )}
              </div>
              <BadgeCheck className="h-7 w-7 shrink-0 text-emerald-400" />
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => void printTicketPdf(ticket, qrUrl)}
                className="gold-cta-btn inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold"
              >
                <Printer className="h-4 w-4" />
                <span>Download Ticket PDF</span>
              </button>
              <button
                type="button"
                onClick={() => void downloadTicketPassHtml(ticket, qrUrl)}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[#d4af37]/40 bg-[#d4af37]/10 px-4 py-2.5 text-xs font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20"
              >
                <Download className="h-4 w-4" />
                <span>Save Ticket File</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
