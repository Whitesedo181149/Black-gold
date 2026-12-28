'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  ExternalLink,
  Lock,
  Minus,
  Phone,
  Plus,
  RefreshCw,
  ShieldCheck,
  Ticket,
  User as UserIcon,
  WifiOff,
} from 'lucide-react';
import { motion } from 'motion/react';
import { usePlatform } from '@/components/PlatformProvider';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import { AuthModal } from '@/components/AuthModal';
import { downloadTicketPassHtml, printTicketPdf } from '@/components/TicketPassModal';
import { enterDemonstrationDraw, fetchUserTickets } from '@/lib/firestore-service';
import { formatDrawTiming, formatTicketPrice } from '@/lib/image-compress';
import {
  isValidIndianMobile,
  MAX_TICKETS_PER_USER_PER_DRAW,
  sanitizeIndianMobile,
} from '@/lib/payment-shared';
import type { DemonstrationDraw, TicketRecord } from '@/lib/types';

function cacheCheckoutUrl(orderId: string, checkoutUrl: string) {
  if (typeof window === 'undefined' || !orderId || !checkoutUrl) return;
  const key = `bg_payq_checkout_${orderId}`;
  try {
    window.sessionStorage.setItem(key, checkoutUrl);
  } catch {
    // ignore storage errors
  }
  try {
    window.localStorage.setItem(key, checkoutUrl);
  } catch {
    // ignore storage errors
  }
}

export function DirectPaymentCheckout({ initialDrawId }: { initialDrawId: string }) {
  const {
    user,
    authReady,
    isOnline,
    isEmailVerified,
    publicUser,
    privateProfile,
    draws,
    openAuthModal,
    refreshPlatformData,
  } = usePlatform();

  const [selectedDrawId, setSelectedDrawId] = useState(initialDrawId);
  const [quantity, setQuantity] = useState(1);
  const [mobileOverride, setMobileOverride] = useState<string | null>(null);
  const [agreedVoluntary, setAgreedVoluntary] = useState(true);
  const [userTicketsInDraw, setUserTicketsInDraw] = useState(0);
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [issuingFree, setIssuingFree] = useState(false);
  const [error, setError] = useState('');
  const [redirectInfo, setRedirectInfo] = useState<{
    orderId: string;
    checkoutUrl: string;
  } | null>(null);
  const [freeIssuedTickets, setFreeIssuedTickets] = useState<TicketRecord[]>([]);

  const idemKeyRef = useRef<string>('');

  const activeDraws = useMemo(
    () => draws.filter((d) => d.status === 'ACTIVE' && d.maxEntries - d.currentEntries > 0),
    [draws],
  );

  const selectedDraw: DemonstrationDraw | null = useMemo(() => {
    if (selectedDrawId) {
      const exact = draws.find((d) => d.drawId === selectedDrawId);
      if (exact) return exact;
    }
    return null;
  }, [draws, selectedDrawId]);

  useEffect(() => {
    if (!user?.uid || !selectedDraw?.drawId) return;
    let cancelled = false;
    fetchUserTickets(user.uid)
      .then((list) => {
        if (cancelled) return;
        setUserTicketsInDraw(list.filter((t) => t.drawId === selectedDraw.drawId).length);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedDraw?.drawId, user?.uid]);

  const savedProfileMobile = sanitizeIndianMobile(privateProfile?.mobileNumber || '');
  const customerMobileInput = mobileOverride ?? savedProfileMobile;
  const displayName = publicUser?.displayName || user?.displayName || 'Participant';

  const ticketPrice = selectedDraw
    ? typeof selectedDraw.ticketPrice === 'number'
      ? selectedDraw.ticketPrice
      : 199
    : 0;
  const currency = selectedDraw?.currency || 'INR';
  const isPaidDraw = ticketPrice > 0;

  const drawSlotsRemaining = selectedDraw
    ? Math.max(0, selectedDraw.maxEntries - selectedDraw.currentEntries)
    : 0;
  const userAllowanceLeft = Math.max(0, MAX_TICKETS_PER_USER_PER_DRAW - userTicketsInDraw);
  const maxBuyable = selectedDraw
    ? Math.max(0, Math.min(MAX_TICKETS_PER_USER_PER_DRAW, drawSlotsRemaining, userAllowanceLeft))
    : 0;
  const effectiveQty = maxBuyable > 0 ? Math.max(1, Math.min(maxBuyable, quantity)) : 1;
  const totalAmount = Math.round(ticketPrice * effectiveQty * 100) / 100;
  const unitPriceLabel = formatTicketPrice(ticketPrice, currency);
  const totalPriceLabel = formatTicketPrice(totalAmount, currency);

  const isFullyVerified =
    Boolean(user) &&
    isEmailVerified &&
    publicUser?.verifiedStatus === 'VERIFIED' &&
    Boolean(publicUser?.isAdultConfirmed);

  const handleProceedToPayment = async () => {
    setError('');
    if (!selectedDraw) {
      setError('Please select an active draw first.');
      return;
    }
    if (!isOnline) {
      setError('Internet connection is offline. Reconnect before continuing to checkout.');
      return;
    }
    if (!user || !isFullyVerified) {
      openAuthModal(user ? 'verify' : 'signin');
      return;
    }
    if (publicUser?.accountStatus === 'SUSPENDED') {
      setError('Your participant account is suspended. Please contact support.');
      return;
    }
    if (!agreedVoluntary) {
      setError('Please confirm that your draw participation is voluntary (18+).');
      return;
    }
    if (selectedDraw.status !== 'ACTIVE' || maxBuyable <= 0) {
      setError('Ticket booking is closed or you reached the 10-ticket limit for this draw.');
      return;
    }
    if (isPaidDraw && !isValidIndianMobile(customerMobileInput)) {
      setError('Enter a valid 10-digit Indian mobile number for PayQ checkout.');
      return;
    }
    if (creatingOrder || issuingFree) return;

    setCreatingOrder(true);
    try {
      const bearerToken = await user.getIdToken();
      if (!idemKeyRef.current) {
        const rand = Math.random().toString(36).slice(2, 8);
        idemKeyRef.current = `${user.uid.slice(0, 8)}_${selectedDraw.drawId.slice(0, 12)}_${effectiveQty}_${Date.now().toString(36)}_${rand}`;
      }

      const res = await fetch('/api/payments/create-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bearerToken}`,
        },
        body: JSON.stringify({
          drawId: selectedDraw.drawId,
          quantity: effectiveQty,
          customerMobile: sanitizeIndianMobile(customerMobileInput),
          displayName,
          idempotencyKey: idemKeyRef.current,
        }),
        cache: 'no-store',
      });

      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        freeEntryAuthorized?: boolean;
        orderId?: string;
        order?: { orderId: string };
        checkoutUrl?: string;
      };

      if (!res.ok) {
        idemKeyRef.current = '';
        throw new Error(data.error || 'Unable to initialize secure payment order.');
      }

      if (data.freeEntryAuthorized) {
        setIssuingFree(true);
        const result = await enterDemonstrationDraw(
          user.uid,
          selectedDraw.drawId,
          displayName,
          {
            method: 'FREE',
            ref: data.orderId || `FREE-${selectedDraw.drawId}`,
            amount: 0,
            currency,
            orderId: data.orderId,
            bearerToken,
          },
          effectiveQty,
        );
        setFreeIssuedTickets(result.tickets);
        await refreshPlatformData().catch(() => {});
        return;
      }

      if (!data.order?.orderId || !data.checkoutUrl) {
        throw new Error('Payment gateway did not return a checkout URL. Please try again.');
      }

      cacheCheckoutUrl(data.order.orderId, data.checkoutUrl);
      setRedirectInfo({
        orderId: data.order.orderId,
        checkoutUrl: data.checkoutUrl,
      });

      // Same-tab redirect so PayQ automatically returns user to /payment/[orderId]
      window.location.assign(data.checkoutUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start PayQ payment.');
    } finally {
      setCreatingOrder(false);
      setIssuingFree(false);
    }
  };

  return (
    <>
      <SiteHeader />
      <AuthModal />

      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8 sm:px-6 lg:py-12">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <Link
            href="/#draws"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#f3d27a] hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Draws</span>
          </Link>
          <span className="inline-flex items-center gap-1.5 text-xs text-[#a8a49c]">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <span>PayQ Server-Verified Payment Checkout</span>
          </span>
        </div>

        {!isOnline && (
          <div className="mb-5 flex items-start gap-2.5 rounded-2xl border border-amber-500/45 bg-amber-950/35 p-4 text-xs text-amber-200">
            <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <span>Internet connection is offline. Reconnect before proceeding to payment.</span>
          </div>
        )}

        {freeIssuedTickets.length > 0 ? (
          <motion.div
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            className="gold-border-surface rounded-2xl p-6 sm:p-8 space-y-6"
          >
            <div className="flex items-start gap-3 rounded-xl border border-emerald-500/40 bg-emerald-950/30 p-5">
              <CheckCircle2 className="mt-0.5 h-7 w-7 shrink-0 text-emerald-400" />
              <div>
                <h1 className="font-display text-xl font-bold text-emerald-200">
                  Free Draw Entry Confirmed!
                </h1>
                <p className="mt-1 text-xs text-emerald-100/85">
                  {freeIssuedTickets.length} unique ticket(s) have been issued to My Tickets.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {freeIssuedTickets.map((t) => (
                <div
                  key={t.ticketId}
                  className="rounded-xl border border-[#d4af37]/35 bg-black/50 p-4 space-y-2.5"
                >
                  <p className="text-[11px] text-[#a8a49c]">Unique Ticket Number</p>
                  <p className="font-mono-tabular text-base font-bold text-[#f3d27a]">
                    {t.ticketNumber || t.ticketId}
                  </p>
                  <p className="text-xs text-[#c9c5bc]">{t.drawName}</p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() =>
                        void printTicketPdf(t, undefined, {
                          startDate: selectedDraw?.startDate,
                          closingTime: selectedDraw?.closingTime,
                        })
                      }
                      className="gold-cta-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Download PDF</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void downloadTicketPassHtml(t, undefined, {
                          startDate: selectedDraw?.startDate,
                          closingTime: selectedDraw?.closingTime,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-[#e7e2d8] hover:border-[#d4af37]/40"
                    >
                      <span>Save Pass</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap gap-3">
              <Link
                href="/dashboard?tab=tickets"
                className="gold-cta-btn inline-flex min-h-[44px] items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-semibold"
              >
                <Ticket className="h-4 w-4" />
                <span>View My Tickets</span>
              </Link>
              <Link
                href="/dashboard?tab=draws"
                className="inline-flex min-h-[44px] items-center rounded-xl border border-[#d4af37]/35 bg-[#d4af37]/10 px-5 py-2.5 text-xs font-semibold text-[#f3d27a]"
              >
                Browse Other Draws
              </Link>
            </div>
          </motion.div>
        ) : redirectInfo ? (
          <div className="gold-border-surface rounded-2xl p-8 text-center space-y-5">
            <RefreshCw className="mx-auto h-9 w-9 animate-spin text-[#d4af37]" />
            <div>
              <h1 className="font-display text-xl font-bold text-[#f3f1eb]">
                Opening PayQ Secure Checkout...
              </h1>
              <p className="mt-2 text-xs text-[#a8a49c]">
                After completing payment, you will be automatically redirected back to BLACK GOLD to
                receive your unique verified ticket(s) and QR code.
              </p>
              <p className="font-mono-tabular mt-2 text-xs text-[#f3d27a]">
                Order ID: {redirectInfo.orderId}
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-3">
              <a
                href={redirectInfo.checkoutUrl}
                className="gold-cta-btn inline-flex min-h-[44px] items-center gap-2 rounded-xl px-6 py-2.5 text-xs font-semibold"
              >
                <CreditCard className="h-4 w-4" />
                <span>Continue to PayQ Payment Page</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
              <Link
                href={`/payment/${encodeURIComponent(redirectInfo.orderId)}`}
                className="inline-flex min-h-[44px] items-center rounded-xl border border-white/15 bg-black/50 px-5 py-2.5 text-xs font-semibold text-[#e7e2d8]"
              >
                Check Order Status
              </Link>
            </div>
          </div>
        ) : !selectedDraw ? (
          <div className="gold-border-surface rounded-2xl p-6 sm:p-8 space-y-6">
            <div>
              <p className="text-xs font-medium text-[#d4af37]">Direct Payment Checkout</p>
              <h1 className="font-display mt-1 text-2xl font-bold text-[#f3f1eb]">
                Select an Active Draw to Buy Tickets
              </h1>
              <p className="mt-1 text-xs text-[#a8a49c]">
                Choose a draw below to go directly to PayQ UPI payment checkout.
              </p>
            </div>

            {activeDraws.length === 0 ? (
              <div className="rounded-xl border border-white/10 bg-black/45 p-6 text-center text-xs text-[#a8a49c]">
                No active draws with available slots right now. Check back soon or inspect draw
                results.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {activeDraws.map((d) => (
                  <button
                    key={d.drawId}
                    type="button"
                    onClick={() => {
                      setSelectedDrawId(d.drawId);
                      setQuantity(1);
                      setError('');
                    }}
                    className="flex flex-col justify-between rounded-xl border border-[#d4af37]/35 bg-black/45 p-4 text-left transition-colors hover:border-[#d4af37] hover:bg-[#d4af37]/10"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono-tabular text-[11px] font-semibold text-[#d4af37]">
                          {d.drawId}
                        </span>
                        <span className="font-mono-tabular rounded border border-emerald-500/40 bg-emerald-950/40 px-2 py-0.5 text-xs font-bold text-emerald-300">
                          {formatTicketPrice(d.ticketPrice, d.currency)}
                        </span>
                      </div>
                      <h2 className="font-display mt-2 text-base font-bold text-[#f3f1eb]">
                        {d.name}
                      </h2>
                      <p className="mt-0.5 text-xs text-[#e6c25a]">{d.prizeTitle}</p>
                    </div>
                    <p className="mt-3 text-[11px] text-[#a8a49c]">
                      {Math.max(0, d.maxEntries - d.currentEntries)} ticket slots remaining ·
                      Closing {formatDrawTiming(d.closingTime)}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : !authReady ? (
          <div className="gold-border-surface rounded-2xl p-10 text-center text-sm text-[#a8a49c]">
            Checking your participant session...
          </div>
        ) : !isFullyVerified ? (
          <div className="gold-border-surface rounded-2xl p-8 text-center space-y-4">
            <Lock className="mx-auto h-10 w-10 text-[#d4af37]" />
            <h1 className="font-display text-xl font-bold text-[#f3f1eb]">
              {!user ? 'Sign In to Buy Draw Tickets' : 'Complete 18+ & Email Verification'}
            </h1>
            <p className="mx-auto max-w-md text-xs leading-relaxed text-[#a8a49c]">
              Verified member access is required before proceeding to PayQ payment for{' '}
              <span className="font-semibold text-[#f3d27a]">{selectedDraw.name}</span>.
            </p>
            <button
              type="button"
              onClick={() => openAuthModal(user ? 'verify' : 'signin')}
              className="gold-cta-btn inline-flex min-h-[44px] items-center justify-center rounded-xl px-6 py-2.5 text-xs font-semibold"
            >
              {user ? 'Complete Verification' : 'Sign In / Create Account'}
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Draw Details Column */}
            <div className="gold-border-surface overflow-hidden rounded-2xl lg:col-span-5">
              <div className="relative aspect-video w-full bg-[#121216]">
                <img
                  src={selectedDraw.prizeImageUrl}
                  alt={selectedDraw.prizeTitle}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-[#09090b] via-black/25 to-transparent" />
                <span className="font-mono-tabular absolute top-3 right-3 rounded-lg border border-[#d4af37]/50 bg-black/80 px-2.5 py-1 text-xs font-bold text-[#f3d27a]">
                  {unitPriceLabel}
                </span>
              </div>
              <div className="p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono-tabular text-[11px] font-semibold text-[#d4af37]">
                    {selectedDraw.drawId}
                  </span>
                  {activeDraws.length > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedDrawId('');
                        setError('');
                      }}
                      className="text-[11px] font-semibold text-[#f3d27a] hover:underline"
                    >
                      Change Draw
                    </button>
                  )}
                </div>
                <h1 className="font-display text-xl font-bold text-[#f3f1eb]">
                  {selectedDraw.name}
                </h1>
                <p className="text-xs font-semibold text-[#e6c25a]">{selectedDraw.prizeTitle}</p>
                <p className="text-xs leading-relaxed text-[#a8a49c]">
                  {selectedDraw.prizeDescription}
                </p>

                <div className="space-y-1.5 rounded-xl border border-white/10 bg-black/45 p-3 text-[11px] text-[#c9c5bc]">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1 text-[#8d8980]">
                      <Calendar className="h-3.5 w-3.5 text-[#d4af37]" />
                      Closing Time:
                    </span>
                    <span>{formatDrawTiming(selectedDraw.closingTime)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1 text-[#8d8980]">
                      <Clock className="h-3.5 w-3.5 text-[#d4af37]" />
                      Final Result:
                    </span>
                    <span>{formatDrawTiming(selectedDraw.finalResultTime)}</span>
                  </div>
                  <div className="flex items-center justify-between border-t border-white/10 pt-1.5">
                    <span className="flex items-center gap-1 text-[#8d8980]">
                      <UserIcon className="h-3.5 w-3.5 text-[#d4af37]" />
                      Participant:
                    </span>
                    <span className="font-medium text-[#f3f1eb]">{displayName}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Direct Payment Form Column */}
            <div className="gold-border-surface rounded-2xl p-5 sm:p-7 lg:col-span-7 space-y-5">
              <div>
                <p className="text-xs font-medium text-[#d4af37]">Step 1 · Ticket Order</p>
                <h2 className="font-display mt-1 text-xl font-bold text-[#f3f1eb]">
                  {isPaidDraw ? 'Confirm Quantity & Proceed to PayQ' : 'Confirm Free Draw Entry'}
                </h2>
                <p className="mt-1 text-xs text-[#a8a49c]">
                  After payment completes, PayQ automatically redirects you back to BLACK GOLD where
                  your unique verified ticket(s) and QR code appear immediately.
                </p>
              </div>

              {maxBuyable > 0 && selectedDraw.status === 'ACTIVE' ? (
                <>
                  <div className="space-y-3 rounded-xl border border-white/10 bg-black/45 p-4">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#f3f1eb]">
                        Select Quantity (1–10 tickets per user)
                      </span>
                      <span className="font-mono-tabular text-[#a8a49c]">
                        {userTicketsInDraw}/10 owned · {maxBuyable} allowed
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={creatingOrder || effectiveQty <= 1}
                          onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                          aria-label="Decrease ticket quantity"
                          className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/15 bg-black/60 text-[#f3f1eb] hover:border-[#d4af37] disabled:opacity-40"
                        >
                          <Minus className="h-4 w-4" />
                        </button>
                        <span className="font-mono-tabular min-w-[3rem] text-center text-lg font-extrabold text-[#f3d27a]">
                          {effectiveQty}
                        </span>
                        <button
                          type="button"
                          disabled={creatingOrder || effectiveQty >= maxBuyable}
                          onClick={() => setQuantity((q) => Math.min(maxBuyable, q + 1))}
                          aria-label="Increase ticket quantity"
                          className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/15 bg-black/60 text-[#f3f1eb] hover:border-[#d4af37] disabled:opacity-40"
                        >
                          <Plus className="h-4 w-4" />
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {[1, 2, 5, 10].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            disabled={creatingOrder || preset > maxBuyable}
                            onClick={() => setQuantity(preset)}
                            className={`rounded-lg border px-2.5 py-1.5 font-mono-tabular text-xs font-bold transition-colors disabled:opacity-30 ${
                              effectiveQty === preset
                                ? 'border-[#d4af37] bg-[#d4af37]/20 text-[#f3d27a]'
                                : 'border-white/15 bg-black/50 text-[#c9c5bc] hover:border-[#d4af37]/50'
                            }`}
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-between border-t border-white/10 pt-3 text-xs">
                      <span className="text-[#a8a49c]">
                        Payable Total ({effectiveQty} × {unitPriceLabel})
                      </span>
                      <span className="font-mono-tabular text-lg font-extrabold text-emerald-300">
                        {totalPriceLabel}
                      </span>
                    </div>
                  </div>

                  {isPaidDraw && (
                    <div className="space-y-1.5 rounded-xl border border-white/10 bg-black/45 p-4">
                      <label className="flex items-center gap-1.5 text-xs font-semibold text-[#f3d27a]">
                        <Phone className="h-3.5 w-3.5" />
                        <span>10-Digit Mobile Number for PayQ UPI</span>
                      </label>
                      <div className="flex items-center overflow-hidden rounded-xl border border-white/15 bg-black/60 focus-within:border-[#d4af37]">
                        <span className="border-r border-white/10 px-3 py-2.5 font-mono-tabular text-xs text-[#a8a49c]">
                          +91
                        </span>
                        <input
                          type="tel"
                          inputMode="numeric"
                          maxLength={14}
                          value={customerMobileInput}
                          onChange={(e) => setMobileOverride(e.target.value)}
                          placeholder="e.g. 9876543210"
                          className="font-mono-tabular w-full bg-transparent px-3 py-2.5 text-sm text-[#f3f1eb] placeholder:text-zinc-500 focus:outline-none"
                        />
                      </div>
                    </div>
                  )}

                  <label className="flex items-start gap-2.5 rounded-xl border border-[#d4af37]/25 bg-[#d4af37]/5 p-3 text-xs text-[#d4d0c8]">
                    <input
                      type="checkbox"
                      checked={agreedVoluntary}
                      onChange={(e) => setAgreedVoluntary(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-[#d4af37]"
                    />
                    <span>
                      I confirm I am 18+ and ordering {effectiveQty} ticket
                      {effectiveQty > 1 ? 's' : ''} voluntarily at my own choice with zero
                      compulsion.
                    </span>
                  </label>

                  {error && (
                    <div className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-950/40 px-3.5 py-2.5 text-xs text-red-200">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                      <span>{error}</span>
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={creatingOrder || issuingFree || !isOnline || !agreedVoluntary}
                    onClick={() => void handleProceedToPayment()}
                    className="gold-cta-btn flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold disabled:opacity-55"
                  >
                    <CreditCard className="h-4 w-4" />
                    <span>
                      {creatingOrder
                        ? 'Connecting to PayQ Gateway...'
                        : issuingFree
                          ? 'Confirming Free Entry...'
                          : isPaidDraw
                            ? `Pay ${totalPriceLabel} · Go to PayQ Checkout`
                            : `Confirm Free Entry (${effectiveQty} Ticket${effectiveQty > 1 ? 's' : ''})`}
                    </span>
                  </button>
                </>
              ) : (
                <div className="rounded-xl border border-red-500/35 bg-red-950/35 p-4 text-xs text-red-200">
                  <div className="flex items-center gap-2 font-semibold">
                    <Lock className="h-4 w-4 shrink-0" />
                    <span>
                      {userAllowanceLeft <= 0
                        ? 'You already hold the maximum 10 tickets for this draw.'
                        : 'Ticket booking is closed or draw capacity is currently full.'}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </main>
      <SiteFooter />
    </>
  );
}
