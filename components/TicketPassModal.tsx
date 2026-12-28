'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import QRCode from 'qrcode';
import {
  BadgeCheck,
  Download,
  ImageDown,
  Lock,
  Printer,
  ShieldCheck,
  X,
} from 'lucide-react';
import { usePlatform } from '@/components/PlatformProvider';
import { formatTicketPrice } from '@/lib/image-compress';
import type { DemonstrationDraw, TicketRecord } from '@/lib/types';

export interface TicketDrawDates {
  startDate?: string;
  closingTime?: string;
}

function formatDateInIst(rawValue?: string, fallbackLabel = 'Not Scheduled'): string {
  if (!rawValue) return fallbackLabel;
  const trimmed = rawValue.trim();
  if (!trimmed) return fallbackLabel;

  // Date-only format YYYY-MM-DD (admin startDate input)
  const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnlyMatch) {
    const isoIstMidnight = `${dateOnlyMatch[1]}-${dateOnlyMatch[2]}-${dateOnlyMatch[3]}T00:00:00+05:30`;
    const parsed = new Date(isoIstMidnight);
    if (!Number.isNaN(parsed.getTime())) {
      const formatted = new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      }).format(parsed);
      return `${formatted} (IST)`;
    }
  }

  // Local datetime format YYYY-MM-DDTHH:mm or YYYY-MM-DD HH:mm (treated as IST wall-clock)
  const localDateTimeMatch = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/,
  );
  if (localDateTimeMatch) {
    const sec = localDateTimeMatch[6] || '00';
    const isoWithIst = `${localDateTimeMatch[1]}-${localDateTimeMatch[2]}-${localDateTimeMatch[3]}T${localDateTimeMatch[4]}:${localDateTimeMatch[5]}:${sec}+05:30`;
    const parsed = new Date(isoWithIst);
    if (!Number.isNaN(parsed.getTime())) {
      const formatted = new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      }).format(parsed);
      return `${formatted} IST`;
    }
  }

  // Full ISO timestamp with offset / Z or other parseable date string
  const parsedMs = Date.parse(trimmed);
  if (Number.isFinite(parsedMs)) {
    const parsed = new Date(parsedMs);
    const formatted = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(parsed);
    return `${formatted} IST`;
  }

  return trimmed;
}

function formatTicketIssuedDateIst(entryDate: unknown): string {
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
  const formatted = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
  return `${formatted} IST`;
}

function resolveTicketPriceDisplay(ticket: TicketRecord): string {
  const isAdminGift = ticket.paymentMethod === 'ADMIN_GIFT';
  if (typeof ticket.ticketPrice === 'number' && ticket.ticketPrice > 0) {
    return formatTicketPrice(ticket.ticketPrice, ticket.currency);
  }
  if (typeof ticket.amount === 'number' && ticket.amount > 0) {
    return formatTicketPrice(ticket.amount, ticket.currency);
  }
  return isAdminGift ? 'FREE (Gift)' : 'Free Entry';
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
      width: 280,
      color: { dark: '#0e0c0a', light: '#ffffff' },
    });
  } catch {
    return '';
  }
}

function buildPrintableTicketHtml(
  ticket: TicketRecord,
  qrDataUrl: string,
  drawDates?: TicketDrawDates,
): string {
  const ticketRecordWithDates = ticket as TicketRecord & {
    drawDate?: string;
    drawClosingTime?: string;
    startDate?: string;
    closingTime?: string;
  };
  const startRaw = drawDates?.startDate || ticketRecordWithDates.drawDate || ticketRecordWithDates.startDate;
  const closingRaw =
    drawDates?.closingTime || ticketRecordWithDates.drawClosingTime || ticketRecordWithDates.closingTime;

  const priceDisplay = resolveTicketPriceDisplay(ticket);
  const startDisplay = formatDateInIst(startRaw, 'Scheduled Draw');
  const closingDisplay = formatDateInIst(closingRaw, 'Upon Full Capacity');
  const issuedDateDisplay = formatTicketIssuedDateIst(ticket.entryDate || ticket.createdAt);

  const safeTicketNumber = escapeTicketHtml(ticket.ticketNumber || ticket.ticketId);
  const safeTicketId = escapeTicketHtml(ticket.ticketId);
  const safeDrawName = escapeTicketHtml(ticket.drawName);
  const safeDrawId = escapeTicketHtml(ticket.drawId);
  const safeHolder = escapeTicketHtml(ticket.displayName);
  const safePrice = escapeTicketHtml(priceDisplay);
  const safeStartDate = escapeTicketHtml(startDisplay);
  const safeClosingDate = escapeTicketHtml(closingDisplay);
  const safeStatus = escapeTicketHtml(`${ticket.ticketStatus} · ${ticket.resultStatus}`);
  const safeRef = escapeTicketHtml(ticket.utrNumber || ticket.paymentId || ticket.paymentRef || ticket.ticketId);
  const safeOrderId = escapeTicketHtml(ticket.orderId || ticket.paymentOrderId || '—');
  const safeIssued = escapeTicketHtml(issuedDateDisplay);

  const qrHtml = qrDataUrl
    ? `<div class="qrWrap"><img src="${qrDataUrl}" alt="Ticket Verification QR" /></div>`
    : '';

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${safeTicketNumber} - BLACK GOLD Official Ticket</title>
  <style>
    @page { size: auto; margin: 12mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: 'Plus Jakarta Sans', Arial, Helvetica, sans-serif;
      background: #0e0c0a;
      color: #ffffff;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 28px;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .outer {
      width: 100%;
      max-width: 880px;
      border: 3px solid #d4af37;
      border-radius: 26px;
      padding: 10px;
      background: radial-gradient(ellipse at center, #46340e 0%, #241b09 55%, #0e0c0a 100%);
      position: relative;
    }
    .inner {
      border: 1.5px solid #78601e;
      border-radius: 18px;
      display: flex;
      flex-direction: row;
      position: relative;
    }
    .left {
      flex: 1;
      padding: 26px 28px;
      min-width: 0;
    }
    .brand {
      color: #fae28c;
      font-size: 30px;
      font-weight: 800;
      letter-spacing: 1px;
      line-height: 1.1;
    }
    .drawName {
      color: #ffffff;
      font-size: 19px;
      font-weight: 500;
      margin-top: 6px;
    }
    .grid {
      margin-top: 22px;
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 14px;
    }
    .tile {
      background: #181510;
      border: 1.5px solid #78601e;
      border-radius: 14px;
      padding: 12px 16px;
    }
    .tileLabel {
      color: #d4af37;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.8px;
      text-transform: uppercase;
    }
    .tileValue {
      color: #ffffff;
      font-size: 16px;
      font-weight: 700;
      margin-top: 4px;
      word-break: break-word;
    }
    .tear {
      width: 0;
      border-left: 2.5px dashed #d4af37;
      position: relative;
      margin: 14px 0;
    }
    .notchTop, .notchBottom {
      position: absolute;
      left: -17px;
      width: 32px;
      height: 32px;
      border-radius: 999px;
      background: #0e0c0a;
      border: 3px solid #d4af37;
    }
    .notchTop { top: -41px; }
    .notchBottom { bottom: -41px; }
    .right {
      width: 245px;
      padding: 20px;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .goldStub {
      width: 100%;
      background: #d4af37;
      color: #0e0c0a;
      border-radius: 18px;
      padding: 18px 14px;
      text-align: center;
    }
    .stubLabel {
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.8px;
    }
    .stubCode {
      font-family: 'JetBrains Mono', monospace;
      font-size: 19px;
      font-weight: 900;
      margin-top: 6px;
      word-break: break-all;
    }
    .qrWrap {
      margin: 12px auto;
      width: 126px;
      height: 126px;
      background: #ffffff;
      border-radius: 12px;
      padding: 6px;
      border: 1.5px solid rgba(14,12,10,0.2);
    }
    .qrWrap img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
    }
    .admit {
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 1px;
      margin-top: 8px;
    }
    .metaBar {
      width: 100%;
      max-width: 880px;
      margin-top: 14px;
      padding: 12px 18px;
      border-radius: 14px;
      border: 1px solid rgba(212,175,55,0.3);
      background: #14110c;
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 10px;
      font-size: 11px;
      color: #c9c5bc;
    }
    .metaLabel { color: #d4af37; font-size: 10px; text-transform: uppercase; font-weight: 700; }
    @media print { body { background: #ffffff; padding: 0; } }
  </style>
</head>
<body>
  <div class="outer">
    <div class="inner">
      <div class="left">
        <div class="brand">&#9733; BLACK GOLD &#9733;</div>
        <div class="drawName">${safeDrawName}</div>
        <div class="grid">
          <div class="tile">
            <div class="tileLabel">NAME</div>
            <div class="tileValue">${safeHolder}</div>
          </div>
          <div class="tile">
            <div class="tileLabel">PRICE</div>
            <div class="tileValue">${safePrice}</div>
          </div>
          <div class="tile">
            <div class="tileLabel">START DATE</div>
            <div class="tileValue">${safeStartDate}</div>
          </div>
          <div class="tile">
            <div class="tileLabel">CLOSING DATE</div>
            <div class="tileValue">${safeClosingDate}</div>
          </div>
        </div>
      </div>
      <div class="tear">
        <span class="notchTop"></span>
        <span class="notchBottom"></span>
      </div>
      <div class="right">
        <div class="goldStub">
          <div class="stubLabel">TICKET NUMBER</div>
          <div class="stubCode">${safeTicketNumber}</div>
          ${qrHtml}
          <div class="admit">ADMIT ONE ENTRY</div>
        </div>
      </div>
    </div>
  </div>
  <div class="metaBar">
    <div><div class="metaLabel">Ticket ID</div><div>${safeTicketId}</div></div>
    <div><div class="metaLabel">Draw ID &amp; Status</div><div>${safeDrawId} · ${safeStatus}</div></div>
    <div><div class="metaLabel">Issued (IST)</div><div>${safeIssued}</div></div>
    <div><div class="metaLabel">Order ID</div><div>${safeOrderId}</div></div>
    <div><div class="metaLabel">Payment / UTR Ref</div><div>${safeRef}</div></div>
    <div><div class="metaLabel">Authenticity</div><div>Immutable · Server Verified</div></div>
  </div>
</body>
</html>`;
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function fitCanvasText(
  ctx: CanvasRenderingContext2D,
  value: string,
  x: number,
  y: number,
  startSize: number,
  color: string,
  maxWidth: number,
  options?: {
    bold?: boolean;
    align?: CanvasTextAlign;
    baseline?: CanvasTextBaseline;
    mono?: boolean;
  },
) {
  const bold = options?.bold ?? true;
  const align = options?.align ?? 'left';
  const baseline = options?.baseline ?? 'top';
  const family = options?.mono
    ? "'JetBrains Mono', ui-monospace, monospace"
    : "'Plus Jakarta Sans', Arial, Helvetica, sans-serif";

  let size = startSize;
  ctx.font = `${bold ? '700' : '500'} ${size}px ${family}`;
  while (size > 14 && ctx.measureText(value).width > maxWidth) {
    size -= 2;
    ctx.font = `${bold ? '700' : '500'} ${size}px ${family}`;
  }
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = baseline;
  ctx.fillText(value, x, y, maxWidth);
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load QR image'));
    img.src = src;
  });
}

export async function downloadTicketPassPng(
  ticket: TicketRecord,
  qrDataUrlOverride?: string,
  drawDates?: TicketDrawDates,
): Promise<void> {
  if (typeof document === 'undefined') return;
  const qrDataUrl = await resolveQrDataUrl(ticket, qrDataUrlOverride);

  const ticketRecordWithDates = ticket as TicketRecord & {
    drawDate?: string;
    drawClosingTime?: string;
    startDate?: string;
    closingTime?: string;
  };
  const startRaw = drawDates?.startDate || ticketRecordWithDates.drawDate || ticketRecordWithDates.startDate;
  const closingRaw =
    drawDates?.closingTime || ticketRecordWithDates.drawClosingTime || ticketRecordWithDates.closingTime;

  const ticketNo = ticket.ticketNumber || ticket.ticketId;
  const drawName = ticket.drawName || 'BLACK GOLD Draw';
  const userName = ticket.displayName || 'Participant';
  const priceDisplay = resolveTicketPriceDisplay(ticket);
  const startDisplay = formatDateInIst(startRaw, 'Scheduled Draw');
  const closingDisplay = formatDateInIst(closingRaw, 'Upon Full Capacity');

  const W = 1400;
  const H = 620;
  const GOLD = '#d4af37';
  const PALE = '#fae28c';
  const WHITE = '#ffffff';
  const DARK = '#0e0c0a';
  const BORDER_MUTED = '#78601e';
  const TILE_BG = '#181510';

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Radial warm gold/bronze glow matching ticket_v2_da0ebc93.py
  ctx.fillStyle = DARK;
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W / 2, H / 2, 20, W / 2, H / 2, 740);
  glow.addColorStop(0, '#46340e');
  glow.addColorStop(0.55, '#251c09');
  glow.addColorStop(1, DARK);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // Outer & inner double rounded borders
  traceRoundedRect(ctx, 18, 18, W - 36, H - 36, 34);
  ctx.strokeStyle = GOLD;
  ctx.lineWidth = 5;
  ctx.stroke();

  traceRoundedRect(ctx, 32, 32, W - 64, H - 64, 24);
  ctx.strokeStyle = BORDER_MUTED;
  ctx.lineWidth = 2;
  ctx.stroke();

  // Header & draw name
  fitCanvasText(ctx, '★ BLACK GOLD ★', 70, 62, 60, PALE, 900, { bold: true });
  fitCanvasText(ctx, drawName, 72, 142, 34, WHITE, 900, { bold: false });

  // 2x2 info tiles
  const fields: Array<[string, string]> = [
    ['NAME', userName],
    ['PRICE', priceDisplay],
    ['START DATE', startDisplay],
    ['CLOSING DATE', closingDisplay],
  ];
  fields.forEach(([label, value], i) => {
    const x = 70 + (i % 2) * 470;
    const y = 225 + Math.floor(i / 2) * 150;
    traceRoundedRect(ctx, x, y, 440, 125, 18);
    ctx.fillStyle = TILE_BG;
    ctx.fill();
    ctx.strokeStyle = BORDER_MUTED;
    ctx.lineWidth = 2;
    ctx.stroke();

    fitCanvasText(ctx, label, x + 24, y + 20, 21, GOLD, 392, { bold: true });
    fitCanvasText(ctx, value, x + 24, y + 60, 36, WHITE, 392, { bold: true });
  });

  // Dashed perforation line
  ctx.save();
  ctx.beginPath();
  ctx.setLineDash([13, 13]);
  ctx.moveTo(1030, 50);
  ctx.lineTo(1030, H - 50);
  ctx.strokeStyle = GOLD;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();

  // Top & bottom circular notches on outer border
  for (const ny of [18, H - 18]) {
    ctx.beginPath();
    ctx.arc(1030, ny, 28, 0, Math.PI * 2);
    ctx.fillStyle = DARK;
    ctx.fill();
    ctx.strokeStyle = GOLD;
    ctx.lineWidth = 4;
    ctx.stroke();
  }

  // Right gold stub card with Ticket Number, QR Code directly underneath, and Admit label
  traceRoundedRect(ctx, 1065, 76, 280, 468, 22);
  ctx.fillStyle = GOLD;
  ctx.fill();

  fitCanvasText(ctx, 'TICKET NUMBER', 1205, 114, 22, DARK, 248, {
    bold: true,
    align: 'center',
    baseline: 'middle',
  });
  fitCanvasText(ctx, ticketNo, 1205, 162, 36, DARK, 248, {
    bold: true,
    align: 'center',
    baseline: 'middle',
    mono: true,
  });

  // White QR container under ticket number
  traceRoundedRect(ctx, 1103, 206, 204, 204, 16);
  ctx.fillStyle = WHITE;
  ctx.fill();
  ctx.strokeStyle = 'rgba(14, 12, 10, 0.22)';
  ctx.lineWidth = 2;
  ctx.stroke();

  if (qrDataUrl) {
    try {
      const qrImg = await loadImageElement(qrDataUrl);
      ctx.drawImage(qrImg, 1113, 216, 184, 184);
    } catch {
      // ignore QR draw fallback if image decoding fails
    }
  }

  fitCanvasText(ctx, 'ADMIT ONE ENTRY', 1205, 480, 20, DARK, 248, {
    bold: true,
    align: 'center',
    baseline: 'middle',
  });

  const fileName = `${ticketNo}-BLACK-GOLD.png`;
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return;
  }

  const fallbackUrl = canvas.toDataURL('image/png');
  const a = document.createElement('a');
  a.href = fallbackUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export async function downloadTicketPassHtml(
  ticket: TicketRecord,
  qrDataUrlOverride?: string,
  drawDates?: TicketDrawDates,
): Promise<void> {
  const qrDataUrl = await resolveQrDataUrl(ticket, qrDataUrlOverride);
  const html = buildPrintableTicketHtml(ticket, qrDataUrl, drawDates);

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
  drawDates?: TicketDrawDates,
): Promise<void> {
  if (typeof document === 'undefined') return;
  const qrDataUrl = await resolveQrDataUrl(ticket, qrDataUrlOverride);
  const html = buildPrintableTicketHtml(ticket, qrDataUrl, drawDates);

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
  draw,
  onClose,
}: {
  ticket: TicketRecord | null;
  draw?: Pick<DemonstrationDraw, 'drawId' | 'name' | 'startDate' | 'closingTime'> | null;
  onClose: () => void;
}) {
  const { draws } = usePlatform();
  const ticketKey = ticket
    ? `${ticket.ticketId}|${ticket.qrCodeData || ticket.qrPayload || ''}`
    : '';
  const [qrEntry, setQrEntry] = useState<{ key: string; url: string }>({ key: '', url: '' });
  const [downloadingPng, setDownloadingPng] = useState(false);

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

  const matchedDraw =
    draw && draw.drawId === ticket.drawId
      ? draw
      : draws.find((d) => d.drawId === ticket.drawId) || null;

  const ticketWithOptionalDates = ticket as TicketRecord & {
    drawDate?: string;
    drawClosingTime?: string;
    startDate?: string;
    closingTime?: string;
  };
  const resolvedStartDate =
    matchedDraw?.startDate ||
    ticketWithOptionalDates.drawDate ||
    ticketWithOptionalDates.startDate;
  const resolvedClosingTime =
    matchedDraw?.closingTime ||
    ticketWithOptionalDates.drawClosingTime ||
    ticketWithOptionalDates.closingTime;

  const drawDates: TicketDrawDates = {
    startDate: resolvedStartDate,
    closingTime: resolvedClosingTime,
  };

  const priceDisplay = resolveTicketPriceDisplay(ticket);
  const startDateDisplay = formatDateInIst(resolvedStartDate, 'Scheduled Draw');
  const closingDateDisplay = formatDateInIst(resolvedClosingTime, 'Upon Full Capacity');
  const issuedDateDisplay = formatTicketIssuedDateIst(ticket.entryDate || ticket.createdAt);
  const ticketNumberDisplay = ticket.ticketNumber || ticket.ticketId;

  const handleDownloadPng = async () => {
    if (downloadingPng) return;
    setDownloadingPng(true);
    try {
      await downloadTicketPassPng(ticket, qrUrl, drawDates);
    } finally {
      setDownloadingPng(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/85 p-2.5 backdrop-blur-md sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Official Ticket ${ticketNumberDisplay}`}
    >
      <div className="relative my-auto flex max-h-[92dvh] w-full max-w-[920px] flex-col overflow-y-auto overscroll-contain rounded-2xl border border-[#d4af37]/35 bg-[#090806]/95 p-3 shadow-[0_30px_80px_-15px_rgba(212,175,55,0.45)] sm:p-5">
        {/* Top Modal Controls */}
        <div className="mb-2.5 flex items-center justify-between gap-2 px-1">
          <div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-[#fae28c]">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[#d4af37]" />
            <span className="truncate">Official Verified Ticket · Locked &amp; Immutable</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close ticket modal"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#d4af37]/35 bg-[#181510] text-[#fae28c] transition hover:bg-[#d4af37]/20"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Perforated Gold-on-Black Ticket Artwork */}
        <div
          className="relative rounded-[22px] border-[3px] border-[#d4af37] p-2 sm:rounded-[28px] sm:p-2.5"
          style={{
            background:
              'radial-gradient(ellipse at center, #46340e 0%, #251c09 55%, #0e0c0a 100%)',
          }}
        >
          <div className="relative flex flex-col rounded-[16px] border border-[#78601e] sm:rounded-[20px] md:flex-row">
            {/* Left Details Section */}
            <div className="min-w-0 flex-1 p-4 sm:p-6 md:p-7">
              <h2 className="text-[22px] font-extrabold leading-tight tracking-wide text-[#fae28c] sm:text-[32px] md:text-[36px]">
                &#9733; BLACK GOLD &#9733;
              </h2>
              <p className="mt-1 break-words text-base font-normal text-white sm:text-xl">
                {ticket.drawName}
              </p>

              <div className="mt-4 grid grid-cols-1 gap-2.5 min-[400px]:grid-cols-2 sm:mt-5 sm:gap-3.5">
                <div className="min-w-0 rounded-[12px] border border-[#78601e] bg-[#181510] px-3.5 py-2.5 sm:rounded-[14px] sm:px-4 sm:py-3">
                  <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#d4af37] sm:text-[11px]">
                    NAME
                  </p>
                  <p className="mt-0.5 truncate text-sm font-bold text-white sm:text-base md:text-lg">
                    {ticket.displayName}
                  </p>
                </div>

                <div className="min-w-0 rounded-[12px] border border-[#78601e] bg-[#181510] px-3.5 py-2.5 sm:rounded-[14px] sm:px-4 sm:py-3">
                  <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#d4af37] sm:text-[11px]">
                    PRICE
                  </p>
                  <p className="font-mono-tabular mt-0.5 truncate text-sm font-bold text-white sm:text-base md:text-lg">
                    {priceDisplay}
                  </p>
                </div>

                <div className="min-w-0 rounded-[12px] border border-[#78601e] bg-[#181510] px-3.5 py-2.5 sm:rounded-[14px] sm:px-4 sm:py-3">
                  <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#d4af37] sm:text-[11px]">
                    START DATE
                  </p>
                  <p className="mt-0.5 break-words text-[13px] font-bold leading-snug text-white sm:text-[15px]">
                    {startDateDisplay}
                  </p>
                </div>

                <div className="min-w-0 rounded-[12px] border border-[#78601e] bg-[#181510] px-3.5 py-2.5 sm:rounded-[14px] sm:px-4 sm:py-3">
                  <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#d4af37] sm:text-[11px]">
                    CLOSING DATE
                  </p>
                  <p className="mt-0.5 break-words text-[13px] font-bold leading-snug text-white sm:text-[15px]">
                    {closingDateDisplay}
                  </p>
                </div>
              </div>
            </div>

            {/* Mobile Horizontal Perforated Tear Line */}
            <div className="relative my-1 flex items-center md:hidden" aria-hidden="true">
              <span className="-ml-[11px] h-6 w-3 shrink-0 rounded-r-full border-y-[2.5px] border-r-[2.5px] border-[#d4af37] bg-[#0e0c0a]" />
              <div className="flex-1 border-t-2 border-dashed border-[#d4af37]" />
              <span className="-mr-[11px] h-6 w-3 shrink-0 rounded-l-full border-y-[2.5px] border-l-[2.5px] border-[#d4af37] bg-[#0e0c0a]" />
            </div>

            {/* Desktop Vertical Perforated Tear Line & Top/Bottom Cutout Notches */}
            <div
              className="relative my-3 hidden w-0 shrink-0 border-l-[2.5px] border-dashed border-[#d4af37] md:block"
              aria-hidden="true"
            >
              <span className="absolute -top-[42px] -left-[18px] h-[34px] w-[34px] rounded-full border-[3px] border-[#d4af37] bg-[#0e0c0a]" />
              <span className="absolute -bottom-[42px] -left-[18px] h-[34px] w-[34px] rounded-full border-[3px] border-[#d4af37] bg-[#0e0c0a]" />
            </div>

            {/* Right Solid Gold Stub Section with Ticket Number & QR Code */}
            <div className="flex shrink-0 items-center justify-center p-3.5 pt-2 sm:p-5 md:w-[255px] md:p-5 lg:w-[270px]">
              <div className="flex w-full flex-col items-center justify-center rounded-[16px] bg-[#d4af37] px-4 py-4 text-center text-[#0e0c0a] shadow-inner sm:rounded-[18px] sm:py-5">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#0e0c0a]">
                  TICKET NUMBER
                </p>
                <h3 className="font-mono-tabular mt-1 break-all text-lg font-black tracking-wide text-[#0e0c0a] sm:text-xl">
                  {ticketNumberDisplay}
                </h3>

                {/* QR Code placed directly under Ticket Number */}
                <div className="mt-2.5 rounded-xl border-2 border-[#0e0c0a]/20 bg-white p-1.5 shadow-sm">
                  {qrUrl ? (
                    <Image
                      src={qrUrl}
                      alt={`QR Code for ${ticketNumberDisplay}`}
                      width={120}
                      height={120}
                      referrerPolicy="no-referrer"
                      className="h-24 w-24 object-contain sm:h-28 sm:w-28"
                    />
                  ) : (
                    <div className="flex h-24 w-24 items-center justify-center text-[10px] font-semibold text-[#0e0c0a]/60 sm:h-28 sm:w-28">
                      QR Ready
                    </div>
                  )}
                </div>

                <p className="mt-2.5 text-[10px] font-extrabold uppercase tracking-widest text-[#0e0c0a] sm:text-[11px]">
                  ADMIT ONE ENTRY
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Full Verified Ticket Metadata Strip (Clean & Read-Only) */}
        <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl border border-[#d4af37]/25 bg-[#120f0a] px-3.5 py-3 text-[11px] sm:grid-cols-3 sm:px-4">
          <div className="min-w-0">
            <span className="block text-[10px] font-bold uppercase tracking-wider text-[#d4af37]">
              Ticket ID
            </span>
            <span className="font-mono-tabular block truncate text-[#f3f1eb]">
              {ticket.ticketId}
            </span>
          </div>
          <div className="min-w-0">
            <span className="block text-[10px] font-bold uppercase tracking-wider text-[#d4af37]">
              Draw ID &amp; Status
            </span>
            <span className="block truncate text-[#f3f1eb]">
              {ticket.drawId} · {ticket.ticketStatus} ({ticket.resultStatus})
            </span>
          </div>
          <div className="min-w-0">
            <span className="block text-[10px] font-bold uppercase tracking-wider text-[#d4af37]">
              Issued On (IST)
            </span>
            <span className="block truncate text-[#f3f1eb]">{issuedDateDisplay}</span>
          </div>
          {(ticket.orderId || ticket.paymentOrderId) && (
            <div className="min-w-0">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-[#d4af37]">
                Order ID
              </span>
              <span className="font-mono-tabular block truncate text-[#c9c5bc]">
                {ticket.orderId || ticket.paymentOrderId}
              </span>
            </div>
          )}
          {(ticket.utrNumber || ticket.paymentId || ticket.paymentRef) && (
            <div className="min-w-0">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-[#d4af37]">
                {ticket.utrNumber ? 'UTR Reference' : 'Payment Reference'}
              </span>
              <span className="font-mono-tabular block truncate text-emerald-300">
                {ticket.utrNumber || ticket.paymentId || ticket.paymentRef}
              </span>
            </div>
          )}
          <div className="col-span-2 flex items-center gap-1.5 text-[11px] text-[#a8a49c] sm:col-span-1">
            <Lock className="h-3.5 w-3.5 shrink-0 text-[#d4af37]" />
            <span className="truncate">Immutable Verified Record</span>
            <BadgeCheck className="ml-auto h-4 w-4 shrink-0 text-emerald-400" />
          </div>
        </div>

        {/* Action Buttons */}
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
          <button
            type="button"
            disabled={downloadingPng}
            onClick={() => void handleDownloadPng()}
            className="gold-cta-btn inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold disabled:opacity-70"
          >
            <ImageDown className="h-4 w-4 shrink-0" />
            <span>{downloadingPng ? 'Generating PNG...' : 'Download PNG'}</span>
          </button>

          <button
            type="button"
            onClick={() => void printTicketPdf(ticket, qrUrl, drawDates)}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[#d4af37]/50 bg-[#d4af37]/15 px-4 py-2.5 text-xs font-semibold text-[#fae28c] transition hover:bg-[#d4af37]/25"
          >
            <Printer className="h-4 w-4 shrink-0" />
            <span>Download Ticket PDF</span>
          </button>

          <button
            type="button"
            onClick={() => void downloadTicketPassHtml(ticket, qrUrl, drawDates)}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-xs font-semibold text-[#e7e2d8] transition hover:border-[#d4af37]/45"
          >
            <Download className="h-4 w-4 shrink-0" />
            <span>Save Ticket File</span>
          </button>
        </div>
      </div>
    </div>
  );
}
