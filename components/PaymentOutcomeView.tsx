'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, ArrowLeft, CreditCard, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import { usePlatform } from '@/components/PlatformProvider';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import { AuthModal } from '@/components/AuthModal';
import { sanitizeOrderId } from '@/lib/payment-shared';
import type { VerifyAndIssueResult } from '@/lib/server-ticket-issuer';

export function PaymentOutcomeView({
  mode,
  rawOrderId,
  rawDrawId,
  rawReason,
}: {
  mode: 'failed' | 'cancelled';
  rawOrderId?: string;
  rawDrawId?: string;
  rawReason?: string;
}) {
  const router = useRouter();
  const { user, authReady, isEmailVerified } = usePlatform();
  const orderId = sanitizeOrderId(rawOrderId || '');
  const [settledOrderId, setSettledOrderId] = useState<string>('');
  const [verifiedData, setVerifiedData] = useState<VerifyAndIssueResult | null>(null);

  // Never trust frontend URL failure/cancel params blindly if orderId actually succeeded on server
  useEffect(() => {
    if (!orderId || !authReady || !user || !isEmailVerified) return;
    let cancelled = false;
    user
      .getIdToken()
      .then(async (token) => {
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
        setVerifiedData(data);
        if (data.status === 'PAYMENT_SUCCESSFUL' || data.ticketsIssued) {
          router.replace(`/payment/${encodeURIComponent(orderId)}`);
          return;
        }
        setSettledOrderId(orderId);
      })
      .catch(() => {
        if (!cancelled) setSettledOrderId(orderId);
      });
    return () => {
      cancelled = true;
    };
  }, [authReady, isEmailVerified, orderId, router, user]);

  const checkingOrder =
    Boolean(orderId) &&
    (!authReady || (Boolean(user) && isEmailVerified && settledOrderId !== orderId));

  const effectiveDrawId = verifiedData?.drawId || rawDrawId || '';
  const retryHref = effectiveDrawId
    ? `/payment/checkout?drawId=${encodeURIComponent(effectiveDrawId)}`
    : '/payment/checkout';

  const displayReason =
    verifiedData?.failureReason ||
    rawReason ||
    (mode === 'cancelled'
      ? 'Payment checkout was cancelled before confirmation. No tickets were issued.'
      : 'Payment could not be completed or failed verification at the gateway.');

  return (
    <>
      <SiteHeader />
      <AuthModal />

      <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-10 sm:px-6 lg:py-16">
        <div className="mb-5 flex items-center justify-between">
          <Link
            href="/dashboard?tab=draws"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#f3d27a] hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Draws</span>
          </Link>
          <span className="inline-flex items-center gap-1 text-[11px] text-[#a8a49c]">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            <span>PayQ Verified Outcome</span>
          </span>
        </div>

        {checkingOrder ? (
          <div className="gold-border-surface rounded-2xl p-10 text-center">
            <RefreshCw className="mx-auto h-8 w-8 animate-spin text-[#d4af37]" />
            <p className="mt-4 text-sm font-semibold text-[#f3f1eb]">
              Checking final payment status with server...
            </p>
          </div>
        ) : (
          <div className="gold-border-surface rounded-2xl p-6 sm:p-8 space-y-6">
            <div className="flex items-start gap-4">
              {mode === 'cancelled' ? (
                <XCircle className="mt-0.5 h-10 w-10 shrink-0 text-amber-400" />
              ) : (
                <AlertCircle className="mt-0.5 h-10 w-10 shrink-0 text-red-400" />
              )}
              <div>
                <h1 className="font-display text-2xl font-bold text-[#f3f1eb]">
                  {mode === 'cancelled' ? 'Payment Cancelled' : 'Payment Failed'}
                </h1>
                {orderId && (
                  <p className="font-mono-tabular mt-1 text-xs text-[#f3d27a]">
                    Order ID: {orderId}
                  </p>
                )}
                <p className="mt-3 text-sm leading-relaxed text-[#c9c5bc]">{displayReason}</p>
              </div>
            </div>

            <div className="flex flex-wrap gap-3 border-t border-white/10 pt-5">
              {mode === 'failed' ? (
                <>
                  <Link
                    href={retryHref}
                    className="gold-cta-btn inline-flex min-h-[44px] items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-semibold"
                  >
                    <CreditCard className="h-4 w-4" />
                    <span>Retry Payment</span>
                  </Link>
                  <Link
                    href="/dashboard?tab=draws"
                    className="inline-flex min-h-[44px] items-center rounded-xl border border-white/15 bg-black/50 px-5 py-2.5 text-xs font-semibold text-[#e7e2d8]"
                  >
                    Return to Draws
                  </Link>
                </>
              ) : (
                <>
                  <Link
                    href="/dashboard?tab=draws"
                    className="gold-cta-btn inline-flex min-h-[44px] items-center rounded-xl px-5 py-2.5 text-xs font-semibold"
                  >
                    Return to Lottery Draws
                  </Link>
                  <Link
                    href={retryHref}
                    className="inline-flex min-h-[44px] items-center rounded-xl border border-[#d4af37]/35 bg-[#d4af37]/10 px-5 py-2.5 text-xs font-semibold text-[#f3d27a]"
                  >
                    Try Checkout Again
                  </Link>
                </>
              )}
              {orderId && (
                <Link
                  href={`/payment/${encodeURIComponent(orderId)}`}
                  className="inline-flex min-h-[44px] items-center rounded-xl border border-white/15 bg-black/40 px-4 py-2.5 text-xs font-medium text-[#a8a49c] hover:text-white"
                >
                  Check Order Status
                </Link>
              )}
            </div>
          </div>
        )}
      </main>
      <SiteFooter />
    </>
  );
}
