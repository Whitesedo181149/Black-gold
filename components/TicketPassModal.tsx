'use client';

import { BadgeCheck, Download, ShieldCheck, Ticket, X } from 'lucide-react';
import { formatTicketPrice } from '@/lib/image-compress';
import type { TicketRecord } from '@/lib/types';

export function TicketPassModal({
  ticket,
  onClose,
}: {
  ticket: TicketRecord | null;
  onClose: () => void;
}) {
  if (!ticket) return null;

  const priceDisplay =
    typeof ticket.ticketPrice === 'number' && ticket.ticketPrice > 0
      ? formatTicketPrice(ticket.ticketPrice, ticket.currency)
      : 'Free Entry';

  const escapeHtml = (value: string) =>
    value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const handleDownloadTicket = () => {
    const safeTicketId = escapeHtml(ticket.ticketId);
    const safeDrawName = escapeHtml(ticket.drawName);
    const safeDrawId = escapeHtml(ticket.drawId);
    const safeHolder = escapeHtml(ticket.displayName);
    const safeMethod = escapeHtml(ticket.paymentMethod || 'VERIFIED');
    const safeStatus = escapeHtml(`${ticket.ticketStatus} · ${ticket.resultStatus}`);
    const safeRef = escapeHtml(ticket.paymentRef || ticket.ticketId);
    const safePrice = escapeHtml(priceDisplay);
    const safeOrderRow = ticket.youpiOrderId
      ? `<div><div class="label">Youpi PG Order</div><div>${escapeHtml(ticket.youpiOrderId)}</div></div>`
      : '';
    const safeUtrRow = ticket.utrNumber
      ? `<div><div class="label">UPI UTR Ref</div><div>${escapeHtml(ticket.utrNumber)}</div></div>`
      : '';

    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${safeTicketId} - BLACK GOLD Official Ticket</title>
  <style>
    body { margin: 0; font-family: Arial, sans-serif; background: #09090b; color: #f3f1eb; display: flex; justify-content: center; padding: 40px; }
    .card { width: 560px; border: 2px solid #d4af37; border-radius: 18px; overflow: hidden; background: linear-gradient(155deg, #1b160b, #0e0e12); }
    .head { background: linear-gradient(90deg, #a87f17, #f3d27a, #b88b1e); color: #09090b; padding: 14px 24px; display: flex; justify-content: space-between; align-items: center; font-weight: bold; }
    .body { padding: 24px 28px; }
    .code { font-family: monospace; font-size: 30px; color: #f3d27a; margin: 10px 0 18px; letter-spacing: 3px; font-weight: bold; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; font-size: 13px; border-top: 1px dashed rgba(212,175,55,0.45); padding-top: 16px; }
    .label { color: #a8a49c; font-size: 11px; }
    .stub { border-top: 2px dashed rgba(212,175,55,0.5); padding: 20px 28px; text-align: center; background: rgba(0,0,0,0.45); }
    .seal { display: inline-block; padding: 6px 14px; border: 1px solid #d4af37; border-radius: 8px; color: #f3d27a; font-weight: bold; font-size: 12px; letter-spacing: 1px; }
    .notice { margin-top: 12px; font-size: 11px; color: #a8a49c; }
  </style>
</head>
<body>
  <div class="card">
    <div class="head">
      <span>BLACK GOLD · OFFICIAL TICKET</span>
      <span>18+ ADULTS ONLY</span>
    </div>
    <div class="body">
      <div class="label">SERIAL TICKET NUMBER</div>
      <div class="code">${safeTicketId}</div>
      <div class="grid">
        <div><div class="label">Draw Name</div><div>${safeDrawName}</div></div>
        <div><div class="label">Draw ID</div><div>${safeDrawId}</div></div>
        <div><div class="label">Holder</div><div>${safeHolder}</div></div>
        <div><div class="label">Paid Amount</div><div>${safePrice} (${safeMethod})</div></div>
        <div><div class="label">Status / Result</div><div>${safeStatus}</div></div>
        <div><div class="label">Payment Ref</div><div>${safeRef}</div></div>
        ${safeOrderRow}
        ${safeUtrRow}
      </div>
    </div>
    <div class="stub">
      <div class="seal">OFFICIAL VERIFIED TICKET PASS</div>
      <div class="notice">Issued for BLACK GOLD 18+ Lottery-Style Draw Platform. Voluntary adult participation only.</div>
    </div>
  </div>
</body>
</html>`;

    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${ticket.ticketId}-BLACK-GOLD.html`;
    a.click();
    URL.revokeObjectURL(url);
  };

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
              VERIFIED PASS
            </span>
            <span className="font-mono-tabular text-[11px] font-semibold text-[#e6c25a]">
              18+ ADULTS ONLY
            </span>
          </div>

          <p className="mt-4 text-[11px] uppercase tracking-wider text-[#a8a49c]">
            Serial Ticket Number
          </p>
          <h3 className="font-mono-tabular gold-metallic-text mt-0.5 break-all text-xl font-extrabold tracking-wider sm:break-normal sm:text-3xl sm:tracking-widest">
            {ticket.ticketId}
          </h3>

          <div className="mt-4 grid grid-cols-2 gap-3 text-xs sm:gap-3.5">
            <div className="min-w-0">
              <p className="text-[11px] text-[#8d8980]">Draw Name</p>
              <p className="mt-0.5 truncate font-semibold text-[#f3f1eb]">{ticket.drawName}</p>
            </div>
            <div className="min-w-0">
              <p className="text-[11px] text-[#8d8980]">Draw ID</p>
              <p className="font-mono-tabular mt-0.5 truncate text-[#f3d27a]">{ticket.drawId}</p>
            </div>
            <div className="min-w-0">
              <p className="text-[11px] text-[#8d8980]">Ticket Holder</p>
              <p className="mt-0.5 truncate font-medium text-[#f3f1eb]">{ticket.displayName}</p>
            </div>
            <div className="min-w-0">
              <p className="text-[11px] text-[#8d8980]">Entry Payment</p>
              <p className="font-mono-tabular mt-0.5 truncate font-semibold text-emerald-300">
                {priceDisplay} · {ticket.paymentStatus || 'PAID'}
              </p>
            </div>
          </div>
        </div>

        {/* Perforated Stub Divider with Side Notches */}
        <div className="relative flex items-center">
          <span className="h-6 w-3 rounded-r-full border-y border-r border-[#d4af37]/60 bg-[#08080a]" />
          <div className="flex-1 border-t-2 border-dashed border-[#d4af37]/45" />
          <span className="h-6 w-3 rounded-l-full border-y border-l border-[#d4af37]/60 bg-[#08080a]" />
        </div>

        {/* Stub & Digital Verification Seal */}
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
                {ticket.paymentRef && (
                  <p className="font-mono-tabular mt-0.5 truncate text-[10px] text-[#8d8980]">
                    Payment ID: {ticket.paymentRef}
                  </p>
                )}
                {ticket.youpiOrderId && (
                  <p className="font-mono-tabular mt-0.5 truncate text-[10px] text-[#8d8980]">
                    Order ID: {ticket.youpiOrderId}
                  </p>
                )}
                {ticket.utrNumber && (
                  <p className="font-mono-tabular mt-0.5 truncate text-[10px] text-[#8d8980]">
                    UTR Ref: {ticket.utrNumber}
                  </p>
                )}
              </div>
              <BadgeCheck className="h-7 w-7 shrink-0 text-emerald-400" />
            </div>

            <button
              type="button"
              onClick={handleDownloadTicket}
              className="gold-cta-btn inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold"
            >
              <Download className="h-4 w-4" />
              <span>Download Official Ticket</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
