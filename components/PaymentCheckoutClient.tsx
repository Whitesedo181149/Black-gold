'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { motion } from 'motion/react';
import {
  AlertCircle,
  ArrowLeft,
  BadgeCheck,
  Calendar,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  ExternalLink,
  Lock,
  Printer,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Ticket,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { usePlatform } from '@/components/PlatformProvider';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import { AuthModal } from '@/components/AuthModal';
import { downloadTicketPassHtml, printTicketPdf } from '@/components/TicketPassModal';
import { formatDrawTiming, formatTicketPrice } from '@/lib/image-compress';
import { sanitizeOrderId } from '@/lib/payment-shared';
import type { IssuedTicketWithQr, VerifyAndIssueResult } from '@/lib/server-ticket-issuer';

function readCachedCheckoutUrl(orderId: string): string | undefined {
  if (typeof window === 'undefined' || !orderId) return undefined;
  const key = `bg_payq_checkout_${orderId}`;
  try {
    const s = window.sessionStorage.getItem(key);
    if (s) return s;
  } catch {
    // ignore
  }
  try {
    const l = window.localStorage.getItem(key);
    if (l) return l;
  } catch {
    // ignore
  }
  return undefined;
}

export function PaymentCheckoutClient({ rawOrderId }: { rawOrderId: string }) {
  const orderId = sanitizeOrderId(decodeURIComponent(rawOrderId || ''));
  const {
    user,
    authReady,
    isOnline,
    isEmailVerified,
    openAuthModal,
    refreshPlatformData,
  } = usePlatform();

  const [orderInfo, setOrderInfo] = useState<VerifyAndIssueResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState('');
  const retryAttemptsRef = useRef(0);
  const approvalPollRef = useRef(0);
  const orderInfoRef = useRef<VerifyAndIssueResult | null>(null);

  useEffect(() => {
    orderInfoRef.current = orderInfo;
  }, [orderInfo]);

  const verifyOrder = useCallback(
    async (silent = false) => {
      if (!user || !isEmailVerified || !orderId || !isOnline) return;
      if (!silent) {
        setVerifying(true);
        setError('');
      }
      try {
        const token = await user.getIdToken();
        const res = await fetch('/api/payments/verify-and-issue', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ orderId, triggerSource: 'STATUS_PAGE' }),
          cache: 'no-store',
        });
        const data = (await res.json().catch(() => ({}))) as VerifyAndIssueResult;
        if (!res.ok && res.status !== 202) {
          if (!silent) setError(data.error || 'Unable to verify payment status.');
          return;
        }
        const resolvedCheckoutUrl = data.checkoutUrl || readCachedCheckoutUrl(orderId);
        setOrderInfo({ ...data, checkoutUrl: resolvedCheckoutUrl });
        if (data.issuedNow) {
          void refreshPlatformData().catch(() => {});
        }
        if (data.status === 'PAYMENT_FAILED') {
          setError(data.failureReason || 'Payment failed or expired.');
        } else if (data.error && res.status !== 202) {
          setError(data.error);
        } else {
          setError('');
        }
      } catch {
        if (!silent) setError('Network error while verifying payment with server.');
      } finally {
        setLoading(false);
        if (!silent) setVerifying(false);
      }
    },
    [isEmailVerified, isOnline, orderId, refreshPlatformData, user],
  );

  useEffect(() => {
    if (!authReady || !user || !isEmailVerified || !orderId) return;
    let cancelled = false;
    user
      .getIdToken()
      .then(async (token) => {
        if (cancelled) return;
        const res = await fetch('/api/payments/verify-and-issue', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ orderId, triggerSource: 'STATUS_PAGE' }),
          cache: 'no-store',
        });
        const data = (await res.json().catch(() => ({}))) as VerifyAndIssueResult;
        if (cancelled) return;
        if (!res.ok && res.status !== 202) {
          setError(data.error || 'Unable to load payment order.');
          setLoading(false);
          return;
        }
        const resolvedCheckoutUrl = data.checkoutUrl || readCachedCheckoutUrl(orderId);
        setOrderInfo({ ...data, checkoutUrl: resolvedCheckoutUrl });
        setLoading(false);
        if (data.issuedNow) {
          void refreshPlatformData().catch(() => {});
        }
        if (data.status === 'PAYMENT_FAILED') {
          setError(data.failureReason || 'Payment failed or expired.');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError('Unable to reach server payment verification.');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [authReady, isEmailVerified, orderId, refreshPlatformData, user]);

  // Poll every 2.5s while payment pending/processing OR 5s while waiting approval / bounded FAILED_RETRY
  const currentStatus = orderInfo?.status;
  const currentGenStatus = orderInfo?.ticketGenerationStatus;
  const currentAwaitingApproval = orderInfo?.awaitingAdminApproval;
  useEffect(() => {
    if (!user || !isEmailVerified || !orderId) return;
    const isPendingGateway =
      currentStatus === 'PAYMENT_PENDING' || currentStatus === 'PAYMENT_PROCESSING';
    const isRetryQueue =
      currentStatus === 'PAYMENT_SUCCESSFUL' && currentGenStatus === 'FAILED_RETRY';
    const isWaitingApproval =
      currentStatus === 'PAYMENT_SUCCESSFUL' &&
      !orderInfoRef.current?.ticketsIssued &&
      (Boolean(currentAwaitingApproval) || currentGenStatus === 'PENDING');
    if (!isPendingGateway && !isRetryQueue && !isWaitingApproval) return;

    const tick = () => {
      const latest = orderInfoRef.current;
      if (!latest) return;
      const stillPending =
        latest.status === 'PAYMENT_PENDING' || latest.status === 'PAYMENT_PROCESSING';
      const stillRetrying =
        latest.status === 'PAYMENT_SUCCESSFUL' &&
        latest.ticketGenerationStatus === 'FAILED_RETRY' &&
        retryAttemptsRef.current < 4;
      const stillAwaitingApproval =
        latest.status === 'PAYMENT_SUCCESSFUL' &&
        !latest.ticketsIssued &&
        (Boolean(latest.awaitingAdminApproval) || latest.ticketGenerationStatus === 'PENDING') &&
        approvalPollRef.current < 24;
      if (stillPending) {
        void verifyOrder(true);
      } else if (stillRetrying) {
        retryAttemptsRef.current += 1;
        void verifyOrder(true);
      } else if (stillAwaitingApproval) {
        approvalPollRef.current += 1;
        void verifyOrder(true);
      }
    };

    const intervalMs = isPendingGateway ? 2500 : 5000;
    const interval = setInterval(tick, intervalMs);
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    window.addEventListener('focus', tick);
    window.addEventListener('online', tick);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', tick);
      window.removeEventListener('online', tick);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [currentAwaitingApproval, currentGenStatus, currentStatus, isEmailVerified, orderId, user, verifyOrder]);

  const effectiveLoading =
    authReady && Boolean(user) && isEmailVerified && Boolean(orderId) && loading;

  const ticketsList: IssuedTicketWithQr[] = orderInfo?.tickets || [];
  const isPaidWithTickets =
    Boolean(orderInfo?.ticketsIssued) && ticketsList.length > 0;
  const isAwaitingApproval =
    orderInfo?.status === 'PAYMENT_SUCCESSFUL' &&
    !isPaidWithTickets &&
    (Boolean(orderInfo?.awaitingAdminApproval) ||
      orderInfo?.ticketGenerationStatus === 'PENDING');
  const isPaidPendingRetry =
    orderInfo?.status === 'PAYMENT_SUCCESSFUL' && !isPaidWithTickets && !isAwaitingApproval;
  const isFailed = orderInfo?.status === 'PAYMENT_FAILED';
  const isCancelled = orderInfo?.status === 'PAYMENT_CANCELLED';
  const amountLabel = formatTicketPrice(
    Number(orderInfo?.amount || 0),
    orderInfo?.currency || 'INR',
  );
  const transactionRef =
    orderInfo?.gatewayPaymentId || orderInfo?.utrNumber || orderInfo?.gatewayOrderId || orderId;
  const drawDateLabel = formatDrawTiming(
    orderInfo?.drawClosingTime || orderInfo?.drawDate || '',
  );
  const retryCheckoutHref = orderInfo?.drawId
    ? `/payment/checkout?drawId=${encodeURIComponent(orderInfo.drawId)}`
    : '/payment/checkout';

  return (
    <>
      <SiteHeader />
      <AuthModal />

      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8 sm:px-6 lg:py-12">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <Link
            href="/dashboard?tab=tickets"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#f3d27a] hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Dashboard</span>
          </Link>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-[#a8a49c]">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            <span>Server-Side PayQ Payment Verification</span>
          </span>
        </div>

        {!isOnline && (
          <div className="mb-5 flex items-start gap-2.5 rounded-2xl border border-amber-500/45 bg-amber-950/35 p-4 text-xs text-amber-200">
            <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <span>
              Your connection is offline. Reconnect so the server can verify payment status.
            </span>
          </div>
        )}

        {!orderId ? (
          <div className="gold-border-surface rounded-2xl p-8 text-center">
            <AlertCircle className="mx-auto h-10 w-10 text-red-400" />
            <h1 className="font-display mt-3 text-xl font-bold text-[#f3f1eb]">
              Invalid Payment Order ID
            </h1>
            <p className="mt-2 text-xs text-[#a8a49c]">
              No valid order reference was found in the URL.
            </p>
            <Link
              href="/dashboard"
              className="gold-cta-btn mt-5 inline-flex rounded-xl px-5 py-2.5 text-xs font-semibold"
            >
              Return to Dashboard
            </Link>
          </div>
        ) : !authReady ? (
          <div className="gold-border-surface rounded-2xl p-10 text-center text-sm text-[#a8a49c]">
            Verifying your account session...
          </div>
        ) : !user ? (
          <div className="gold-border-surface rounded-2xl p-8 text-center">
            <Lock className="mx-auto h-10 w-10 text-[#d4af37]" />
            <h1 className="font-display mt-3 text-xl font-bold text-[#f3f1eb]">
              Sign In to Verify Your Payment
            </h1>
            <p className="mt-2 text-xs text-[#a8a49c]">
              Sign in with the account that created order{' '}
              <span className="font-mono-tabular font-semibold text-[#f3d27a]">{orderId}</span> to
              verify PayQ status and access your ticket(s).
            </p>
            <button
              type="button"
              onClick={() => openAuthModal('signin')}
              className="gold-cta-btn mt-5 rounded-xl px-6 py-2.5 text-xs font-semibold"
            >
              Sign In to Account
            </button>
          </div>
        ) : !isEmailVerified ? (
          <div className="gold-border-surface rounded-2xl p-8 text-center">
            <Lock className="mx-auto h-10 w-10 text-[#d4af37]" />
            <h1 className="font-display mt-3 text-xl font-bold text-[#f3f1eb]">
              Email Verification Required
            </h1>
            <p className="mt-2 text-xs text-[#a8a49c]">
              Verify your email in Dashboard to confirm order {orderId}.
            </p>
            <Link
              href="/dashboard"
              className="gold-cta-btn mt-5 inline-flex rounded-xl px-5 py-2.5 text-xs font-semibold"
            >
              Open Dashboard
            </Link>
          </div>
        ) : effectiveLoading ? (
          <div className="gold-border-surface rounded-2xl p-10 text-center">
            <RefreshCw className="mx-auto h-8 w-8 animate-spin text-[#d4af37]" />
            <h1 className="font-display mt-4 text-lg font-bold text-[#f3f1eb]">
              Verifying Payment with PayQ Server...
            </h1>
            <p className="font-mono-tabular mt-1 text-xs text-[#a8a49c]">{orderId}</p>
          </div>
        ) : (
          <div className="gold-border-surface rounded-2xl p-5 sm:p-8 space-y-6">
            {/* Order Header */}
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-5">
              <div>
                <p className="text-xs font-medium text-[#d4af37]">BLACK GOLD Payment Verification</p>
                <h1 className="font-mono-tabular mt-1 text-lg font-bold text-[#f3f1eb] sm:text-xl">
                  {orderId}
                </h1>
                {orderInfo?.drawName && (
                  <p className="mt-1 text-xs text-[#c9c5bc]">
                    {orderInfo.drawName} · {orderInfo.quantity || 1} Ticket
                    {(orderInfo.quantity || 1) > 1 ? 's' : ''}
                  </p>
                )}
              </div>

              <div className="text-right">
                <p className="text-[11px] text-[#a8a49c]">Order Amount</p>
                <p className="font-mono-tabular text-2xl font-extrabold text-emerald-300">
                  {amountLabel}
                </p>
                <span
                  className={`mt-1.5 inline-block rounded-md px-2.5 py-0.5 text-[11px] font-bold ${
                    isPaidWithTickets || isAwaitingApproval || isPaidPendingRetry
                      ? 'border border-emerald-500/45 bg-emerald-950/50 text-emerald-300'
                      : isFailed
                        ? 'border border-red-500/45 bg-red-950/50 text-red-200'
                        : isCancelled
                          ? 'border border-zinc-500/45 bg-zinc-900 text-zinc-200'
                          : 'border border-amber-500/45 bg-amber-950/50 text-amber-200'
                  }`}
                >
                  {isPaidWithTickets
                    ? 'PAID & TICKETS ISSUED'
                    : isAwaitingApproval
                      ? 'PAYMENT VERIFIED · AWAITING APPROVAL'
                      : isPaidPendingRetry
                        ? 'PAYMENT VERIFIED'
                        : (orderInfo?.status || 'PAYMENT_PENDING').replace(/_/g, ' ')}
                </span>
              </div>
            </div>

            {/* 1. PAYMENT SUCCESSFUL + UNIQUE TICKET(S) + QR CODE */}
            {isPaidWithTickets ? (
              <motion.div
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.35 }}
                className="space-y-6"
              >
                <div className="rounded-2xl border border-emerald-500/45 bg-gradient-to-br from-emerald-950/40 via-emerald-950/20 to-black/60 p-5 sm:p-6">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                    <motion.div
                      initial={{ scale: 0.5, rotate: -12 }}
                      animate={{ scale: 1, rotate: 0 }}
                      transition={{ type: 'spring', stiffness: 260, damping: 18 }}
                      className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-emerald-400/50 bg-emerald-500/20"
                    >
                      <CheckCircle2 className="h-8 w-8 text-emerald-300" />
                    </motion.div>
                    <div className="flex-1 space-y-1">
                      <h2 className="font-display text-xl font-bold text-emerald-200">
                        Payment Successful! Your Ticket{ticketsList.length > 1 ? 's are' : ' is'} Ready
                      </h2>
                      <p className="text-xs leading-relaxed text-emerald-100/85">
                        Your payment of <span className="font-bold">{amountLabel}</span> was
                        verified directly with PayQ. Unique signed ticket(s) have been permanently
                        saved to My Tickets.
                      </p>
                    </div>
                  </div>

                  {/* Verified Transaction Metadata */}
                  <div className="mt-5 grid grid-cols-1 gap-3 border-t border-emerald-500/25 pt-4 text-xs sm:grid-cols-4">
                    <div>
                      <p className="text-[11px] text-[#a8a49c]">Draw Name</p>
                      <p className="mt-0.5 font-semibold text-[#f3f1eb]">{orderInfo?.drawName}</p>
                    </div>
                    <div>
                      <p className="text-[11px] text-[#a8a49c]">Draw Closing / Date</p>
                      <p className="mt-0.5 flex items-center gap-1 text-[#f3d27a]">
                        <Calendar className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{drawDateLabel}</span>
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-[#a8a49c]">Transaction ID / UTR</p>
                      <p className="font-mono-tabular mt-0.5 break-all font-semibold text-emerald-300">
                        {transactionRef}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-[#a8a49c]">Payment Status</p>
                      <p className="mt-0.5 inline-flex items-center gap-1 font-bold text-emerald-300">
                        <BadgeCheck className="h-3.5 w-3.5" />
                        <span>PAID &amp; VERIFIED</span>
                      </p>
                    </div>
                  </div>
                </div>

                {/* Generated Tickets + QR Codes */}
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-display text-base font-bold text-[#f3f1eb]">
                      Generated Unique Ticket{ticketsList.length > 1 ? 's' : ''} ({ticketsList.length})
                    </h3>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void printTicketPdf(ticketsList[0], ticketsList[0].qrImageDataUrl, {
                            startDate: orderInfo?.drawDate,
                            closingTime: orderInfo?.drawClosingTime,
                          })
                        }
                        className="gold-cta-btn inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
                      >
                        <Printer className="h-3.5 w-3.5" />
                        <span>Download Ticket PDF</span>
                      </button>
                      <Link
                        href="/dashboard?tab=tickets"
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[#d4af37]/40 bg-[#d4af37]/10 px-4 py-2 text-xs font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20"
                      >
                        <Ticket className="h-3.5 w-3.5" />
                        <span>View My Tickets</span>
                      </Link>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    {ticketsList.map((ticket) => (
                      <div
                        key={ticket.ticketId}
                        className="rounded-2xl border border-[#d4af37]/45 bg-gradient-to-br from-[#1b160c] via-[#111116] to-black p-4 sm:p-5 space-y-4"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-[10px] uppercase tracking-wider text-[#a8a49c]">
                              Unique Ticket Number
                            </p>
                            <p className="font-mono-tabular gold-metallic-text mt-0.5 break-all text-xl font-extrabold">
                              {ticket.ticketNumber || ticket.ticketId}
                            </p>
                            <p className="font-mono-tabular mt-0.5 truncate text-[11px] text-[#a8a49c]">
                              {ticket.ticketId}
                            </p>
                          </div>
                          {ticket.qrImageDataUrl && (
                            <div className="shrink-0 rounded-xl border border-[#d4af37]/60 bg-white p-1.5">
                              <img
                                src={ticket.qrImageDataUrl}
                                alt={`QR Code for ${ticket.ticketNumber || ticket.ticketId}`}
                                className="h-24 w-24 object-contain"
                              />
                            </div>
                          )}
                        </div>

                        <div className="grid grid-cols-2 gap-2 border-t border-white/10 pt-3 text-xs">
                          <div>
                            <p className="text-[10px] text-[#8d8980]">Draw</p>
                            <p className="truncate font-medium text-[#f3f1eb]">{ticket.drawName}</p>
                          </div>
                          <div>
                            <p className="text-[10px] text-[#8d8980]">Ticket Price</p>
                            <p className="font-mono-tabular font-semibold text-emerald-300">
                              {formatTicketPrice(ticket.ticketPrice, ticket.currency)}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              void printTicketPdf(ticket, ticket.qrImageDataUrl, {
                                startDate: orderInfo?.drawDate,
                                closingTime: orderInfo?.drawClosingTime,
                              })
                            }
                            className="gold-cta-btn inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold"
                          >
                            <Printer className="h-3.5 w-3.5" />
                            <span>Download PDF</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void downloadTicketPassHtml(ticket, ticket.qrImageDataUrl, {
                                startDate: orderInfo?.drawDate,
                                closingTime: orderInfo?.drawClosingTime,
                              })
                            }
                            className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-[#e7e2d8] hover:border-[#d4af37]/40"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>Save Pass</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </motion.div>
            ) : isAwaitingApproval ? (
              /* 2A. PAYMENT VERIFIED — AWAITING ADMIN TICKET APPROVAL */
              <div className="space-y-5">
                <div className="rounded-2xl border border-emerald-500/45 bg-gradient-to-br from-emerald-950/35 via-amber-950/20 to-black/60 p-5 sm:p-6 space-y-3">
                  <div className="flex items-start gap-3">
                    <BadgeCheck className="mt-0.5 h-7 w-7 shrink-0 text-emerald-300" />
                    <div className="space-y-1.5">
                      <h2 className="font-display text-lg font-bold text-emerald-200">
                        Payment Verified — Sent to Admin for Ticket Approval
                      </h2>
                      <p className="text-xs leading-relaxed text-emerald-100/90">
                        Your payment of <span className="font-bold">{amountLabel}</span> (Ref:{' '}
                        <span className="font-mono-tabular">{transactionRef}</span>) is verified
                        and your full details have been forwarded to the Admin Ticket Approvals desk.
                        <strong className="text-white"> Do not pay again.</strong> As soon as Admin
                        approves your order, your numbered ticket(s) will be generated and appear in{' '}
                        <strong>My Tickets</strong>.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    disabled={verifying || !isOnline}
                    onClick={() => void verifyOrder(false)}
                    className="gold-cta-btn inline-flex min-h-[44px] items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-semibold disabled:opacity-55"
                  >
                    <RefreshCw className={`h-4 w-4 ${verifying ? 'animate-spin' : ''}`} />
                    <span>{verifying ? 'Checking Approval...' : 'Check Approval Status'}</span>
                  </button>
                  <Link
                    href="/dashboard?tab=tickets"
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#d4af37]/40 bg-[#d4af37]/10 px-5 py-2.5 text-xs font-semibold text-[#f3d27a]"
                  >
                    <Ticket className="h-4 w-4" />
                    <span>Go to My Tickets</span>
                  </Link>
                </div>
              </div>
            ) : isPaidPendingRetry ? (
              /* 2B. PAYMENT SUCCEEDED — TICKET RETRY RECOVERY QUEUE */
              <div className="space-y-5">
                <div className="rounded-2xl border border-amber-500/45 bg-amber-950/30 p-5 space-y-3">
                  <div className="flex items-start gap-3">
                    <ShieldAlert className="mt-0.5 h-6 w-6 shrink-0 text-amber-400" />
                    <div className="space-y-1">
                      <h2 className="font-display text-lg font-bold text-amber-200">
                        Payment Confirmed — Finalizing Your Ticket(s)
                      </h2>
                      <p className="text-xs leading-relaxed text-amber-100/90">
                        Your payment of <span className="font-bold">{amountLabel}</span> (Ref:{' '}
                        <span className="font-mono-tabular">{transactionRef}</span>) is verified.
                        <strong className="text-white"> Do not pay again.</strong> Your ticket
                        issuance is queued for safe automatic retry and flagged for admin attention.
                      </p>
                      {orderInfo?.ticketErrorReason && (
                        <p className="font-mono-tabular pt-1 text-[11px] text-amber-300/90">
                          Details: {orderInfo.ticketErrorReason}
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    disabled={verifying || !isOnline}
                    onClick={() => void verifyOrder(false)}
                    className="gold-cta-btn inline-flex min-h-[44px] items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-semibold disabled:opacity-55"
                  >
                    <RefreshCw className={`h-4 w-4 ${verifying ? 'animate-spin' : ''}`} />
                    <span>{verifying ? 'Retrying Ticket Issue...' : 'Retry Ticket Generation'}</span>
                  </button>
                  <Link
                    href="/dashboard?tab=support"
                    className="inline-flex min-h-[44px] items-center rounded-xl border border-white/15 bg-black/50 px-5 py-2.5 text-xs font-semibold text-[#e7e2d8]"
                  >
                    Contact Support
                  </Link>
                </div>
              </div>
            ) : isCancelled ? (
              /* 3. PAYMENT CANCELLED */
              <div className="space-y-5">
                <div className="rounded-2xl border border-white/15 bg-white/5 p-5 text-xs text-[#d4d0c8]">
                  <div className="flex items-start gap-3">
                    <XCircle className="mt-0.5 h-6 w-6 shrink-0 text-amber-400" />
                    <div>
                      <h2 className="font-display text-lg font-bold text-[#f3f1eb]">
                        Payment Cancelled
                      </h2>
                      <p className="mt-1 leading-relaxed text-[#a8a49c]">
                        {orderInfo?.failureReason ||
                          'Your payment checkout was cancelled before completion. No tickets were generated and no verified charge was recorded.'}
                      </p>
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-3">
                  <Link
                    href="/dashboard?tab=draws"
                    className="gold-cta-btn inline-flex min-h-[44px] items-center rounded-xl px-5 py-2.5 text-xs font-semibold"
                  >
                    Return to Lottery Draws
                  </Link>
                  <Link
                    href={retryCheckoutHref}
                    className="inline-flex min-h-[44px] items-center rounded-xl border border-[#d4af37]/35 bg-[#d4af37]/10 px-5 py-2.5 text-xs font-semibold text-[#f3d27a]"
                  >
                    Try Checkout Again
                  </Link>
                </div>
              </div>
            ) : isFailed ? (
              /* 4. PAYMENT FAILED */
              <div className="space-y-5">
                <div className="rounded-2xl border border-red-500/40 bg-red-950/30 p-5 text-xs text-red-200">
                  <div className="flex items-start gap-3">
                    <AlertCircle className="mt-0.5 h-6 w-6 shrink-0 text-red-400" />
                    <div>
                      <h2 className="font-display text-lg font-bold text-red-100">
                        Payment Failed or Session Expired
                      </h2>
                      <p className="mt-1 leading-relaxed">
                        {orderInfo?.failureReason ||
                          error ||
                          'PayQ reported that this payment did not succeed or expired after 30 minutes.'}
                      </p>
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-3">
                  <Link
                    href={retryCheckoutHref}
                    className="gold-cta-btn inline-flex min-h-[44px] items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-semibold"
                  >
                    <CreditCard className="h-4 w-4" />
                    <span>Retry Payment</span>
                  </Link>
                  <Link
                    href="/dashboard?tab=draws"
                    className="inline-flex min-h-[44px] items-center rounded-xl border border-white/15 bg-black/50 px-5 py-2.5 text-xs font-semibold text-[#e7e2d8]"
                  >
                    Back to Draws
                  </Link>
                </div>
              </div>
            ) : (
              /* 5. PAYMENT PENDING / PROCESSING */
              <div className="space-y-5">
                <div className="rounded-xl border border-[#d4af37]/35 bg-[#d4af37]/10 p-5 text-xs text-[#f8e59d]">
                  <div className="flex items-start gap-3">
                    <Clock className="mt-0.5 h-5 w-5 shrink-0 text-[#f3d27a]" />
                    <div className="space-y-1">
                      <p className="text-sm font-bold text-[#f3d27a]">
                        Waiting for PayQ Gateway Confirmation
                      </p>
                      <p className="leading-relaxed text-[#e7dec4]">
                        If you just finished paying on PayQ, stay on this page for a few seconds—we
                        verify your payment with the backend automatically every 2.5 seconds and
                        generate your ticket(s) immediately.
                      </p>
                    </div>
                  </div>
                </div>

                {orderInfo?.checkoutUrl && (
                  <a
                    href={orderInfo.checkoutUrl}
                    className="gold-cta-btn flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold"
                  >
                    <CreditCard className="h-4 w-4" />
                    <span>Open PayQ Payment Checkout ({amountLabel})</span>
                    <ExternalLink className="h-4 w-4" />
                  </a>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="button"
                    disabled={verifying || !isOnline}
                    onClick={() => void verifyOrder(false)}
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-[#d4af37]/45 bg-[#d4af37]/10 px-4 py-2 text-xs font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${verifying ? 'animate-spin' : ''}`} />
                    <span>{verifying ? 'Verifying Payment...' : 'Verify Payment Now'}</span>
                  </button>

                  <span className="text-[11px] text-[#8d8980]">
                    Auto-verifying every 2.5 seconds · 30 min order timeout
                  </span>
                </div>
              </div>
            )}

            {error && !isFailed && (
              <div className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-950/40 px-4 py-3 text-xs text-red-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <span>{error}</span>
              </div>
            )}
          </div>
        )}
      </main>
      <SiteFooter />
    </>
  );
}
