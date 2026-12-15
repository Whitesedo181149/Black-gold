'use client';

import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  CreditCard,
  ShieldCheck,
  Smartphone,
  Ticket,
  Wallet,
  X,
} from 'lucide-react';
import { enterDemonstrationDraw } from '@/lib/firestore-service';
import { formatDrawTiming, formatTicketPrice } from '@/lib/image-compress';
import type { DemonstrationDraw, TicketRecord } from '@/lib/types';

type PaymentMethod = 'UPI' | 'CARD' | 'NETBANKING' | 'WALLET';

export function TicketBuyModal({
  draw,
  uid,
  displayName,
  onClose,
  onPurchased,
}: {
  draw: DemonstrationDraw | null;
  uid: string | null;
  displayName: string;
  onClose: () => void;
  onPurchased: (ticket: TicketRecord, drawClosedAutomatically: boolean) => void;
}) {
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('UPI');
  const [paymentRefInput, setPaymentRefInput] = useState('');
  const [agreedVoluntary, setAgreedVoluntary] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!draw || !uid) return null;

  const ticketPrice = typeof draw.ticketPrice === 'number' ? draw.ticketPrice : 199;
  const currency = draw.currency || 'INR';
  const priceLabel = formatTicketPrice(ticketPrice, currency);

  const handleConfirmPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!agreedVoluntary) {
      setError('Please confirm voluntary 18+ participation before generating your ticket.');
      return;
    }

    setBusy(true);
    try {
      const refCode =
        paymentRefInput.trim() ||
        `${paymentMethod}-${Date.now().toString(36).toUpperCase()}`;
      const outcome = await enterDemonstrationDraw(uid, draw.drawId, displayName, {
        method: paymentMethod,
        ref: refCode,
        amount: ticketPrice,
        currency,
      });
      setPaymentRefInput('');
      onPurchased(outcome.ticket, outcome.drawClosedAutomatically);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete ticket payment.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/80 p-2.5 backdrop-blur-md sm:items-center sm:p-4">
      <div className="gold-border-surface relative my-auto max-h-[92dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-2xl p-5 shadow-2xl sm:p-7">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close ticket checkout"
          className="absolute right-3.5 top-3.5 flex h-10 w-10 items-center justify-center rounded-lg text-[#a8a49c] hover:bg-white/5 hover:text-white"
        >
          <X className="h-5 w-5" />
        </button>

        <div className="flex items-center gap-3 pr-9">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#d4af37]/50 bg-[#d4af37]/15 sm:h-11 sm:w-11">
            <Ticket className="h-5 w-5 text-[#f3d27a]" />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#e6c25a]">
              Official Ticket Checkout
            </p>
            <h2 className="font-display truncate text-lg font-bold text-[#f3f1eb] sm:text-xl">{draw.name}</h2>
          </div>
        </div>

        {/* Summary Card */}
        <div className="mt-4 rounded-xl border border-[#d4af37]/30 bg-black/55 p-3.5 sm:mt-5 sm:p-4">
          <div className="flex items-center justify-between gap-4 border-b border-white/10 pb-3">
            <div className="min-w-0">
              <p className="text-[11px] text-[#a8a49c]">Winning Prize Reward</p>
              <p className="truncate text-sm font-semibold text-[#f3f1eb]">{draw.prizeTitle}</p>
            </div>
            <div className="shrink-0 text-right">
              <p className="text-[11px] text-[#a8a49c]">Ticket Price</p>
              <p className="font-mono-tabular gold-metallic-text text-lg font-bold sm:text-xl">
                {priceLabel}
              </p>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-2 text-xs text-[#c9c5bc] sm:grid-cols-2">
            <div className="flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5 shrink-0 text-[#d4af37]" />
              <span>Closing: {formatDrawTiming(draw.closingTime)}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#d4af37]" />
              <span>Final Result: {formatDrawTiming(draw.finalResultTime)}</span>
            </div>
          </div>
        </div>

        {error && (
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-950/40 px-3.5 py-2.5 text-xs text-red-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleConfirmPurchase} className="mt-4 space-y-4 sm:mt-5">
          {ticketPrice > 0 && (
            <>
              <div>
                <p className="text-xs font-medium text-[#d4d0c8]">Select Payment Method</p>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {(
                    [
                      { id: 'UPI', label: 'UPI', icon: Smartphone },
                      { id: 'CARD', label: 'Card', icon: CreditCard },
                      { id: 'NETBANKING', label: 'NetBank', icon: ShieldCheck },
                      { id: 'WALLET', label: 'Wallet', icon: Wallet },
                    ] as const
                  ).map((item) => {
                    const Icon = item.icon;
                    const active = paymentMethod === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setPaymentMethod(item.id)}
                        className={`flex min-h-[48px] flex-col items-center justify-center gap-1 rounded-xl border px-3 py-2.5 text-xs font-semibold transition-colors ${
                          active
                            ? 'border-[#d4af37] bg-[#d4af37]/15 text-[#f3d27a]'
                            : 'border-white/10 bg-black/40 text-[#a8a49c] hover:text-white'
                        }`}
                      >
                        <Icon className="h-4 w-4" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#d4d0c8]">
                  UPI ID / Payment Reference (Optional)
                </label>
                <input
                  type="text"
                  value={paymentRefInput}
                  onChange={(e) => setPaymentRefInput(e.target.value)}
                  placeholder={
                    paymentMethod === 'UPI'
                      ? 'yourname@upi or UTR number'
                      : 'Transaction reference ID'
                  }
                  className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                />
              </div>
            </>
          )}

          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-white/10 bg-black/40 p-3 text-xs text-[#c9c5bc]">
            <input
              type="checkbox"
              checked={agreedVoluntary}
              onChange={(e) => setAgreedVoluntary(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[#d4af37]"
            />
            <span>
              I confirm I am 18+ years old and purchasing this ticket voluntarily at my own
              thought, understanding, and choice with zero compulsion.
            </span>
          </label>

          <button
            type="submit"
            disabled={busy}
            className="gold-cta-btn flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold disabled:opacity-60"
          >
            <Ticket className="h-4 w-4" />
            <span>
              {busy
                ? 'Processing Payment & Generating Ticket...'
                : ticketPrice > 0
                  ? `Pay ${priceLabel} & Generate Ticket`
                  : 'Confirm & Generate Ticket'}
            </span>
          </button>
        </form>
      </div>
    </div>
  );
}
