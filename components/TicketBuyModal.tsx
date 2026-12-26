'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import QRCode from 'qrcode';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  Lock,
  Minus,
  Plus,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Ticket,
  User as UserIcon,
  WifiOff,
  X,
} from 'lucide-react';
import { usePlatform } from '@/components/PlatformProvider';
import { enterDemonstrationDraw, fetchUserTickets } from '@/lib/firestore-service';
import { formatDrawTiming, formatTicketPrice } from '@/lib/image-compress';
import {
  isValidUtrNumber,
  MAX_TICKETS_PER_USER_PER_DRAW,
  normalizeUtrNumber,
} from '@/lib/payment-shared';
import type { DemonstrationDraw, PaymentLifecycleStatus, TicketRecord } from '@/lib/types';

interface GatewayHealthPayload {
  configured: boolean;
  apiTokenConfigured: boolean;
  webhookSecretConfigured: boolean;
  upiConfigured: boolean;
  externalGatewayConfigured: boolean;
  maskedVpa?: string;
  payeeName?: string;
  mode: string;
}

interface ActiveOrderState {
  orderId: string;
  drawId: string;
  quantity: number;
  amount: number;
  currency: string;
  status: PaymentLifecycleStatus;
  gatewayMode?: string;
  upiUri?: string;
  upiLinks?: Array<{
    id: 'gpay' | 'phonepe' | 'paytm' | 'bhim';
    label: string;
    href: string;
  }>;
  checkoutUrl?: string;
  utrNumber?: string;
  escalatedToAdmin?: boolean;
  failureReason?: string;
  expiresAtMs?: number;
}

function getStorageKey(uid: string, drawId: string): string {
  return `bg_pending_order_${uid}_${drawId}`;
}

function readPersistedOrder(uid: string, drawId: string): ActiveOrderState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(getStorageKey(uid, drawId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActiveOrderState;
    if (!parsed || typeof parsed.orderId !== 'string' || parsed.drawId !== drawId) {
      return null;
    }
    if (
      parsed.status === 'PAYMENT_FAILED' ||
      parsed.status === 'REFUND_COMPLETED' ||
      (typeof parsed.expiresAtMs === 'number' &&
        parsed.expiresAtMs > 0 &&
        Date.now() > parsed.expiresAtMs &&
        !parsed.utrNumber)
    ) {
      window.localStorage.removeItem(getStorageKey(uid, drawId));
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writePersistedOrder(uid: string, drawId: string, order: ActiveOrderState | null) {
  if (typeof window === 'undefined') return;
  try {
    if (!order) {
      window.localStorage.removeItem(getStorageKey(uid, drawId));
    } else {
      window.localStorage.setItem(getStorageKey(uid, drawId), JSON.stringify(order));
    }
  } catch {
    // ignore storage quota errors
  }
}

export function TicketBuyModal(props: {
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
  if (!props.draw || !props.uid) return null;
  return (
    <TicketBuyModalInner
      key={`${props.uid}:${props.draw.drawId}`}
      draw={props.draw}
      uid={props.uid}
      displayName={props.displayName}
      existingDrawTicketCount={props.existingDrawTicketCount}
      onClose={props.onClose}
      onPurchased={props.onPurchased}
    />
  );
}

function TicketBuyModalInner({
  draw,
  uid,
  displayName,
  existingDrawTicketCount,
  onClose,
  onPurchased,
}: {
  draw: DemonstrationDraw;
  uid: string;
  displayName: string;
  existingDrawTicketCount?: number;
  onClose: () => void;
  onPurchased: (
    ticket: TicketRecord,
    drawClosedAutomatically: boolean,
    allTickets?: TicketRecord[],
  ) => void;
}) {
  const { user, isOnline } = usePlatform();
  const [agreedVoluntary, setAgreedVoluntary] = useState(true);
  const [fetchedExistingCount, setFetchedExistingCount] = useState<number | null>(null);

  const ticketPrice = typeof draw.ticketPrice === 'number' ? draw.ticketPrice : 199;
  const currency = draw.currency || 'INR';
  const isPaidDraw = ticketPrice > 0;

  const [initialOrder] = useState<ActiveOrderState | null>(() =>
    isPaidDraw ? readPersistedOrder(uid, draw.drawId) : null,
  );
  const [quantity, setQuantity] = useState<number>(() => initialOrder?.quantity || 1);
  const [activeOrder, setActiveOrder] = useState<ActiveOrderState | null>(initialOrder);
  const [utrInput, setUtrInput] = useState<string>(() => initialOrder?.utrNumber || '');
  const [selectedUpiApp, setSelectedUpiApp] = useState('UPI');

  const [gatewayHealth, setGatewayHealth] = useState<GatewayHealthPayload | null>(null);
  const [healthChecked, setHealthChecked] = useState(!isPaidDraw);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copiedId, setCopiedId] = useState(false);

  const [creatingOrder, setCreatingOrder] = useState(false);
  const [submittingUtr, setSubmittingUtr] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [statusNote, setStatusNote] = useState('');
  const [error, setError] = useState('');

  const idemKeyRef = useRef<string>('');
  const issuedOnceRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    fetchUserTickets(uid)
      .then((tickets) => {
        if (cancelled) return;
        setFetchedExistingCount(tickets.filter((t) => t.drawId === draw.drawId).length);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [draw.drawId, uid]);

  useEffect(() => {
    if (!isPaidDraw) return;
    let cancelled = false;
    fetch('/api/payments/create-order?verify=1', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<GatewayHealthPayload>) : null))
      .then((data) => {
        if (!cancelled && data) setGatewayHealth(data);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setHealthChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [isPaidDraw]);

  const activeUpiUri = activeOrder?.upiUri || '';
  useEffect(() => {
    if (!activeUpiUri) return;
    let cancelled = false;
    QRCode.toDataURL(activeUpiUri, {
      width: 240,
      margin: 2,
      color: { dark: '#09090b', light: '#ffffff' },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [activeUpiUri]);

  const visibleQrDataUrl = activeUpiUri ? qrDataUrl : '';
  const healthLoading = isPaidDraw && !healthChecked;

  const existingCount = Math.max(existingDrawTicketCount ?? 0, fetchedExistingCount ?? 0);
  const drawSlotsRemaining = Math.max(0, draw.maxEntries - draw.currentEntries);
  const userAllowanceLeft = Math.max(0, MAX_TICKETS_PER_USER_PER_DRAW - existingCount);
  const maxBuyable = Math.max(
    0,
    Math.min(MAX_TICKETS_PER_USER_PER_DRAW, drawSlotsRemaining, userAllowanceLeft),
  );
  const effectiveQty = maxBuyable > 0 ? Math.max(1, Math.min(maxBuyable, quantity)) : 1;
  const totalAmount = Math.round(ticketPrice * effectiveQty * 100) / 100;
  const unitPriceLabel = formatTicketPrice(ticketPrice, currency);
  const totalPriceLabel = formatTicketPrice(totalAmount, currency);

  const issueTicketsForOrder = useCallback(
    async (order: ActiveOrderState, overrideUtr?: string) => {
      if (!user || issuing || issuedOnceRef.current) return;
      issuedOnceRef.current = true;
      setIssuing(true);
      setError('');
      try {
        const bearerToken = await user.getIdToken();
        const finalUtr = normalizeUtrNumber(overrideUtr || order.utrNumber);
        const result = await enterDemonstrationDraw(
          uid,
          draw.drawId,
          displayName,
          {
            method: order.gatewayMode || 'UPI_GATEWAY',
            ref: finalUtr || order.orderId,
            amount: order.amount,
            currency: order.currency,
            orderId: order.orderId,
            utrNumber: finalUtr || undefined,
            bearerToken,
          },
          order.quantity,
        );
        writePersistedOrder(uid, draw.drawId, null);
        onPurchased(result.ticket, result.drawClosedAutomatically, result.tickets);
      } catch (err) {
        issuedOnceRef.current = false;
        const msg = err instanceof Error ? err.message : 'Unable to issue confirmed tickets.';
        if (msg.includes('already been issued')) {
          writePersistedOrder(uid, draw.drawId, null);
        }
        setError(msg);
      } finally {
        setIssuing(false);
      }
    },
    [displayName, draw.drawId, issuing, onPurchased, uid, user],
  );

  const reconcileOrderStatus = useCallback(
    async (order: ActiveOrderState, silent = false) => {
      if (!user || !isOnline) return;
      if (!silent) {
        setReconciling(true);
        setError('');
      }
      try {
        const token = await user.getIdToken();
        const res = await fetch('/api/payments/reconcile', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ orderId: order.orderId }),
          cache: 'no-store',
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          status?: PaymentLifecycleStatus;
          alreadyIssued?: boolean;
          authorizedForIssuance?: boolean;
          needsTicketIssuance?: boolean;
          escalatedToAdmin?: boolean;
          failureReason?: string;
          utrNumber?: string;
        };
        if (!res.ok) {
          if (!silent) setError(data.error || 'Could not sync payment status.');
          return;
        }
        if (data.alreadyIssued) {
          writePersistedOrder(uid, draw.drawId, null);
          setActiveOrder(null);
          setStatusNote('Tickets for this order have already been issued to your Dashboard.');
          return;
        }

        const nextStatus = data.status || order.status;
        const updatedOrder: ActiveOrderState = {
          ...order,
          status: nextStatus,
          utrNumber: data.utrNumber || order.utrNumber,
          escalatedToAdmin: Boolean(data.escalatedToAdmin),
          failureReason: data.failureReason,
        };
        setActiveOrder(updatedOrder);
        writePersistedOrder(
          uid,
          draw.drawId,
          nextStatus === 'PAYMENT_FAILED' ? null : updatedOrder,
        );

        if (nextStatus === 'PAYMENT_SUCCESSFUL' && data.authorizedForIssuance && data.needsTicketIssuance) {
          setStatusNote('Payment confirmed! Issuing your verified tickets now...');
          await issueTicketsForOrder(updatedOrder, data.utrNumber);
        } else if (nextStatus === 'PAYMENT_FAILED') {
          setError(data.failureReason || 'Payment failed or expired. Please start a fresh order.');
        } else if (updatedOrder.escalatedToAdmin) {
          setStatusNote(
            'Order flagged for priority Admin verification. Once approved, tickets issue automatically.',
          );
        } else if (!silent) {
          setStatusNote(
            nextStatus === 'PAYMENT_PROCESSING'
              ? 'UTR recorded — awaiting webhook or admin confirmation.'
              : 'Still awaiting payment confirmation.',
          );
        }
      } catch {
        if (!silent) {
          setError('Network error while checking payment status. Please try again.');
        }
      } finally {
        if (!silent) setReconciling(false);
      }
    },
    [draw.drawId, isOnline, issueTicketsForOrder, uid, user],
  );

  // Auto-poll every 4.5s while awaiting confirmation & reconcile on online recovery
  const activeOrderId = activeOrder?.orderId || '';
  const activeOrderStatus = activeOrder?.status || '';
  useEffect(() => {
    if (
      !activeOrder ||
      !activeOrderId ||
      (activeOrderStatus !== 'PAYMENT_PENDING' && activeOrderStatus !== 'PAYMENT_PROCESSING')
    ) {
      return;
    }
    const interval = setInterval(() => {
      void reconcileOrderStatus(activeOrder, true);
    }, 4500);
    const handleOnline = () => {
      void reconcileOrderStatus(activeOrder, true);
    };
    window.addEventListener('online', handleOnline);
    return () => {
      clearInterval(interval);
      window.removeEventListener('online', handleOnline);
    };
  }, [activeOrder, activeOrderId, activeOrderStatus, reconcileOrderStatus]);

  const validatePreconditions = (): boolean => {
    setError('');
    if (!isOnline) {
      setError('Internet connection is offline. Reconnect before purchasing tickets.');
      return false;
    }
    if (!user) {
      setError('Please sign in with your verified account first.');
      return false;
    }
    if (!agreedVoluntary) {
      setError('Please confirm that your draw participation is completely voluntary.');
      return false;
    }
    if (draw.status !== 'ACTIVE' || maxBuyable <= 0) {
      setError('You cannot buy more tickets for this draw right now.');
      return false;
    }
    return true;
  };

  const handleStartCheckoutOrFreeIssue = async () => {
    if (!validatePreconditions() || !user || creatingOrder || issuing) return;
    setCreatingOrder(true);
    setError('');
    setStatusNote('');
    try {
      const bearerToken = await user.getIdToken();
      if (!idemKeyRef.current) {
        const rand = Math.random().toString(36).slice(2, 8);
        idemKeyRef.current = `${uid.slice(0, 8)}_${draw.drawId.slice(0, 12)}_${effectiveQty}_${Date.now().toString(36)}_${rand}`;
      }

      const res = await fetch('/api/payments/create-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bearerToken}`,
        },
        body: JSON.stringify({
          drawId: draw.drawId,
          quantity: effectiveQty,
          displayName,
          idempotencyKey: idemKeyRef.current,
        }),
        cache: 'no-store',
      });

      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        freeEntryAuthorized?: boolean;
        orderId?: string;
        order?: {
          orderId: string;
          drawId: string;
          quantity: number;
          amount: number;
          currency: string;
          status: PaymentLifecycleStatus;
          gatewayMode?: string;
          utrNumber?: string;
          expiresAtMs?: number;
        };
        upiUri?: string;
        upiLinks?: ActiveOrderState['upiLinks'];
        checkoutUrl?: string;
      };

      if (!res.ok) {
        idemKeyRef.current = '';
        throw new Error(data.error || 'Unable to initialize payment order.');
      }

      if (data.freeEntryAuthorized) {
        setIssuing(true);
        const result = await enterDemonstrationDraw(
          uid,
          draw.drawId,
          displayName,
          {
            method: 'FREE',
            ref: data.orderId || `FREE-${draw.drawId}`,
            amount: 0,
            currency,
            orderId: data.orderId,
            bearerToken,
          },
          effectiveQty,
        );
        onPurchased(result.ticket, result.drawClosedAutomatically, result.tickets);
        return;
      }

      if (!data.order) {
        throw new Error('Server did not return a valid payment order.');
      }

      const created: ActiveOrderState = {
        orderId: data.order.orderId,
        drawId: data.order.drawId,
        quantity: data.order.quantity,
        amount: data.order.amount,
        currency: data.order.currency,
        status: data.order.status,
        gatewayMode: data.order.gatewayMode,
        upiUri: data.upiUri,
        upiLinks: data.upiLinks,
        checkoutUrl: data.checkoutUrl,
        utrNumber: data.order.utrNumber,
        expiresAtMs: data.order.expiresAtMs,
      };
      setActiveOrder(created);
      writePersistedOrder(uid, draw.drawId, created);
      setStatusNote(
        data.upiUri
          ? 'Scan QR or open any UPI app, then enter your 12-digit UTR number below.'
          : 'Order created. Complete payment and submit your 12-digit UTR or wait for gateway webhook.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start payment.');
    } finally {
      setCreatingOrder(false);
      setIssuing(false);
    }
  };

  const handleSubmitUtr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !activeOrder || submittingUtr) return;
    setError('');
    setStatusNote('');

    const cleaned = normalizeUtrNumber(utrInput);
    if (!isValidUtrNumber(cleaned)) {
      setError('Enter a valid 12-digit UPI UTR / Bank Reference number.');
      return;
    }
    if (!isOnline) {
      setError('Internet connection lost. Reconnect to submit your UTR.');
      return;
    }

    setSubmittingUtr(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/payments/submit-utr', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          orderId: activeOrder.orderId,
          utrNumber: cleaned,
          upiApp: selectedUpiApp,
        }),
        cache: 'no-store',
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        status?: PaymentLifecycleStatus;
        needsTicketIssuance?: boolean;
        alreadyConfirmed?: boolean;
        message?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Unable to verify UTR reference.');
      }

      const nextStatus = data.status || 'PAYMENT_PROCESSING';
      const updated: ActiveOrderState = {
        ...activeOrder,
        status: nextStatus,
        utrNumber: cleaned,
      };
      setActiveOrder(updated);
      writePersistedOrder(uid, draw.drawId, updated);
      setStatusNote(data.message || 'UTR submitted securely.');

      if (nextStatus === 'PAYMENT_SUCCESSFUL' && data.needsTicketIssuance) {
        await issueTicketsForOrder(updated, cleaned);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit UTR.');
    } finally {
      setSubmittingUtr(false);
    }
  };

  const handleResetPendingOrder = () => {
    idemKeyRef.current = '';
    issuedOnceRef.current = false;
    writePersistedOrder(uid, draw.drawId, null);
    setActiveOrder(null);
    setUtrInput('');
    setStatusNote('');
    setError('');
  };

  const anyBusy = creatingOrder || submittingUtr || reconciling || issuing;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/80 p-3 backdrop-blur-md sm:items-center sm:p-4">
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        className="gold-border-surface relative my-auto max-h-[92dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-2xl p-5 shadow-2xl sm:p-7"
      >
        <button
          type="button"
          disabled={issuing}
          onClick={onClose}
          aria-label="Close ticket purchase modal"
          className="absolute right-3.5 top-3.5 flex h-10 w-10 items-center justify-center rounded-lg text-[#a8a49c] hover:bg-white/5 hover:text-white disabled:opacity-40"
        >
          <X className="h-5 w-5" />
        </button>

        <div className="flex items-center gap-3 pr-9">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#d4af37]/50 bg-[#d4af37]/10">
            <Ticket className="h-5 w-5 text-[#f3d27a]" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-medium text-[#d4af37]">
              {isPaidDraw ? 'Verified Payment & Ticket Checkout' : 'Instant Draw Entry'}
            </p>
            <h2 className="font-display truncate text-lg font-bold text-[#f3f1eb] sm:text-xl">
              {draw.name}
            </h2>
          </div>
        </div>

        {/* Summary Strip */}
        <div className="mt-4 grid grid-cols-2 gap-2.5 rounded-xl border border-white/10 bg-black/45 p-3.5 text-xs">
          <div>
            <p className="text-[11px] text-[#a8a49c]">Participant</p>
            <p className="mt-0.5 flex items-center gap-1.5 font-medium text-[#f3f1eb]">
              <UserIcon className="h-3.5 w-3.5 text-[#d4af37]" />
              <span className="truncate">{displayName}</span>
            </p>
          </div>
          <div>
            <p className="text-[11px] text-[#a8a49c]">Draw Allowance</p>
            <p className="font-mono-tabular mt-0.5 font-semibold text-[#f3d27a]">
              {existingCount} / {MAX_TICKETS_PER_USER_PER_DRAW} owned
            </p>
          </div>
          <div>
            <p className="text-[11px] text-[#a8a49c]">Ticket Price</p>
            <p className="font-mono-tabular mt-0.5 font-bold text-emerald-300">
              {unitPriceLabel} / ticket
            </p>
          </div>
          <div>
            <p className="text-[11px] text-[#a8a49c]">Draw Closing</p>
            <p className="mt-0.5 truncate text-[11px] text-[#d4d0c8]">
              {formatDrawTiming(draw.closingTime)}
            </p>
          </div>
        </div>

        {!isOnline && (
          <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-500/45 bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-200">
            <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <span>
              Your internet connection appears offline. Reconnect to process payment or sync
              tickets.
            </span>
          </div>
        )}

        {/* Active Payment Order View */}
        {isPaidDraw && activeOrder ? (
          <div className="mt-4 space-y-4">
            <div className="rounded-xl border border-[#d4af37]/40 bg-black/55 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                <div>
                  <p className="text-[11px] text-[#a8a49c]">Order Reference</p>
                  <div className="mt-0.5 flex items-center gap-1.5">
                    <span className="font-mono-tabular text-xs font-bold text-[#f3d27a]">
                      {activeOrder.orderId}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(activeOrder.orderId).catch(() => {});
                        setCopiedId(true);
                        setTimeout(() => setCopiedId(false), 1800);
                      }}
                      aria-label="Copy Order ID"
                      className="rounded p-1 text-[#a8a49c] hover:bg-white/10 hover:text-white"
                    >
                      <Copy className="h-3 w-3" />
                    </button>
                    {copiedId && <span className="text-[10px] text-emerald-300">Copied</span>}
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-[11px] text-[#a8a49c]">
                    {activeOrder.quantity} Ticket{activeOrder.quantity > 1 ? 's' : ''} Total
                  </p>
                  <p className="font-mono-tabular text-base font-extrabold text-emerald-300">
                    {formatTicketPrice(activeOrder.amount, activeOrder.currency)}
                  </p>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-[#a8a49c]">Payment Status</span>
                <span
                  className={`rounded-md px-2.5 py-0.5 text-[11px] font-bold ${
                    activeOrder.status === 'PAYMENT_SUCCESSFUL'
                      ? 'border border-emerald-500/45 bg-emerald-950/50 text-emerald-300'
                      : activeOrder.status === 'PAYMENT_PROCESSING'
                        ? 'border border-amber-500/45 bg-amber-950/50 text-amber-200'
                        : 'border border-[#d4af37]/45 bg-[#d4af37]/15 text-[#f3d27a]'
                  }`}
                >
                  {activeOrder.status.replace('_', ' ')}
                </span>
              </div>
            </div>

            {activeOrder.status === 'PAYMENT_SUCCESSFUL' ? (
              <div className="space-y-3 rounded-xl border border-emerald-500/40 bg-emerald-950/25 p-4 text-xs text-emerald-100">
                <div className="flex items-center gap-2 font-semibold text-emerald-300">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>Payment Verified! Ready to issue {activeOrder.quantity} ticket(s).</span>
                </div>
                <button
                  type="button"
                  disabled={issuing}
                  onClick={() => void issueTicketsForOrder(activeOrder)}
                  className="gold-cta-btn flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold disabled:opacity-60"
                >
                  <Ticket className="h-4 w-4" />
                  <span>
                    {issuing
                      ? 'Generating Verified Tickets...'
                      : `Issue ${activeOrder.quantity} Verified Ticket(s)`}
                  </span>
                </button>
              </div>
            ) : (
              <>
                {/* External Gateway Link if configured */}
                {activeOrder.checkoutUrl && (
                  <a
                    href={activeOrder.checkoutUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="gold-cta-btn flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold"
                  >
                    <CreditCard className="h-4 w-4" />
                    <span>Open Gateway Checkout</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}

                {/* UPI QR + App Deep Links */}
                {activeOrder.upiUri ? (
                  <div className="rounded-xl border border-white/10 bg-black/50 p-4 space-y-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 font-semibold text-[#f3d27a]">
                        <QrCode className="h-4 w-4" />
                        <span>Scan &amp; Pay via Any UPI App</span>
                      </span>
                      {gatewayHealth?.maskedVpa && (
                        <span className="font-mono-tabular text-[11px] text-[#a8a49c]">
                          {gatewayHealth.maskedVpa}
                        </span>
                      )}
                    </div>

                    {visibleQrDataUrl && (
                      <div className="flex justify-center">
                        <div className="rounded-xl border-2 border-[#d4af37]/60 bg-white p-2.5 shadow-lg">
                          <img
                            src={visibleQrDataUrl}
                            alt={`UPI QR for order ${activeOrder.orderId}`}
                            className="h-40 w-40"
                          />
                        </div>
                      </div>
                    )}

                    {activeOrder.upiLinks && activeOrder.upiLinks.length > 0 && (
                      <div className="grid grid-cols-2 gap-2">
                        {activeOrder.upiLinks.map((link) => (
                          <a
                            key={link.id}
                            href={link.href}
                            onClick={() => setSelectedUpiApp(link.label)}
                            className="flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-[#d4af37]/35 bg-[#d4af37]/10 px-2.5 py-1.5 text-xs font-semibold text-[#f3d27a] transition-colors hover:bg-[#d4af37]/20"
                          >
                            <Smartphone className="h-3.5 w-3.5" />
                            <span>{link.label}</span>
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="rounded-xl border border-amber-500/35 bg-amber-950/25 p-3.5 text-xs text-amber-200">
                    <p className="font-semibold text-amber-100">
                      UPI QR Pending Merchant VPA Configuration
                    </p>
                    <p className="mt-1 text-[11px] text-amber-200/90">
                      Ask Admin to add Merchant UPI ID in <strong>K. Site Settings</strong> (or
                      set <code>MERCHANT_UPI_VPA</code>) to enable instant QR &amp; deep links. You
                      can still submit a verified UTR or receive webhook confirmation below.
                    </p>
                  </div>
                )}

                {/* 12-Digit UTR Submission Form */}
                <form
                  onSubmit={handleSubmitUtr}
                  className="space-y-2.5 rounded-xl border border-white/10 bg-black/45 p-4"
                >
                  <label className="block text-xs font-semibold text-[#f3d27a]">
                    After Paying, Submit Your 12-Digit UPI UTR / Bank Ref
                  </label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      required
                      maxLength={24}
                      value={utrInput}
                      onChange={(e) => setUtrInput(e.target.value.toUpperCase())}
                      placeholder="e.g. 436128904512"
                      className="font-mono-tabular flex-1 rounded-xl border border-white/15 bg-black/60 px-3.5 py-2.5 text-sm text-[#f3f1eb] placeholder:text-zinc-500 focus:border-[#d4af37] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={anyBusy}
                      className="gold-cta-btn min-h-[42px] shrink-0 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-60"
                    >
                      {submittingUtr ? 'Verifying...' : 'Verify UTR'}
                    </button>
                  </div>
                  <p className="text-[11px] text-[#8d8980]">
                    Duplicate UTRs are automatically rejected. Tickets issue automatically as soon
                    as webhook or admin verification confirms payment.
                  </p>
                </form>

                {/* Sync & Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={reconciling || !isOnline}
                    onClick={() => void reconcileOrderStatus(activeOrder, false)}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#d4af37]/40 bg-[#d4af37]/10 px-3 py-1.5 text-xs font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${reconciling ? 'animate-spin' : ''}`} />
                    <span>{reconciling ? 'Checking...' : 'Check Payment Status'}</span>
                  </button>

                  {activeOrder.status === 'PAYMENT_PENDING' && !activeOrder.utrNumber && (
                    <button
                      type="button"
                      disabled={anyBusy}
                      onClick={handleResetPendingOrder}
                      className="rounded-lg border border-white/15 px-3 py-1.5 text-xs text-[#a8a49c] hover:text-white"
                    >
                      Change Quantity / Cancel
                    </button>
                  )}
                </div>
              </>
            )}

            {statusNote && (
              <div className="rounded-xl border border-[#d4af37]/40 bg-[#d4af37]/10 px-3.5 py-2.5 text-xs text-[#f8e59d]">
                {statusNote}
              </div>
            )}

            {error && (
              <div className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-950/40 px-3.5 py-2.5 text-xs text-red-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <span>{error}</span>
              </div>
            )}
          </div>
        ) : (
          /* Quantity Selection & Checkout Initialization View */
          <div className="mt-4 space-y-4">
            {isPaidDraw && (
              <div className="rounded-xl border border-white/10 bg-black/45 px-3.5 py-2.5 text-xs">
                {healthLoading ? (
                  <p className="text-[#a8a49c]">Checking secure payment gateway...</p>
                ) : gatewayHealth?.configured ? (
                  <div className="flex items-center justify-between gap-2 text-emerald-300">
                    <span className="flex items-center gap-1.5 font-semibold">
                      <ShieldCheck className="h-4 w-4 shrink-0" />
                      <span>Payment Gateway Ready (HMAC Webhook Protected)</span>
                    </span>
                    {gatewayHealth.maskedVpa && (
                      <span className="font-mono-tabular text-[11px] text-[#a8a49c]">
                        {gatewayHealth.maskedVpa}
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="flex items-start gap-2 text-amber-200">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <div>
                      <p className="font-semibold">Payment API Secrets Required</p>
                      <p className="mt-0.5 text-[11px] text-amber-200/90">
                        Configure <code>PAYMENT_API_TOKEN</code> and{' '}
                        <code>PAYMENT_WEBHOOK_SECRET</code> in server environment secrets before
                        paid checkout can begin.
                      </p>
                    </div>
                  </div>
                )}
              </div>
            )}

            {maxBuyable > 0 && draw.status === 'ACTIVE' ? (
              <>
                {/* 1-10 Ticket Quantity Selector */}
                <div className="rounded-xl border border-white/10 bg-black/45 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#f3f1eb]">
                      Select Ticket Quantity (Max 10 per user)
                    </span>
                    <span className="font-mono-tabular text-xs text-[#a8a49c]">
                      Up to {maxBuyable} allowed
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={anyBusy || effectiveQty <= 1}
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
                        disabled={anyBusy || effectiveQty >= maxBuyable}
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
                          disabled={anyBusy || preset > maxBuyable}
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

                  <div className="flex items-center justify-between border-t border-white/10 pt-2.5 text-xs">
                    <span className="text-[#a8a49c]">
                      Total Payable ({effectiveQty} × {unitPriceLabel})
                    </span>
                    <span className="font-mono-tabular text-base font-extrabold text-emerald-300">
                      {totalPriceLabel}
                    </span>
                  </div>
                </div>

                {/* Voluntary Adult Participation Agreement */}
                <label className="flex items-start gap-2.5 rounded-xl border border-[#d4af37]/25 bg-[#d4af37]/5 p-3 text-xs text-[#d4d0c8]">
                  <input
                    type="checkbox"
                    checked={agreedVoluntary}
                    onChange={(e) => setAgreedVoluntary(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-[#d4af37]"
                  />
                  <span>
                    I confirm I am 18+ and ordering {effectiveQty} ticket
                    {effectiveQty > 1 ? 's' : ''} voluntarily at my own choice and understanding with
                    zero compulsion.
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
                  disabled={
                    anyBusy ||
                    !isOnline ||
                    !agreedVoluntary ||
                    (isPaidDraw && !healthLoading && gatewayHealth !== null && !gatewayHealth.configured)
                  }
                  onClick={() => void handleStartCheckoutOrFreeIssue()}
                  className="gold-cta-btn flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold disabled:opacity-55"
                >
                  <ShieldCheck className="h-4 w-4" />
                  <span>
                    {creatingOrder
                      ? 'Creating Secure Order...'
                      : issuing
                        ? 'Issuing Tickets...'
                        : isPaidDraw
                          ? `Proceed to Pay ${totalPriceLabel} (${effectiveQty} Ticket${effectiveQty > 1 ? 's' : ''})`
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
                      ? 'Maximum limit reached: You already hold 10 tickets in this draw.'
                      : 'Booking is currently closed or this draw is at full capacity.'}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </motion.div>
    </div>
  );
}
