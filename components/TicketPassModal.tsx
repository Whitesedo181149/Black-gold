'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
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
  const [qrDataUrl, setQrDataUrl] = useState<string>('');

  useEffect(() => {
    if (!ticket) return;
    QRCode.toDataURL(ticket.qrPayload, {
      width: 240,
      margin: 1,
      color: { dark: '#09090b', light: '#f3d27a' },
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [ticket]);

  if (!ticket) return null;

  const priceDisplay =
    typeof ticket.ticketPrice === 'number' && ticket.ticketPrice > 0
      ? formatTicketPrice(ticket.ticketPrice, ticket.currency)
      : 'Free Entry';

  const handleDownloadTicket = () => {
    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${ticket.ticketId} - BLACK GOLD Official Ticket</title>
  <style>
    body { margin: 0; font-family: Arial, sans-serif; background: #09090b; color: #f3f1eb; display: flex; justify-content: center; padding: 40px; }
    .card { width: 560px; border: 2px solid #d4af37; border-radius: 18px; overflow: hidden; background: linear-gradient(155deg, #1b160b, #0e0e12); }
    .head { background: linear-gradient(90deg, #a87f17, #f3d27a, #b88b1e); color: #09090b; padding: 14px 24px; display: flex; justify-content: space-between; align-items: center; font-weight: bold; }
    .body { padding: 24px 28px; }
    .code { font-family: monospace; font-size: 30px; color: #f3d27a; margin: 10px 0 18px; letter-spacing: 3px; font-weight: bold; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; font-size: 13px; border-top: 1px dashed rgba(212,175,55,0.45); padding-top: 16px; }
    .label { color: #a8a49c; font-size: 11px; }
    .stub { border-top: 2px dashed rgba(212,175,55,0.5); padding: 20px 28px; text-align: center; background: rgba(0,0,0,0.45); }
    .notice { margin-top: 14px; font-size: 11px; color: #a8a49c; }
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
      <div class="code">${ticket.ticketId}</div>
      <div class="grid">
        <div><div class="label">Draw Name</div><div>${ticket.drawName}</div></div>
        <div><div class="label">Draw ID</div><div>${ticket.drawId}</div></div>
        <div><div class="label">Holder</div><div>${ticket.displayName}</div></div>
        <div><div class="label">Paid Amount</div><div>${priceDisplay} (${ticket.paymentMethod || 'VERIFIED'})</div></div>
        <div><div class="label">Status / Result</div><div>${ticket.ticketStatus} · ${ticket.resultStatus}</div></div>
        <div><div class="label">Reference</div><div>${ticket.paymentRef || ticket.ticketId}</div></div>
      </div>
    </div>
    <div class="stub">
      ${qrDataUrl ? `<img src="${qrDataUrl}" width="150" height="150" style="border-radius:10px;border:2px solid #d4af37;" />` : ''}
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
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/85 p-4 backdrop-blur-md">
      <div className="relative my-auto w-full max-w-md overflow-hidden rounded-2xl border border-[#d4af37]/70 bg-gradient-to-br from-[#1b160c] via-[#101014] to-[#08080a] shadow-[0_28px_70px_-15px_rgba(212,175,55,0.45)]">
        {/* Metallic Gold Top Ribbon */}
        <div className="flex items-center justify-between bg-gradient-to-r from-[#9e7514] via-[#f3d27a] to-[#b5861a] px-5 py-3 text-[#09090b]">
          <div className="flex items-center gap-2">
            <Ticket className="h-4 w-4" />
            <span className="font-display text-xs font-extrabold tracking-widest">
              BLACK GOLD · OFFICIAL TICKET
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close ticket modal"
            className="rounded-md p-1 text-[#09090b]/80 hover:bg-black/15 hover:text-[#09090b]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Main Ticket Section */}
        <div className="px-6 pt-5 pb-5">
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
          <h3 className="font-mono-tabular gold-metallic-text mt-0.5 text-2xl font-extrabold tracking-widest sm:text-3xl">
            {ticket.ticketId}
          </h3>

          <div className="mt-4 grid grid-cols-2 gap-3.5 text-xs">
            <div>
              <p className="text-[11px] text-[#8d8980]">Draw Name</p>
              <p className="mt-0.5 font-semibold text-[#f3f1eb]">{ticket.drawName}</p>
            </div>
            <div>
              <p className="text-[11px] text-[#8d8980]">Draw ID</p>
              <p className="font-mono-tabular mt-0.5 text-[#f3d27a]">{ticket.drawId}</p>
            </div>
            <div>
              <p className="text-[11px] text-[#8d8980]">Ticket Holder</p>
              <p className="mt-0.5 font-medium text-[#f3f1eb]">{ticket.displayName}</p>
            </div>
            <div>
              <p className="text-[11px] text-[#8d8980]">Entry Payment</p>
              <p className="font-mono-tabular mt-0.5 font-semibold text-emerald-300">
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

        {/* Stub & QR Seal */}
        <div className="bg-black/45 px-6 pt-4 pb-6">
          <div className="flex flex-col items-center sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            {qrDataUrl && (
              <div className="shrink-0 rounded-xl border border-[#d4af37]/60 bg-[#f3d27a] p-2">
                <img
                  src={qrDataUrl}
                  alt={`QR verification code for ${ticket.ticketId}`}
                  className="h-28 w-28"
                />
              </div>
            )}
            <div className="mt-3 text-center sm:mt-0 sm:text-left">
              <div className="flex items-center justify-center gap-1.5 text-xs font-semibold text-[#f3d27a] sm:justify-start">
                <ShieldCheck className="h-4 w-4" />
                <span>QR Cryptographic Seal</span>
              </div>
              <p className="mt-1 text-[11px] text-[#a8a49c]">
                Status: {ticket.ticketStatus} · Result: {ticket.resultStatus}
              </p>
              {ticket.paymentRef && (
                <p className="font-mono-tabular mt-1 text-[10px] text-[#8d8980]">
                  Ref: {ticket.paymentRef}
                </p>
              )}
              <button
                type="button"
                onClick={handleDownloadTicket}
                className="gold-cta-btn mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold"
              >
                <Download className="h-4 w-4" />
                <span>Download Official Ticket</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
