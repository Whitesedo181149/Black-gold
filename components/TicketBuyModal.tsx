'use client';

import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  CreditCard,
  Lock,
  Minus,
  Plus,
  ShieldCheck,
  Smartphone,
  Ticket,
  Wallet,
  X,
} from 'lucide-react';
import { usePlatform } from '@/components/PlatformProvider';
import { enterDemonstrationDraw, fetchUserTickets } from '@/lib/firestore-service';
import { formatDrawTiming, formatTicketPrice } from '@/lib/image-compress';
import type { DemonstrationDraw, TicketRecord } from '@/lib/types';

interface RazorpayHandlerResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill?: {
    name?: string;
    email?: string;
    contact?: string;
  };
  notes?: Record<string, string>;
  theme?: { color?: string };
  modal?: {
    ondismiss?: () => void;
  };
  handler: (response: RazorpayHandlerResponse) => void;
}

interface RazorpayInstance {
  open: () => void;
  on: (event: string, cb: (resp: { error?: { description?: string } }) => void) => void;
}

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => RazorpayInstance;
  }
}

let razorpayScriptPromise: Promise<boolean> | null = null;

function loadRazorpayCheckoutScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);
  if (razorpayScriptPromise) return razorpayScriptPromise;

  razorpayScriptPromise = new Promise<boolean>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]',
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean(window.Razorpay)), { once: true });
      existing.addEventListener(
        'error',
        () => {
          razorpayScriptPromise = null;
          resolve(false);
        },
        { once: true },
      );
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => {
      razorpayScriptPromise = null;
      resolve(false);
    };
    document.body.appendChild(script);
  });

  return razorpayScriptPromise;
}

const MAX_TICKETS_PER_USER_PER_DRAW = 10;

export function TicketBuyModal({
  draw,
  uid,
  displayName,
  existingDrawTicketCount,
  onClose,
  onPurchased,
}: {
  draw: DemonstrationDraw | null;
  uid: string | null;
  displayName: string;
  existingDrawTicketCount?: number;
  onClose: () => void;
  onPurchased: (
    ticket: TicketRecord,
    drawClosedAutomatically: boolean,
    allTickets?: TicketRecord[],
  ) => void;
}) {
  const { user, privateProfile, settings } = usePlatform();
  const [agreedVoluntary, setAgreedVoluntary] = useState(true);
  const [quantity, setQuantity] = useState(1);
  const [fetchedExistingCount, setFetchedExistingCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusLabel, setStatusLabel] = useState('');
  const [error, setError] = useState('');
  const [gatewayState, setGatewayState] = useState<{
    checked: boolean;
    configured: boolean;
    mode: 'live' | 'test' | 'unconfigured';
  }>({ checked: false, configured: false, mode: 'unconfigured' });

  useEffect(() => {
    if (!draw || !uid) return;
    let cancelled = false;
    fetch('/api/razorpay/create-order', { cache: 'no-store' })
      .then((res) => res.json())
      .then((data: { configured?: boolean; mode?: 'live' | 'test' | 'unconfigured' }) => {
        if (cancelled) return;
        setGatewayState({
          checked: true,
          configured: Boolean(data.configured),
          mode: data.mode || 'unconfigured',
        });
      })
      .catch(() => {
        if (cancelled) return;
        setGatewayState({ checked: true, configured: false, mode: 'unconfigured' });
      });

    fetchUserTickets(uid)
      .then((tickets) => {
        if (cancelled) return;
        const count = tickets.filter((t) => t.drawId === draw.drawId).length;
        setFetchedExistingCount(count);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [draw, uid]);

  if (!draw || !uid) return null;

  const existingCount = Math.max(
    existingDrawTicketCount ?? 0,
    fetchedExistingCount ?? 0,
  );
  const drawSlotsRemaining = Math.max(0, draw.maxEntries - draw.currentEntries);
  const userAllowanceLeft = Math.max(0, MAX_TICKETS_PER_USER_PER_DRAW - existingCount);
  const maxPurchasableNow = Math.max(0, Math.min(userAllowanceLeft, drawSlotsRemaining));
  const effectiveQuantity = maxPurchasableNow > 0 ? Math.min(quantity, maxPurchasableNow) : 0;

  const ticketPrice = typeof draw.ticketPrice === 'number' ? draw.ticketPrice : 199;
  const currency = draw.currency || 'INR';
  const unitPriceLabel = formatTicketPrice(ticketPrice, currency);
  const totalAmount = ticketPrice * Math.max(1, effectiveQuantity);
  const totalPriceLabel = formatTicketPrice(totalAmount, currency);

  const handleConfirmPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setStatusLabel('');

    if (userAllowanceLeft <= 0) {
      setError('Maximum limit reached: A user can purchase up to 10 tickets per draw.');
      return;
    }
    if (effectiveQuantity < 1 || effectiveQuantity > maxPurchasableNow) {
      setError(
        `You can purchase between 1 and ${maxPurchasableNow} ticket(s) for this draw (maximum 10 per user).`,
      );
      return;
    }
    if (!agreedVoluntary) {
      setError('Please confirm voluntary 18+ participation and non-refundable terms first.');
      return;
    }

    setBusy(true);
    try {
      // Free entry draws skip Razorpay checkout cleanly
      if (ticketPrice <= 0) {
        setStatusLabel(
          effectiveQuantity > 1
            ? `Generating ${effectiveQuantity} free tickets...`
            : 'Generating your free ticket...',
        );
        const outcome = await enterDemonstrationDraw(
          uid,
          draw.drawId,
          displayName,
          {
            method: 'FREE',
            ref: `FREE-${Date.now().toString(36).toUpperCase()}`,
            amount: 0,
            currency,
          },
          effectiveQuantity,
        );
        onPurchased(outcome.ticket, outcome.drawClosedAutomatically, outcome.tickets);
        setBusy(false);
        return;
      }

      if (!user) {
        throw new Error('Please sign in with your verified account before completing payment.');
      }

      setStatusLabel('Loading Razorpay checkout...');
      const [scriptLoaded, idToken] = await Promise.all([
        loadRazorpayCheckoutScript(),
        user.getIdToken(),
      ]);

      if (!scriptLoaded || !window.Razorpay) {
        throw new Error('Unable to load Razorpay Checkout. Please check your connection.');
      }

      setStatusLabel('Creating secure Razorpay order...');
      const orderRes = await fetch('/api/razorpay/create-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ drawId: draw.drawId, quantity: effectiveQuantity }),
      });

      const orderData = (await orderRes.json()) as {
        freeEntry?: boolean;
        keyId?: string;
        orderId?: string;
        amount?: number;
        currency?: string;
        quantity?: number;
        error?: string;
      };

      if (!orderRes.ok) {
        throw new Error(orderData.error || 'Unable to create Razorpay payment order.');
      }

      const verifiedQty = orderData.quantity || effectiveQuantity;

      if (orderData.freeEntry) {
        const outcome = await enterDemonstrationDraw(
          uid,
          draw.drawId,
          displayName,
          {
            method: 'FREE',
            ref: `FREE-${Date.now().toString(36).toUpperCase()}`,
            amount: 0,
            currency,
          },
          verifiedQty,
        );
        onPurchased(outcome.ticket, outcome.drawClosedAutomatically, outcome.tickets);
        setBusy(false);
        return;
      }

      if (!orderData.keyId || !orderData.orderId || !orderData.amount) {
        throw new Error('Incomplete Razorpay order response from server.');
      }

      const razorpay = new window.Razorpay({
        key: orderData.keyId,
        amount: orderData.amount,
        currency: orderData.currency || currency,
        name: settings.siteName || 'BLACK GOLD',
        description: `${draw.name} · ${verifiedQty} Ticket${verifiedQty > 1 ? 's' : ''}`,
        order_id: orderData.orderId,
        prefill: {
          name: displayName,
          email: privateProfile?.email || user.email || '',
          contact: privateProfile?.mobileNumber || '',
        },
        notes: {
          drawId: draw.drawId,
          uid,
          quantity: String(verifiedQty),
        },
        theme: {
          color: '#d4af37',
        },
        modal: {
          ondismiss: () => {
            setBusy(false);
            setStatusLabel('');
          },
        },
        handler: async (rzpResponse: RazorpayHandlerResponse) => {
          setBusy(true);
          setStatusLabel('Verifying Razorpay payment signature...');
          try {
            const freshToken = await user.getIdToken();
            const verifyRes = await fetch('/api/razorpay/verify-payment', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${freshToken}`,
              },
              body: JSON.stringify({
                drawId: draw.drawId,
                razorpay_order_id: rzpResponse.razorpay_order_id,
                razorpay_payment_id: rzpResponse.razorpay_payment_id,
                razorpay_signature: rzpResponse.razorpay_signature,
              }),
            });

            const verifyData = (await verifyRes.json()) as {
              verified?: boolean;
              orderId?: string;
              paymentId?: string;
              method?: string;
              quantity?: number;
              amountPaid?: number;
              error?: string;
            };

            if (!verifyRes.ok || !verifyData.verified || !verifyData.paymentId) {
              throw new Error(
                verifyData.error || 'Razorpay payment verification failed on the server.',
              );
            }

            const confirmedQty = verifyData.quantity || verifiedQty;
            setStatusLabel(
              confirmedQty > 1
                ? `Issuing ${confirmedQty} verified tickets...`
                : 'Issuing your verified ticket...',
            );
            const outcome = await enterDemonstrationDraw(
              uid,
              draw.drawId,
              displayName,
              {
                method: verifyData.method || 'RAZORPAY',
                ref: verifyData.paymentId,
                amount: verifyData.amountPaid ?? ticketPrice * confirmedQty,
                currency,
                razorpayOrderId: verifyData.orderId || rzpResponse.razorpay_order_id,
                razorpayPaymentId: verifyData.paymentId,
              },
              confirmedQty,
            );
            setStatusLabel('');
            onPurchased(outcome.ticket, outcome.drawClosedAutomatically, outcome.tickets);
          } catch (verifyErr) {
            setError(
              verifyErr instanceof Error
                ? verifyErr.message
                : 'Payment was received but ticket verification failed. Contact support with your payment ID.',
            );
          } finally {
            setBusy(false);
            setStatusLabel('');
          }
        },
      });

      razorpay.on('payment.failed', (failure) => {
        setBusy(false);
        setStatusLabel('');
        setError(failure.error?.description || 'Razorpay payment failed or was cancelled.');
      });

      setStatusLabel('Complete payment in the Razorpay window...');
      razorpay.open();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start Razorpay checkout.');
      setBusy(false);
      setStatusLabel('');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/80 p-2.5 backdrop-blur-md sm:items-center sm:p-4">
      <div className="gold-border-surface relative my-auto max-h-[92dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-2xl p-5 shadow-2xl sm:p-7">
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          aria-label="Close ticket checkout"
          className="absolute right-3.5 top-3.5 flex h-10 w-10 items-center justify-center rounded-lg text-[#a8a49c] hover:bg-white/5 hover:text-white disabled:opacity-40"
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
            <h2 className="font-display truncate text-lg font-bold text-[#f3f1eb] sm:text-xl">
              {draw.name}
            </h2>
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
              <p className="text-[11px] text-[#a8a49c]">Price per Ticket</p>
              <p className="font-mono-tabular gold-metallic-text text-lg font-bold sm:text-xl">
                {unitPriceLabel}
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

        {/* Quantity Selector (Strict 10 Tickets Max Per User Per Draw) */}
        <div className="mt-4 rounded-xl border border-white/15 bg-black/45 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-[#f3f1eb]">Select Ticket Quantity</p>
              <p className="mt-0.5 text-[11px] text-[#a8a49c]">
                Owned in this draw:{' '}
                <span className="font-mono-tabular font-semibold text-[#f3d27a]">
                  {existingCount} / {MAX_TICKETS_PER_USER_PER_DRAW}
                </span>{' '}
                (max 10 per user)
              </p>
            </div>

            {maxPurchasableNow > 0 ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy || effectiveQuantity <= 1}
                  onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  aria-label="Decrease ticket quantity"
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/15 bg-black/60 text-[#f3f1eb] hover:border-[#d4af37] disabled:opacity-40"
                >
                  <Minus className="h-4 w-4" />
                </button>
                <span className="font-mono-tabular min-w-[2.25rem] text-center text-base font-bold text-[#f3d27a]">
                  {effectiveQuantity}
                </span>
                <button
                  type="button"
                  disabled={busy || effectiveQuantity >= maxPurchasableNow}
                  onClick={() => setQuantity((q) => Math.min(maxPurchasableNow, q + 1))}
                  aria-label="Increase ticket quantity"
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/15 bg-black/60 text-[#f3f1eb] hover:border-[#d4af37] disabled:opacity-40"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <span className="rounded-lg border border-amber-500/40 bg-amber-950/40 px-2.5 py-1 text-[11px] font-semibold text-amber-200">
                {userAllowanceLeft <= 0 ? '10/10 Limit Reached' : 'Draw Closed'}
              </span>
            )}
          </div>

          {maxPurchasableNow > 1 && (
            <div className="mt-2.5 flex items-center justify-between border-t border-white/10 pt-2.5 text-xs">
              <span className="text-[#a8a49c]">
                Total ({effectiveQuantity} &times; {unitPriceLabel})
              </span>
              <span className="font-mono-tabular text-sm font-bold text-[#f3d27a]">
                {totalPriceLabel}
              </span>
            </div>
          )}
        </div>

        {error && (
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-950/40 px-3.5 py-2.5 text-xs text-red-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleConfirmPurchase} className="mt-4 space-y-4 sm:mt-5">
          {ticketPrice > 0 && (
            <div className="rounded-xl border border-[#d4af37]/30 bg-black/45 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#f3d27a]">
                  <Lock className="h-3.5 w-3.5 shrink-0" />
                  <span>Powered by Razorpay Secure Checkout</span>
                </div>
                {gatewayState.checked && (
                  <span
                    className={`rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                      gatewayState.configured
                        ? 'border border-emerald-500/40 bg-emerald-950/40 text-emerald-300'
                        : 'border border-amber-500/40 bg-amber-950/40 text-amber-200'
                    }`}
                  >
                    {gatewayState.configured
                      ? gatewayState.mode === 'live'
                        ? 'Live Ready'
                        : 'Test Ready'
                      : 'Keys Required'}
                  </span>
                )}
              </div>

              <div className="mt-3 grid grid-cols-4 gap-2 text-[11px] text-[#c9c5bc]">
                <div className="flex flex-col items-center justify-center gap-1 rounded-lg border border-white/10 bg-black/40 py-2">
                  <Smartphone className="h-3.5 w-3.5 text-[#d4af37]" />
                  <span>UPI</span>
                </div>
                <div className="flex flex-col items-center justify-center gap-1 rounded-lg border border-white/10 bg-black/40 py-2">
                  <CreditCard className="h-3.5 w-3.5 text-[#d4af37]" />
                  <span>Cards</span>
                </div>
                <div className="flex flex-col items-center justify-center gap-1 rounded-lg border border-white/10 bg-black/40 py-2">
                  <ShieldCheck className="h-3.5 w-3.5 text-[#d4af37]" />
                  <span>NetBank</span>
                </div>
                <div className="flex flex-col items-center justify-center gap-1 rounded-lg border border-white/10 bg-black/40 py-2">
                  <Wallet className="h-3.5 w-3.5 text-[#d4af37]" />
                  <span>Wallets</span>
                </div>
              </div>

              {gatewayState.checked && !gatewayState.configured && (
                <p className="mt-3 text-[11px] leading-relaxed text-amber-200">
                  Razorpay API keys are not configured yet. Add{' '}
                  <span className="font-mono-tabular font-semibold">RAZORPAY_KEY_ID</span> and{' '}
                  <span className="font-mono-tabular font-semibold">RAZORPAY_KEY_SECRET</span> in
                  AI Studio Settings &rarr; Secrets to accept payments.
                </p>
              )}
            </div>
          )}

          <div className="rounded-xl border border-amber-500/35 bg-amber-950/30 px-3.5 py-2.5 text-xs leading-relaxed text-amber-100">
            <p className="font-semibold text-[#f3d27a]">Non-Refundable Payment Policy</p>
            <p className="mt-0.5 text-amber-100/90">
              Once payment is completed, the amount will NOT be returned or refunded under any
              circumstances.
            </p>
          </div>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-white/10 bg-black/40 p-3 text-xs text-[#c9c5bc]">
            <input
              type="checkbox"
              checked={agreedVoluntary}
              onChange={(e) => setAgreedVoluntary(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[#d4af37]"
            />
            <span>
              I confirm I am 18+ years old, participating voluntarily with zero compulsion, and I
              agree to the{' '}
              <a
                href="/terms"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#f3d27a] underline"
              >
                Terms &amp; Conditions
              </a>{' '}
              that once payment is made it will not be returned or refunded.
            </span>
          </label>

          <button
            type="submit"
            disabled={
              busy ||
              maxPurchasableNow <= 0 ||
              (ticketPrice > 0 && gatewayState.checked && !gatewayState.configured)
            }
            className="gold-cta-btn flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold disabled:opacity-60"
          >
            <Ticket className="h-4 w-4" />
            <span>
              {busy
                ? statusLabel || 'Processing Razorpay Payment...'
                : maxPurchasableNow <= 0
                  ? userAllowanceLeft <= 0
                    ? 'Maximum 10 Tickets Reached for This Draw'
                    : 'Draw Capacity Reached'
                  : ticketPrice > 0
                    ? `Pay ${totalPriceLabel} (${effectiveQuantity} Ticket${effectiveQuantity > 1 ? 's' : ''}) with Razorpay`
                    : `Confirm & Generate ${effectiveQuantity} Ticket${effectiveQuantity > 1 ? 's' : ''}`}
            </span>
          </button>
        </form>
      </div>
    </div>
  );
}
