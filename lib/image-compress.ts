'use client';

const MONTH_LABELS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export function formatTicketPrice(amount?: number, currency = 'INR'): string {
  const num = typeof amount === 'number' && !Number.isNaN(amount) ? amount : 0;
  if (num <= 0) return 'Free Entry';
  const upper = (currency || 'INR').toUpperCase();
  const symbol = upper === 'USD' ? '$' : upper === 'EUR' ? '€' : '₹';
  return `${symbol}${num.toLocaleString('en-IN')}`;
}

/**
 * Deterministic, hydration-safe date-time formatter that does not rely on
 * runtime timezone or Intl locale variations between SSR and browser.
 */
export function formatDrawTiming(value?: string): string {
  if (!value) return 'Scheduled by Admin';
  const trimmed = value.trim();
  if (!trimmed) return 'Scheduled by Admin';

  // Match YYYY-MM-DDTHH:mm or YYYY-MM-DD HH:mm
  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (m) {
    const year = m[1];
    const monthIdx = Math.max(0, Math.min(11, Number(m[2]) - 1));
    const day = Number(m[3]);
    const hh = m[4];
    const mm = m[5];
    const datePart = `${day} ${MONTH_LABELS[monthIdx]} ${year}`;
    return hh && mm ? `${datePart} · ${hh}:${mm}` : datePart;
  }
  return trimmed;
}

export async function compressImageFile(
  file: File,
  maxDimension = 256,
  quality = 0.82,
  maxLength = 90000,
  targetAspectRatio?: number,
): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please select a valid image file (PNG, JPG, or WEBP).');
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Unable to decode selected image.'));
    image.src = dataUrl;
  });

  const srcW = img.width || maxDimension;
  const srcH = img.height || maxDimension;

  let targetW: number;
  let targetH: number;
  let sx = 0;
  let sy = 0;
  let sWidth = srcW;
  let sHeight = srcH;

  if (targetAspectRatio && targetAspectRatio > 0) {
    targetW = maxDimension;
    targetH = Math.max(1, Math.round(maxDimension / targetAspectRatio));
    const srcAspect = srcW / srcH;
    if (srcAspect > targetAspectRatio) {
      sWidth = Math.round(srcH * targetAspectRatio);
      sx = Math.max(0, Math.round((srcW - sWidth) / 2));
    } else if (srcAspect < targetAspectRatio) {
      sHeight = Math.round(srcW / targetAspectRatio);
      sy = Math.max(0, Math.round((srcH - sHeight) / 2));
    }
  } else {
    const scale = Math.min(1, maxDimension / Math.max(srcW, srcH));
    targetW = Math.max(1, Math.round(srcW * scale));
    targetH = Math.max(1, Math.round(srcH * scale));
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Image processing canvas unavailable.');
  }

  ctx.fillStyle = '#09090b';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, sx, sy, sWidth, sHeight, 0, 0, targetW, targetH);

  let currentQuality = quality;
  let output = canvas.toDataURL('image/jpeg', currentQuality);
  while (output.length > maxLength && currentQuality > 0.35) {
    currentQuality = Math.max(0.35, currentQuality - 0.12);
    output = canvas.toDataURL('image/jpeg', currentQuality);
  }

  if (output.length > maxLength) {
    throw new Error('Image is still too large after compression. Choose a smaller photo.');
  }
  return output;
}
