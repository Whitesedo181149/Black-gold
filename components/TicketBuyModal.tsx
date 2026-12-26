'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Image from 'next/image';
import QRCode from 'qrcode';
import { motion } from 'motion/react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  ExternalLink,
  Lock,
  Minus,
  Plus,
  QrCode,
  RefreshCw,
  ShieldCheck,
  ShoppingCart,
  Smartphone,
  User as UserIcon,
  WifiOff,
  X,
} from 'lucide-react';
import { usePlatform } from '@/components/PlatformProvider';
import {
  enterDemonstrationDraw,
  fetchUserPaymentTransactions,
  fetchUserTickets,
} from '@/lib/firestore-service';
import { formatDrawTiming, formatTicketPrice } from '@/lib/image-compress';
import {
  YOUPI_CHECKOUT_EVENTS,
  YOUPI_UPI_PROVIDERS,
  buildUpiIntentUri,
  isValidUtr,
  normalizeUtr,
  sanitizeYoupiCheckoutUrl,
} from '@/lib/youpi-pg-shared';
import type { DemonstrationDraw, TicketRecord } from '@/lib/types';

const MAX_TICKETS_PER_USER_PER_DRAW = 10;

interface StoredPendingOrder {
  orderId: string;
  drawId: string;
  quantity: number;
  amount: number;
  currency: string;
  createdAtMs: number;
  idempotencyKey?: string;
  mode?: 'external_portal' | 'direct_upi' | 'unconfigured';
  upiUri?: string | null;
  checkoutUrl?: string | null;
  payeeVpa?: string | null;
  payeeName?: string;
  utrSubmitted?: string | null;
}

interface ActiveUpiSession {
  orderId: string;
  paymentId: string | null;
  mode: 'external_portal' | 'direct_upi' | 'unconfigured';
  upiUri: string | null;
  checkoutUrl: string | null;
  payeeVpa: string | null;
  payeeName: string;
  amountRupees: string;
  amountPaise: string;
  currency: string;
  quantity: number;
  expiresAtMs: number;
  utrSubmitted: string | null;
}

function getPendingOrderKey(uid: string): string {
  return `bg_youpi_pending_order_${uid}`;
}

function readPendingOrderForDraw(uid: string, drawId: string): StoredPendingOrder | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(getPendingOrderKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredPendingOrder;
    if (
      parsed &&
      parsed.drawId === drawId &&
      typeof parsed.orderId === 'string' &&
      Date.now() - Number(parsed.createdAtMs || 0) < 24 * 60 * 60 * 1000
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function savePendingOrderForDraw(uid: string, order: StoredPendingOrder): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(getPendingOrderKey(uid), JSON.stringify(order));
  } catch {
    // ignore storage quota errors
  }
}

function clearPendingOrder(uid: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(getPendingOrderKey(uid));
  } catch {
    // ignore storage errors
  }
}

function getOrCreateCheckoutIdempotencyKey(drawId: string): string {
  if (typeof window === 'undefined') {
    return `idem-${drawId}-${Date.now().toString(36)}`;
  }
  const storageKey = `bg_youpi_idem_${drawId}`;
  try {
    const existing = window.sessionStorage.getItem(storageKey);
    if (existing && existing.length >= 8) return existing;
    const fresh = `idem-${drawId.slice(0, 12)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    window.sessionStorage.setItem(storageKey, fresh);
    return fresh;
  } catch {
    return `idem-${drawId}-${Date.now().toString(36)}`;
  }
}

function clearCheckoutIdempotencyKey(drawId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(`bg_youpi_idem_${drawId}`);
  } catch {
    // ignore
  }
}

function YoupiQrBox({ uri }: { uri: string }) {
  const matrix = useMemo(() => {
    try {
      const qr = QRCode.create(uri, { errorCorrectionLevel: 'M' });
      const size = qr.modules.size;
      const cells: Array<{ x: number; y: number }> = [];
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          if (qr.modules.get(y, x)) {
            cells.push({ x, y });
          }
        }
      }
      return { size, cells };
    } catch {
      return null;
    }
  }, [uri]);

  if (!matrix) {
    return (
      <div className="flex h-[132px] w-[132px] shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white p-2 text-center text-[11px] font-medium text-slate-600 shadow-sm">
        UPI QR unavailable — use UPI ID.
      </div>
    );
  }

  const quiet = 2;
  const viewSize = matrix.size + quiet * 2;
  const pathData = matrix.cells.map((c) => `M${c.x + quiet},${c.y + quiet}h1v1h-1z`).join('');

  return (
    <div className="flex h-[136px] w-[136px] shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white p-1.5 shadow-sm">
      <svg
        viewBox={`0 0 ${viewSize} ${viewSize}`}
        className="h-full w-full"
        shapeRendering="crispEdges"
        role="img"
        aria-label="YouPI PG Dynamic NPCI UPI QR Code"
      >
        <rect width={viewSize} height={viewSize} fill="#ffffff" />
        <path d={pathData} fill="#0f172a" />
      </svg>
    </div>
  );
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
  const { user, isOnline, settings } = usePlatform();
  const [agreedVoluntary, setAgreedVoluntary] = useState(true);
  const [quantity, setQuantity] = useState(1);
  const [fetchedExistingCount, setFetchedExistingCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusLabel, setStatusLabel] = useState('');
  const [error, setError] = useState('');
  const [recoveryNotice, setRecoveryNotice] = useState('');
  const [detailsDrawerOpen, setDetailsDrawerOpen] = useState(false);
  const [useEmbeddedPortalView, setUseEmbeddedPortalView] = useState(false);
  const [pendingReconcileOrder, setPendingReconcileOrder] = useState<StoredPendingOrder | null>(
    () => readPendingOrderForDraw(uid, draw.drawId),
  );
  const [activeSession, setActiveSession] = useState<ActiveUpiSession | null>(() => {
    const saved = readPendingOrderForDraw(uid, draw.drawId);
    if (!saved || (!saved.upiUri && !saved.checkoutUrl)) return null;
    return {
      orderId: saved.orderId,
      paymentId: null,
      mode: saved.mode || 'direct_upi',
      upiUri: saved.upiUri || null,
      checkoutUrl: saved.checkoutUrl || null,
      payeeVpa: saved.payeeVpa || null,
      payeeName: saved.payeeName || 'BLACK GOLD',
      amountRupees: saved.amount.toFixed(2),
      amountPaise: String(Math.round(saved.amount * 100)),
      currency: saved.currency || 'INR',
      quantity: saved.quantity,
      expiresAtMs: saved.createdAtMs + 5 * 60 * 1000,
      utrSubmitted: saved.utrSubmitted || null,
    };
  });
  const [utrInput, setUtrInput] = useState('');
  const [selectedUpiApp, setSelectedUpiApp] = useState('');
  const [utrBusy, setUtrBusy] = useState(false);
  const [copiedField, setCopiedField] = useState<'vpa' | 'order' | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(300);

  const [gatewayState, setGatewayState] = useState<{
    checked: boolean;
    configured: boolean;
    liveReachable: boolean | null;
    liveMessage?: string;
    checkFailed: boolean;
    mode: 'external_portal' | 'direct_upi' | 'unconfigured';
    payeeVpa?: string | null;
    payeeName?: string;
  }>({
    checked: false,
    configured: false,
    liveReachable: null,
    checkFailed: false,
    mode: 'unconfigured',
  });

  const reconcileInFlightRef = useRef(false);
  const activeQuantityRef = useRef(activeSession?.quantity ?? 1);
  useEffect(() => {
    activeQuantityRef.current = activeSession?.quantity ?? 1;
  }, [activeSession]);

  const reconcileOrderById = useCallback(
    async (orderId: string, silentIfStillPending = false) => {
      if (!user || !orderId || reconcileInFlightRef.current) return;
      if (!isOnline) {
        setRecoveryNotice(
          'Internet disconnected. Your YouPI PG UPI order is safely saved — reconnect to sync without paying again.',
        );
        return;
      }

      reconcileInFlightRef.current = true;
      setBusy(true);
      setError('');
      setStatusLabel('Checking payment status with YouPI PG...');

      try {
        const token = await user.getIdToken();
        const res = await fetch('/api/youpi-pg/reconcile', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ orderId }),
          signal: AbortSignal.timeout(10000),
        });

        const data = (await res.json()) as {
          results?: Array<{
            orderId: string;
            newStatus: string;
            needsTicketIssuance: boolean;
            escalatedToAdmin: boolean;
            youpiPaymentId?: string;
            utrNumber?: string;
            message?: string;
          }>;
          error?: string;
        };

        if (!res.ok) {
          throw new Error(data.error || 'Unable to verify payment status right now.');
        }

        const item = data.results?.[0];
        if (!item) {
          clearPendingOrder(uid);
          setPendingReconcileOrder(null);
          return;
        }

        if (item.newStatus === 'PAYMENT_SUCCESSFUL') {
          const paymentRef = item.utrNumber || item.youpiPaymentId || item.orderId;
          if (item.needsTicketIssuance) {
            setStatusLabel('Payment reconciled! Issuing your verified tickets...');
            const savedOrder = readPendingOrderForDraw(uid, draw.drawId);
            const qty = savedOrder?.quantity || activeQuantityRef.current || 1;
            const amt = savedOrder?.amount ?? (draw.ticketPrice || 0) * qty;
            const outcome = await enterDemonstrationDraw(
              uid,
              draw.drawId,
              displayName,
              {
                method: 'YOUPI_UPI',
                ref: paymentRef,
                amount: amt,
                currency: draw.currency || 'INR',
                youpiOrderId: item.orderId,
                youpiPaymentId: item.youpiPaymentId || paymentRef,
                utrNumber: item.utrNumber,
              },
              qty,
            );
            clearPendingOrder(uid);
            clearCheckoutIdempotencyKey(draw.drawId);
            setPendingReconcileOrder(null);
            setActiveSession(null);
            setStatusLabel('');
            onPurchased(outcome.ticket, outcome.drawClosedAutomatically, outcome.tickets);
            return;
          }
          clearPendingOrder(uid);
          clearCheckoutIdempotencyKey(draw.drawId);
          setPendingReconcileOrder(null);
          setActiveSession(null);
          setRecoveryNotice('Payment verified and tickets are already issued in your dashboard.');
          return;
        }

        if (item.newStatus === 'PAYMENT_FAILED') {
          clearPendingOrder(uid);
          clearCheckoutIdempotencyKey(draw.drawId);
          setPendingReconcileOrder(null);
          setActiveSession(null);
          setError(
            'Previous payment session expired or could not be verified. You can start a fresh YouPI PG payment safely.',
          );
          return;
        }

        if (!silentIfStillPending || item.escalatedToAdmin) {
          setRecoveryNotice(
            item.utrNumber
              ? `UTR ${item.utrNumber} is recorded and awaiting bank-statement verification.`
              : item.message || 'Order is awaiting UPI payment & UTR confirmation.',
          );
        }
      } catch (err) {
        if (!silentIfStillPending) {
          setError(
            err instanceof Error
              ? err.message
              : 'Network interrupted while verifying payment status.',
          );
        }
      } finally {
        reconcileInFlightRef.current = false;
        setBusy(false);
        setStatusLabel('');
      }
    },
    [user, isOnline, uid, draw.drawId, draw.ticketPrice, draw.currency, displayName, onPurchased],
  );

  const checkGatewayStatus = useCallback(async (startAttempt = 0) => {
    let lastErrorMessage =
      'Unable to verify YouPI PG status right now. Check connection and retry.';
    for (let attempt = startAttempt; attempt < 2; attempt++) {
      try {
        const res = await fetch(`/api/youpi-pg/create-order?verify=1&_t=${Date.now()}`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) {
          lastErrorMessage = `Gateway check returned HTTP ${res.status}.`;
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }
          break;
        }
        const data = (await res.json()) as {
          configured?: boolean;
          liveReachable?: boolean | null;
          liveMessage?: string;
          mode?: 'external_portal' | 'direct_upi' | 'unconfigured';
          payeeVpa?: string | null;
          payeeName?: string;
        };
        setGatewayState({
          checked: true,
          configured: Boolean(data.configured),
          liveReachable: typeof data.liveReachable === 'boolean' ? data.liveReachable : null,
          liveMessage: data.liveMessage,
          checkFailed: false,
          mode: data.mode || 'unconfigured',
          payeeVpa: data.payeeVpa || null,
          payeeName: data.payeeName,
        });
        return;
      } catch {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 600));
          continue;
        }
      }
    }

    setGatewayState({
      checked: true,
      configured: false,
      liveReachable: null,
      checkFailed: true,
      liveMessage: lastErrorMessage,
      mode: 'unconfigured',
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/youpi-pg/create-order?verify=1&_t=${Date.now()}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then(
        (data: {
          configured?: boolean;
          liveReachable?: boolean | null;
          liveMessage?: string;
          mode?: 'external_portal' | 'direct_upi' | 'unconfigured';
          payeeVpa?: string | null;
          payeeName?: string;
        }) => {
          if (cancelled) return;
          setGatewayState({
            checked: true,
            configured: Boolean(data.configured),
            liveReachable: typeof data.liveReachable === 'boolean' ? data.liveReachable : null,
            liveMessage: data.liveMessage,
            checkFailed: false,
            mode: data.mode || 'unconfigured',
            payeeVpa: data.payeeVpa || null,
            payeeName: data.payeeName,
          });
        },
      )
      .catch(() => {
        if (cancelled) return;
        void checkGatewayStatus(1);
      });

    fetchUserTickets(uid)
      .then((tickets) => {
        if (cancelled) return;
        const count = tickets.filter((t) => t.drawId === draw.drawId).length;
        setFetchedExistingCount(count);
      })
      .catch(() => {});

    fetchUserPaymentTransactions(uid)
      .then((txs) => {
        if (cancelled) return;
        const unresolved = txs.find(
          (t) =>
            t.drawId === draw.drawId &&
            t.gateway === 'YOUPI_PG' &&
            (t.status === 'PAYMENT_PENDING' ||
              t.status === 'PAYMENT_PROCESSING' ||
              (t.status === 'PAYMENT_SUCCESSFUL' && !t.ticketsIssued)),
        );
        if (unresolved) {
          const pending: StoredPendingOrder = {
            orderId: unresolved.orderId,
            drawId: unresolved.drawId,
            quantity: unresolved.quantity,
            amount: unresolved.amount,
            currency: unresolved.currency,
            createdAtMs: Date.now(),
            idempotencyKey: unresolved.idempotencyKey,
            utrSubmitted: unresolved.utrNumber || null,
          };
          savePendingOrderForDraw(uid, pending);
          setPendingReconcileOrder(pending);
          void reconcileOrderById(unresolved.orderId, true);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [draw.drawId, uid, reconcileOrderById, checkGatewayStatus]);

  // Listen to official @youpi/merchant-sdk postMessage events when hosted checkout portal iframe is active
  useEffect(() => {
    if (!activeSession?.checkoutUrl) return;
    const safeUrl = sanitizeYoupiCheckoutUrl(activeSession.checkoutUrl);
    if (!safeUrl) return;
    let portalOrigin = '';
    try {
      portalOrigin = new URL(safeUrl).origin;
    } catch {
      return;
    }
    const currentOrderId = activeSession.orderId;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== portalOrigin) return;
      const msg = event.data as { event?: string } | null;
      if (!msg || typeof msg.event !== 'string') return;
      if (
        msg.event === YOUPI_CHECKOUT_EVENTS.PAYMENT_SUCCESS ||
        msg.event === YOUPI_CHECKOUT_EVENTS.PAYMENT_RECONCILED
      ) {
        void reconcileOrderById(currentOrderId, false);
      } else if (msg.event === YOUPI_CHECKOUT_EVENTS.PAYMENT_OBSERVED_SUCCESS) {
        setRecoveryNotice('UPI alert observed by YouPI PG! Verifying bank settlement...');
        void reconcileOrderById(currentOrderId, true);
      } else if (
        msg.event === YOUPI_CHECKOUT_EVENTS.PAYMENT_FAILED ||
        msg.event === YOUPI_CHECKOUT_EVENTS.PAYMENT_EXPIRED ||
        msg.event === YOUPI_CHECKOUT_EVENTS.PAYMENT_CANCELLED
      ) {
        void reconcileOrderById(currentOrderId, false);
      } else if (msg.event === YOUPI_CHECKOUT_EVENTS.MODAL_CLOSED) {
        setUseEmbeddedPortalView(false);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [activeSession?.checkoutUrl, activeSession?.orderId, reconcileOrderById]);

  useEffect(() => {
    if (!activeSession) return;
    const expiresAtMs = activeSession.expiresAtMs;
    const timer = window.setInterval(() => {
      const rem = Math.max(0, Math.floor((expiresAtMs - Date.now()) / 1000));
      setSecondsLeft(rem);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeSession]);

  useEffect(() => {
    if (typeof window === 'undefined' || !pendingReconcileOrder) return;
    const orderId = pendingReconcileOrder.orderId;
    const onReconnect = () => {
      void reconcileOrderById(orderId, true);
    };
    window.addEventListener('online', onReconnect);

    let pollCount = 0;
    const pollTimer = window.setInterval(() => {
      if (!isOnline || pollCount >= 12) return;
      pollCount += 1;
      void reconcileOrderById(orderId, true);
    }, 6000);

    return () => {
      window.removeEventListener('online', onReconnect);
      window.clearInterval(pollTimer);
    };
  }, [pendingReconcileOrder, isOnline, reconcileOrderById]);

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

  const merchantDisplayName = settings.siteName || 'BLACK GOLD';
  const merchantInitial = (merchantDisplayName.trim()[0] || 'B').toUpperCase();

  const handleCopyText = async (val: string, field: 'vpa' | 'order') => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleStartPaymentOrFree = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError('');
    setRecoveryNotice('');
    setStatusLabel('');

    if (!isOnline) {
      setError('Internet connection is offline. Please reconnect before initiating YouPI PG payment.');
      return;
    }
    if (userAllowanceLeft <= 0) {
      setError('Maximum limit reached: A user can purchase up to 10 tickets per draw.');
      return;
    }
    if (effectiveQuantity < 1 || effectiveQuantity > maxPurchasableNow) {
      setError(
        `You can purchase between 1 and ${maxPurchasableNow} ticket(s) for this draw (max 10 per user).`,
      );
      return;
    }
    if (!agreedVoluntary) {
      setError('Please confirm voluntary 18+ participation and non-refundable terms first.');
      return;
    }

    setBusy(true);
    try {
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

      const idToken = await user.getIdToken();
      const idempotencyKey = getOrCreateCheckoutIdempotencyKey(draw.drawId);
      setStatusLabel('Creating YouPI PG V2 payment session...');

      const orderRes = await fetch('/api/youpi-pg/create-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          drawId: draw.drawId,
          quantity: effectiveQuantity,
          idempotencyKey,
        }),
        signal: AbortSignal.timeout(12000),
      });

      const data = (await orderRes.json()) as {
        freeEntry?: boolean;
        alreadyCompleted?: boolean;
        reconciledCompleted?: boolean;
        orderId?: string;
        paymentId?: string | null;
        mode?: 'external_portal' | 'direct_upi' | 'unconfigured';
        upiUri?: string | null;
        checkoutUrl?: string | null;
        payeeVpa?: string | null;
        payeeName?: string;
        amountRupees?: string;
        amountPaise?: string;
        currency?: string;
        quantity?: number;
        existingUtr?: string | null;
        expiresInSec?: number;
        error?: string;
      };

      if (!orderRes.ok) {
        throw new Error(data.error || 'Unable to create YouPI PG payment order.');
      }

      if (data.reconciledCompleted && data.orderId) {
        await reconcileOrderById(data.orderId, false);
        return;
      }

      if (data.alreadyCompleted) {
        clearPendingOrder(uid);
        clearCheckoutIdempotencyKey(draw.drawId);
        setRecoveryNotice('Tickets for this order have already been issued in your dashboard.');
        setBusy(false);
        setStatusLabel('');
        return;
      }

      if (data.freeEntry) {
        const verifiedQty = data.quantity || effectiveQuantity;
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

      if (!data.orderId) {
        throw new Error('Incomplete YouPI PG order response.');
      }

      const verifiedQty = data.quantity || effectiveQuantity;
      const amtNum = Number(data.amountRupees || totalAmount);
      const safeCheckoutUrl = sanitizeYoupiCheckoutUrl(data.checkoutUrl);
      const pending: StoredPendingOrder = {
        orderId: data.orderId,
        drawId: draw.drawId,
        quantity: verifiedQty,
        amount: amtNum,
        currency: data.currency || currency,
        createdAtMs: Date.now(),
        idempotencyKey,
        mode: data.mode || 'direct_upi',
        upiUri: data.upiUri || null,
        checkoutUrl: safeCheckoutUrl,
        payeeVpa: data.payeeVpa || null,
        payeeName: data.payeeName || merchantDisplayName,
        utrSubmitted: data.existingUtr || null,
      };
      savePendingOrderForDraw(uid, pending);
      setPendingReconcileOrder(pending);
      setSecondsLeft(data.expiresInSec || 300);
      setUseEmbeddedPortalView(Boolean(safeCheckoutUrl && data.mode === 'external_portal'));
      setActiveSession({
        orderId: data.orderId,
        paymentId: data.paymentId || null,
        mode: data.mode || 'direct_upi',
        upiUri: data.upiUri || null,
        checkoutUrl: safeCheckoutUrl,
        payeeVpa: data.payeeVpa || null,
        payeeName: data.payeeName || merchantDisplayName,
        amountRupees: data.amountRupees || amtNum.toFixed(2),
        amountPaise: data.amountPaise || String(Math.round(amtNum * 100)),
        currency: data.currency || currency,
        quantity: verifiedQty,
        expiresAtMs: Date.now() + (data.expiresInSec || 300) * 1000,
        utrSubmitted: data.existingUtr || null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start YouPI PG checkout.');
    } finally {
      setBusy(false);
      setStatusLabel('');
    }
  };

  const handleSubmitUtr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !activeSession || utrBusy) return;
    setError('');
    const cleanUtr = normalizeUtr(utrInput);
    if (!isValidUtr(cleanUtr)) {
      setError(
        'Enter a valid 12-digit UPI UTR / Reference number (e.g. 435812345678) from your UPI app receipt.',
      );
      return;
    }

    setUtrBusy(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/youpi-pg/submit-utr', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          orderId: activeSession.orderId,
          utrNumber: cleanUtr,
          upiApp: selectedUpiApp || undefined,
        }),
        signal: AbortSignal.timeout(10000),
      });

      const data = (await res.json()) as {
        alreadyConfirmed?: boolean;
        utrNumber?: string;
        message?: string;
        error?: string;
      };

      if (!res.ok) {
        throw new Error(data.error || 'Failed to submit UTR.');
      }

      if (data.alreadyConfirmed) {
        await reconcileOrderById(activeSession.orderId, false);
        return;
      }

      const finalUtr = data.utrNumber || cleanUtr;
      setActiveSession((prev) => (prev ? { ...prev, utrSubmitted: finalUtr } : prev));
      const saved = readPendingOrderForDraw(uid, draw.drawId);
      if (saved) {
        savePendingOrderForDraw(uid, { ...saved, utrSubmitted: finalUtr });
        setPendingReconcileOrder({ ...saved, utrSubmitted: finalUtr });
      }
      setRecoveryNotice(
        data.message ||
          `UTR ${finalUtr} recorded. Awaiting bank statement reconciliation to issue your tickets.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit UTR right now.');
    } finally {
      setUtrBusy(false);
    }
  };

  const timerLabel = `${String(Math.floor(secondsLeft / 60)).padStart(2, '0')}:${String(
    secondsLeft % 60,
  ).padStart(2, '0')}`;

  const activeAmountDisplay = activeSession
    ? `₹${activeSession.amountRupees}`
    : totalPriceLabel;
  const activeQtyDisplay = activeSession ? activeSession.quantity : effectiveQuantity;
  const activeOrderRef = activeSession?.orderId || pendingReconcileOrder?.orderId || 'NEW-ORDER';

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[#0b0f19]/75 backdrop-blur-sm sm:items-center sm:p-4">
      <motion.div
        initial={{ opacity: 0, y: 24, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="relative flex max-h-[94dvh] w-full flex-col overflow-hidden rounded-t-[20px] bg-white text-slate-900 shadow-[0_30px_80px_rgba(0,0,0,0.48)] sm:max-h-[92dvh] sm:max-w-[440px] sm:rounded-2xl md:h-[620px] md:max-w-[860px] md:flex-row"
      >
        {/* YOUPI PG V2 DESKTOP LEFT SIDEBAR (Exact apps/checkout-portal 2-column layout) */}
        <aside className="hidden w-[290px] shrink-0 flex-col justify-between bg-gradient-to-b from-[#0b63e5] to-[#0957cb] p-5 text-white md:flex">
          <div className="space-y-4">
            {/* Merchant Brand Header */}
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border border-white/80 bg-[#14b8a6] text-lg font-extrabold text-white shadow-sm">
                {merchantInitial}
              </div>
              <div className="min-w-0">
                <p className="truncate text-base font-bold leading-tight text-white">
                  {merchantDisplayName}
                </p>
                <div className="mt-0.5 flex items-center gap-1 text-[11.5px] font-semibold text-white/95">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
                  <span>YouPI PG Trusted Business</span>
                </div>
              </div>
            </div>

            {/* Social Proof Strip */}
            <div className="flex items-center gap-2 rounded-lg bg-black/15 px-3 py-2 text-[11.5px] font-medium text-white/95">
              <ShoppingCart className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Verified NPCI UPI Gateway</span>
            </div>

            {/* Price Summary Card (No UPI ID exposed in sidebar per YouPI PG contract) */}
            <div className="rounded-xl bg-white p-4 text-slate-900 shadow-sm">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Price Summary
              </p>
              <p className="font-mono-tabular mt-1 text-2xl font-extrabold text-slate-900">
                {activeAmountDisplay}
              </p>
              <div className="mt-3 space-y-1 border-t border-slate-100 pt-2.5 text-[11.5px] text-slate-600">
                <p className="truncate font-semibold text-slate-800">{draw.name}</p>
                <p className="truncate text-slate-500">Prize: {draw.prizeTitle}</p>
                <p className="font-mono-tabular text-slate-600">
                  Tickets: {activeQtyDisplay} &times; {unitPriceLabel}
                </p>
              </div>
            </div>

            {/* User Identity Pill */}
            <div className="flex items-center justify-between rounded-xl bg-white/15 px-3.5 py-2.5 text-xs font-semibold text-white">
              <div className="flex min-w-0 items-center gap-2">
                <UserIcon className="h-4 w-4 shrink-0" />
                <span className="truncate">Using as {displayName}</span>
              </div>
            </div>
          </div>

          <div className="space-y-2 border-t border-white/15 pt-4 text-[11px] text-white/85">
            <div className="flex items-center gap-1.5 font-semibold text-white">
              <Lock className="h-3.5 w-3.5 text-emerald-300" />
              <span>Secured by YouPI PG V2</span>
            </div>
            <p className="leading-relaxed text-white/75">
              Zero platform convenience fee. Direct NPCI UPI &amp; bank-verified ticket issuance.
            </p>
          </div>
        </aside>

        {/* RIGHT / MAIN CHECKOUT COLUMN */}
        <div className="flex min-h-0 flex-1 flex-col bg-white">
          {/* MOBILE YOUPI BLUE HEADER */}
          <header className="shrink-0 bg-gradient-to-b from-[#0b63e5] to-[#0957cb] text-white md:hidden">
            <div className="mx-auto mt-2 h-1 w-9 rounded-full bg-white/45" />
            <div className="flex items-center justify-between gap-2 px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <button
                  type="button"
                  onClick={activeSession ? () => setActiveSession(null) : onClose}
                  disabled={busy || utrBusy}
                  aria-label="Back"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-white hover:bg-white/15 disabled:opacity-40"
                >
                  <ArrowLeft className="h-5 w-5" />
                </button>
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-white/80 bg-[#14b8a6] text-base font-extrabold text-white">
                  {merchantInitial}
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold leading-tight">{merchantDisplayName}</p>
                  <p className="mt-0.5 flex items-center gap-1 text-[11px] font-semibold text-white/95">
                    <ShieldCheck className="h-3 w-3 text-emerald-300" />
                    <span>YouPI PG Trusted</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                disabled={busy || utrBusy}
                aria-label="Close YouPI checkout"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/20 text-white hover:bg-white/30 disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex items-center justify-between bg-black/15 px-4 py-1.5 text-[11px] font-medium">
              <span className="truncate">{draw.name}</span>
              <span className="font-mono-tabular shrink-0 font-bold">{activeAmountDisplay}</span>
            </div>
          </header>

          {/* DESKTOP TOP BAR */}
          <div className="hidden shrink-0 items-center justify-between border-b border-slate-100 px-6 py-3.5 md:flex">
            <div className="flex items-center gap-2.5">
              {activeSession && (
                <button
                  type="button"
                  onClick={() => setActiveSession(null)}
                  disabled={busy || utrBusy}
                  className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100"
                  aria-label="Back to quantity"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
              )}
              <h2 className="text-[17px] font-bold tracking-tight text-slate-900">
                {activeSession ? 'UPI QR Payment' : 'Payment Options'}
              </h2>
            </div>
            <div className="flex items-center gap-2.5">
              {activeSession && (
                <div className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-3 py-1 text-xs font-bold text-slate-700">
                  <Clock className="h-3.5 w-3.5 text-[#0b63e5]" />
                  <span className="font-mono-tabular">{timerLabel}</span>
                </div>
              )}
              <button
                type="button"
                onClick={onClose}
                disabled={busy || utrBusy}
                aria-label="Close YouPI checkout"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* SCROLLABLE CHECKOUT BODY (WHITE SURFACE) */}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-white px-4 py-4 sm:px-6">
            {!isOnline && (
              <div className="mb-3.5 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <div>
                  <p className="font-bold">Internet Disconnected</p>
                  <p className="mt-0.5 text-amber-800">
                    Your YouPI PG order is preserved safely. Reconnect to sync status or submit UTR.
                  </p>
                </div>
              </div>
            )}

            {/* UPI Server Health / Observer Strip (exact YouPI PG health strip style) */}
            {ticketPrice > 0 && (
              <div
                className={`mb-3.5 flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold ${
                  gatewayState.checkFailed || !gatewayState.configured
                    ? 'border-amber-200 bg-amber-50 text-amber-900'
                    : gatewayState.liveReachable === false
                      ? 'border-red-200 bg-red-50 text-red-900'
                      : 'border-[#bbf7d0] bg-[#f0fdf4] text-[#166534]'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      gatewayState.configured && gatewayState.liveReachable !== false
                        ? 'animate-pulse bg-[#16a34a]'
                        : 'bg-amber-500'
                    }`}
                  />
                  <span className="truncate">
                    {!gatewayState.checked
                      ? 'Checking YouPI PG UPI gateway...'
                      : gatewayState.configured
                        ? gatewayState.mode === 'external_portal'
                          ? 'YouPI PG V2 Portal Connected'
                          : 'YouPI PG Direct UPI · Live QR Ready'
                        : 'YouPI PG UPI Setup Required'}
                  </span>
                </div>
                {gatewayState.checked && (gatewayState.checkFailed || !gatewayState.configured) && (
                  <button
                    type="button"
                    onClick={() => void checkGatewayStatus(0)}
                    className="shrink-0 rounded-md border border-amber-300 bg-white px-2 py-0.5 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
                  >
                    Retry
                  </button>
                )}
              </div>
            )}

            {ticketPrice > 0 &&
              gatewayState.checked &&
              !gatewayState.checkFailed &&
              !gatewayState.configured && (
                <div className="mb-3.5 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <div>
                    <p className="font-bold">Merchant UPI VPA / YouPI Portal Not Configured</p>
                    <p className="mt-0.5 leading-relaxed text-amber-800">
                      Configure Merchant UPI VPA in{' '}
                      <span className="font-semibold">Admin Panel &rarr; K. Site Settings</span> or
                      set <span className="font-mono-tabular font-semibold">YOUPI_PG_VPA</span> /{' '}
                      <span className="font-mono-tabular font-semibold">YOUPI_PG_API_URL</span> in
                      Secrets.
                    </p>
                  </div>
                </div>
              )}

            {pendingReconcileOrder && !activeSession && (
              <div className="mb-3.5 rounded-xl border border-blue-200 bg-[#eff6ff] p-3.5 text-xs text-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold text-[#1e3a8a]">
                    Pending Order ({pendingReconcileOrder.orderId})
                  </p>
                  <span className="rounded-full bg-white px-2.5 py-0.5 text-[10px] font-bold uppercase text-[#0b63e5] shadow-xs">
                    {pendingReconcileOrder.utrSubmitted ? 'UTR Submitted' : 'Awaiting UTR'}
                  </span>
                </div>
                <p className="mt-1 text-slate-600">
                  {recoveryNotice ||
                    'Your active YouPI PG UPI order is saved. Click verify to sync or resume payment.'}
                </p>
                <button
                  type="button"
                  disabled={busy || !isOnline}
                  onClick={() => void reconcileOrderById(pendingReconcileOrder.orderId, false)}
                  className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-[#0b63e5] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-[#0957cb] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                  <span>Verify Payment Status</span>
                </button>
              </div>
            )}

            {error && (
              <div className="mb-3.5 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                <span>{error}</span>
              </div>
            )}

            {recoveryNotice && (
              <div className="mb-3.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-900">
                {recoveryNotice}
              </div>
            )}

            {/* VIEW A: ACTIVE YOUPI PG V2 CHECKOUT SESSION */}
            {activeSession ? (
              <div className="space-y-3.5">
                {/* Mobile section + countdown header */}
                <div className="flex items-center justify-between md:hidden">
                  <span className="text-xs font-bold text-slate-700">Scan &amp; Pay via UPI</span>
                  <div className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-[11px] font-bold text-slate-700">
                    <Clock className="h-3 w-3 text-[#0b63e5]" />
                    <span className="font-mono-tabular">{timerLabel}</span>
                  </div>
                </div>

                {/* Portal Mode Switch if External YouPI Portal URL exists */}
                {activeSession.checkoutUrl && (
                  <div className="flex items-center justify-between rounded-xl border border-blue-200 bg-[#eff6ff] p-2.5 text-xs">
                    <span className="font-semibold text-[#1e3a8a]">
                      {useEmbeddedPortalView
                        ? 'Hosted YouPI PG V2 Checkout Portal'
                        : 'Direct NPCI UPI QR & UTR View'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setUseEmbeddedPortalView((v) => !v)}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#0b63e5] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#0957cb]"
                    >
                      <ExternalLink className="h-3 w-3" />
                      <span>
                        {useEmbeddedPortalView ? 'Switch to QR + UTR' : 'Open Hosted Portal'}
                      </span>
                    </button>
                  </div>
                )}

                {useEmbeddedPortalView && activeSession.checkoutUrl ? (
                  <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
                    <iframe
                      src={`${activeSession.checkoutUrl}${activeSession.checkoutUrl.includes('?') ? '&' : '?'}embedded=1`}
                      title="YouPI PG V2 Hosted Checkout"
                      className="h-[410px] w-full border-0"
                      allow="payment *"
                    />
                  </div>
                ) : (
                  <>
                    {/* Official .ypg-qr-card-container Card */}
                    {activeSession.upiUri && (
                      <div className="flex flex-col gap-4 rounded-2xl border border-[#eef2f6] bg-[#f8fafc] p-4 sm:flex-row sm:items-center">
                        <div className="mx-auto sm:mx-0">
                          <YoupiQrBox uri={activeSession.upiUri} />
                        </div>

                        <div className="min-w-0 flex-1 space-y-2.5">
                          <p className="text-sm font-bold leading-snug text-slate-900">
                            Scan with any UPI app
                          </p>

                          {/* Official UPI Brand App Logos Row */}
                          <div className="flex flex-wrap items-center gap-1.5">
                            {YOUPI_UPI_PROVIDERS.slice(0, 6).map((app) => {
                              const href = activeSession.payeeVpa
                                ? buildUpiIntentUri({
                                    payeeVpa: activeSession.payeeVpa,
                                    payeeName: activeSession.payeeName,
                                    amountPaise: BigInt(activeSession.amountPaise || '0'),
                                    transactionRef: activeSession.orderId,
                                    transactionNote: `${draw.name} x${activeSession.quantity}`,
                                    currency: activeSession.currency,
                                    packageName: app.packageName,
                                  })
                                : undefined;

                              return href ? (
                                <a
                                  key={app.id}
                                  href={href}
                                  onClick={() => setSelectedUpiApp(app.shortName)}
                                  title={`Pay with ${app.name}`}
                                  className="inline-flex h-7 w-7 items-center justify-center overflow-hidden rounded-full border border-slate-200 bg-white shadow-xs transition-transform hover:scale-110"
                                >
                                  <Image
                                    src={app.iconPath}
                                    alt={app.name}
                                    width={24}
                                    height={24}
                                    className="h-6 w-6 object-contain"
                                  />
                                </a>
                              ) : (
                                <span
                                  key={app.id}
                                  className="inline-flex h-7 w-7 items-center justify-center overflow-hidden rounded-full border border-slate-200 bg-white shadow-xs"
                                >
                                  <Image
                                    src={app.iconPath}
                                    alt={app.name}
                                    width={24}
                                    height={24}
                                    className="h-6 w-6 object-contain"
                                  />
                                </span>
                              );
                            })}
                          </div>

                          <div className="inline-flex items-center gap-1 rounded-full bg-[#e6f9f0] px-2.5 py-0.5 text-[11px] font-bold text-[#0d9f67]">
                            <CheckCircle2 className="h-3 w-3" />
                            <span>Zero Fee · NPCI Verified</span>
                          </div>

                          {activeSession.payeeVpa && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono-tabular max-w-[170px] truncate rounded-md bg-[#edf2f7] px-2 py-1 text-[11px] font-semibold text-slate-700">
                                {activeSession.payeeVpa}
                              </span>
                              <button
                                type="button"
                                onClick={() => void handleCopyText(activeSession.payeeVpa!, 'vpa')}
                                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10.5px] font-bold transition-colors ${
                                  copiedField === 'vpa'
                                    ? 'border-[#10b981] bg-[#10b981] text-white'
                                    : 'border-slate-300 bg-white text-slate-700 hover:border-[#0b63e5] hover:text-[#0b63e5]'
                                }`}
                              >
                                {copiedField === 'vpa' ? (
                                  <>
                                    <Check className="h-3 w-3" />
                                    <span>Copied</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3 w-3" />
                                    <span>Copy UPI ID</span>
                                  </>
                                )}
                              </button>
                            </div>
                          )}

                          {/* Tap to Launch Android UPI App Buttons */}
                          {activeSession.payeeVpa && (
                            <div className="grid grid-cols-4 gap-1.5 pt-0.5">
                              {YOUPI_UPI_PROVIDERS.slice(0, 4).map((app) => {
                                const intentHref = buildUpiIntentUri({
                                  payeeVpa: activeSession.payeeVpa!,
                                  payeeName: activeSession.payeeName,
                                  amountPaise: BigInt(activeSession.amountPaise || '0'),
                                  transactionRef: activeSession.orderId,
                                  transactionNote: `${draw.name} x${activeSession.quantity}`,
                                  currency: activeSession.currency,
                                  packageName: app.packageName,
                                });
                                return (
                                  <a
                                    key={app.id}
                                    href={intentHref}
                                    onClick={() => setSelectedUpiApp(app.shortName)}
                                    className="flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-white px-1.5 py-1.5 text-[10.5px] font-bold text-slate-700 hover:border-[#0b63e5] hover:text-[#0b63e5]"
                                  >
                                    <Smartphone className="h-3 w-3 shrink-0 text-[#0b63e5]" />
                                    <span className="truncate">{app.shortName}</span>
                                  </a>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Official 3-Step UPI Instructions Card */}
                    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-700 space-y-2">
                      <div className="flex items-start gap-2.5">
                        <span className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-[#eff6ff] text-[10.5px] font-extrabold text-[#0b63e5]">
                          1
                        </span>
                        <span>
                          Scan the QR code or tap GPay, PhonePe, Paytm, or BHIM to pay exactly{' '}
                          <strong className="font-mono-tabular text-slate-900">
                            {activeAmountDisplay}
                          </strong>
                          .
                        </span>
                      </div>
                      <div className="flex items-start gap-2.5">
                        <span className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-[#eff6ff] text-[10.5px] font-extrabold text-[#0b63e5]">
                          2
                        </span>
                        <span>
                          Copy the 12-digit UPI UTR / Transaction Reference from your payment
                          receipt and submit below.
                        </span>
                      </div>
                    </div>

                    {/* Manual UTR Panel (matching apps/checkout-portal/partials/footer.html) */}
                    {activeSession.utrSubmitted ? (
                      <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs">
                        <p className="flex items-center gap-1.5 font-bold text-emerald-900">
                          <ShieldCheck className="h-4 w-4 text-emerald-600" />
                          <span>Reference Submitted · Bank Verification Pending</span>
                        </p>
                        <p className="mt-1 text-emerald-800">
                          UTR{' '}
                          <span className="font-mono-tabular font-bold text-slate-900">
                            {activeSession.utrSubmitted}
                          </span>{' '}
                          is recorded. Once matched in the merchant bank statement, your tickets are
                          issued automatically.
                        </p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={busy || !isOnline}
                            onClick={() => void reconcileOrderById(activeSession.orderId, false)}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0957cb] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#0846a6] disabled:opacity-60"
                          >
                            <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                            <span>Check Payment Status</span>
                          </button>
                          <button
                            type="button"
                            onClick={onClose}
                            className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                          >
                            Track in Dashboard
                          </button>
                        </div>
                      </div>
                    ) : (
                      <form
                        onSubmit={handleSubmitUtr}
                        className="rounded-xl border border-slate-200 bg-[#f8fafc] p-3.5 space-y-2.5"
                      >
                        <label
                          htmlFor="manualUtrInput"
                          className="block text-xs font-bold text-slate-800"
                        >
                          UPI Transaction Reference (UTR)
                        </label>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <input
                            id="manualUtrInput"
                            type="text"
                            required
                            maxLength={35}
                            value={utrInput}
                            onChange={(e) => setUtrInput(e.target.value)}
                            placeholder="Enter 12-digit UTR (e.g. 435812345678)"
                            className="font-mono-tabular sm:col-span-2 rounded-lg border border-[#cbd5e1] bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#0b63e5] focus:outline-none"
                          />
                          <select
                            value={selectedUpiApp}
                            onChange={(e) => setSelectedUpiApp(e.target.value)}
                            aria-label="Select UPI app used"
                            className="rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-2 text-xs text-slate-800"
                          >
                            <option value="">UPI App</option>
                            {YOUPI_UPI_PROVIDERS.map((p) => (
                              <option key={p.id} value={p.shortName}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <button
                          type="submit"
                          disabled={utrBusy || !isOnline}
                          className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-lg bg-[#0957cb] px-4 py-2 text-xs font-bold text-white hover:bg-[#0846a6] disabled:opacity-60"
                        >
                          <CheckCircle2 className="h-4 w-4" />
                          <span>{utrBusy ? 'Submitting UTR...' : 'Submit UTR Reference'}</span>
                        </button>
                      </form>
                    )}
                  </>
                )}
              </div>
            ) : (
              /* VIEW B: PRE-SESSION PAYMENT OPTIONS & QUANTITY SELECTION (YOUPI PG LIGHT UI) */
              <form onSubmit={handleStartPaymentOrFree} className="space-y-4">
                {/* Active YouPI Payment Method Card */}
                {ticketPrice > 0 && (
                  <div className="rounded-xl border-2 border-[#0b63e5] bg-[#eff6ff]/60 p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Image
                          src="/youpi-icons/upi.svg"
                          alt="UPI"
                          width={34}
                          height={15}
                          className="h-4 w-auto object-contain"
                        />
                        <span className="text-sm font-bold text-slate-900">UPI QR &amp; Apps</span>
                      </div>
                      <span className="rounded-full bg-[#e6f9f0] px-2.5 py-0.5 text-[10.5px] font-bold text-[#0d9f67]">
                        Zero Fee
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600">
                      Scan &amp; Pay via GPay, PhonePe, Paytm, BHIM, CRED or any UPI app
                    </p>
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      {YOUPI_UPI_PROVIDERS.slice(0, 6).map((app) => (
                        <Image
                          key={app.id}
                          src={app.iconPath}
                          alt={app.name}
                          width={22}
                          height={22}
                          className="h-5 w-5 rounded-full border border-slate-200 bg-white object-contain"
                        />
                      ))}
                      <span className="ml-auto inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500">
                        <QrCode className="h-3.5 w-3.5 text-[#0b63e5]" />
                        <span>Dynamic NPCI QR</span>
                      </span>
                    </div>
                  </div>
                )}

                {/* Order & Draw Summary Card */}
                <div className="rounded-xl border border-slate-200 bg-[#f8fafc] p-3.5">
                  <div className="flex items-center justify-between gap-3 border-b border-slate-200 pb-2.5">
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                        Draw Entry &amp; Prize
                      </p>
                      <p className="truncate text-sm font-bold text-slate-900">{draw.prizeTitle}</p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-[11px] text-slate-500">Per Ticket</p>
                      <p className="font-mono-tabular text-base font-extrabold text-slate-900">
                        {unitPriceLabel}
                      </p>
                    </div>
                  </div>

                  <div className="mt-2.5 grid grid-cols-1 gap-1.5 text-[11.5px] text-slate-600 sm:grid-cols-2">
                    <div className="flex items-center gap-1.5">
                      <Clock className="h-3.5 w-3.5 shrink-0 text-[#0b63e5]" />
                      <span>Closing: {formatDrawTiming(draw.closingTime)}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#0d9f67]" />
                      <span>Result: {formatDrawTiming(draw.finalResultTime)}</span>
                    </div>
                  </div>
                </div>

                {/* Quantity Selector */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5">
                  <div>
                    <p className="text-xs font-bold text-slate-900">Select Ticket Quantity</p>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      Owned in draw:{' '}
                      <span className="font-mono-tabular font-bold text-slate-800">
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
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-800 hover:border-[#0b63e5] disabled:opacity-40"
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <span className="font-mono-tabular min-w-[2rem] text-center text-sm font-extrabold text-slate-900">
                        {effectiveQuantity}
                      </span>
                      <button
                        type="button"
                        disabled={busy || effectiveQuantity >= maxPurchasableNow}
                        onClick={() => setQuantity((q) => Math.min(maxPurchasableNow, q + 1))}
                        aria-label="Increase ticket quantity"
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-800 hover:border-[#0b63e5] disabled:opacity-40"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                  ) : (
                    <span className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-800">
                      {userAllowanceLeft <= 0 ? '10/10 Limit Reached' : 'Draw Closed'}
                    </span>
                  )}
                </div>

                {/* Terms & 18+ Voluntary Confirmation */}
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11.5px] leading-relaxed text-slate-600">
                  <input
                    type="checkbox"
                    checked={agreedVoluntary}
                    onChange={(e) => setAgreedVoluntary(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-[#0b63e5]"
                  />
                  <span>
                    I confirm I am 18+ years old, participating voluntarily, and agree to the{' '}
                    <a
                      href="/terms"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold text-[#0b63e5] underline"
                    >
                      Terms &amp; Non-Refundable Policy
                    </a>
                    .
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={
                    busy ||
                    !isOnline ||
                    maxPurchasableNow <= 0 ||
                    (ticketPrice > 0 &&
                      gatewayState.checked &&
                      !gatewayState.checkFailed &&
                      !gatewayState.configured)
                  }
                  className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-b from-[#0b63e5] to-[#0957cb] px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:brightness-105 disabled:opacity-55"
                >
                  <Lock className="h-4 w-4" />
                  <span>
                    {busy
                      ? statusLabel || 'Preparing YouPI PG Session...'
                      : maxPurchasableNow <= 0
                        ? userAllowanceLeft <= 0
                          ? 'Maximum 10 Tickets Reached'
                          : 'Draw Capacity Reached'
                        : ticketPrice > 0
                          ? `Continue to Pay ${totalPriceLabel} via YouPI PG`
                          : `Confirm & Generate ${effectiveQuantity} Free Ticket${effectiveQuantity > 1 ? 's' : ''}`}
                  </span>
                </button>
              </form>
            )}
          </div>

          {/* STICKY FOOTER & ORDER DETAILS DRAWER (matches apps/checkout-portal/partials/footer.html) */}
          <footer className="relative shrink-0 border-t border-slate-200 bg-white px-4 py-3 sm:px-6">
            {detailsDrawerOpen && (
              <div className="mb-3 rounded-xl border border-slate-200 bg-[#f8fafc] p-3 text-xs space-y-1.5">
                <div className="flex items-center justify-between font-bold text-slate-800">
                  <span>Order Summary</span>
                  <button
                    type="button"
                    onClick={() => setDetailsDrawerOpen(false)}
                    className="text-slate-500 hover:text-slate-900"
                    aria-label="Close details"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="flex items-center justify-between text-slate-600">
                  <span>Order Reference</span>
                  <button
                    type="button"
                    onClick={() => void handleCopyText(activeOrderRef, 'order')}
                    className="font-mono-tabular font-semibold text-slate-900 hover:text-[#0b63e5]"
                  >
                    {copiedField === 'order' ? 'Copied!' : activeOrderRef}
                  </button>
                </div>
                <div className="flex items-center justify-between text-slate-600">
                  <span>Merchant</span>
                  <span className="font-semibold text-slate-900">{merchantDisplayName}</span>
                </div>
                <div className="flex items-center justify-between text-slate-600">
                  <span>Platform &amp; Processing Fee</span>
                  <span className="font-bold text-[#0d9f67]">₹0.00 (Zero Fee)</span>
                </div>
                <div className="flex items-center justify-between border-t border-slate-200 pt-1.5 font-bold text-slate-900">
                  <span>Total Amount</span>
                  <span className="font-mono-tabular">{activeAmountDisplay}</span>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="font-mono-tabular text-lg font-extrabold text-slate-900">
                  {activeAmountDisplay}
                </span>
                <button
                  type="button"
                  onClick={() => setDetailsDrawerOpen((o) => !o)}
                  className="inline-flex items-center gap-1 text-xs font-bold text-[#0b63e5] hover:underline"
                >
                  <span>View Details</span>
                  {detailsDrawerOpen ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronUp className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>

              <div className="flex items-center gap-2">
                {activeSession && (
                  <button
                    type="button"
                    disabled={busy || !isOnline}
                    onClick={() => void reconcileOrderById(activeSession.orderId, false)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0957cb] px-3 py-2 text-xs font-bold text-white hover:bg-[#0846a6] disabled:opacity-55"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                    <span>Verify Payment</span>
                  </button>
                )}
                {!activeSession && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500">
                    <Lock className="h-3 w-3 text-[#0d9f67]" />
                    <span>Secured by YouPI PG</span>
                  </span>
                )}
              </div>
            </div>
          </footer>
        </div>
      </motion.div>
    </div>
  );
}
