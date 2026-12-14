'use client';

import { useEffect, useState } from 'react';
import { usePlatform } from './PlatformProvider';

export function CountdownClock({
  targetMs,
  label,
}: {
  targetMs?: number;
  label?: string;
}) {
  const { serverOffsetMs } = usePlatform();
  const [clientNowMs, setClientNowMs] = useState<number | null>(null);

  useEffect(() => {
    const syncId = setTimeout(() => {
      setClientNowMs(Date.now());
    }, 0);
    if (!targetMs) {
      return () => clearTimeout(syncId);
    }
    const id = setInterval(() => {
      setClientNowMs(Date.now());
    }, 1000);
    return () => {
      clearTimeout(syncId);
      clearInterval(id);
    };
  }, [targetMs]);

  const pad = (n: number) => String(n).padStart(2, '0');

  let formatted = '--:--:--';
  if (clientNowMs !== null && targetMs) {
    const serverNow = clientNowMs + serverOffsetMs;
    const remainingSec = Math.max(0, Math.floor((targetMs - serverNow) / 1000));
    const days = Math.floor(remainingSec / 86400);
    const hours = Math.floor((remainingSec % 86400) / 3600);
    const mins = Math.floor((remainingSec % 3600) / 60);
    const secs = remainingSec % 60;
    formatted = `${days > 0 ? `${days}d ` : ''}${pad(hours)}:${pad(mins)}:${pad(secs)}`;
  }

  return (
    <div className="flex items-center justify-between gap-3">
      {label && <span className="text-xs text-[#a8a49c]">{label}</span>}
      <span className="font-mono-tabular text-sm font-semibold text-[#f3d27a]">
        {formatted}
      </span>
    </div>
  );
}
