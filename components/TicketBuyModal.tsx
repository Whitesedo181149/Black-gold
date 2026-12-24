'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  CreditCard,
  Lock,
  Minus,
  Plus,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Ticket,
  Wallet,
  WifiOff,
  X,
} from 'lucide-react';
import { usePlatform } from '@/components/PlatformProvider';
import {
  enterDemonstrationDraw,
  fetchUserPaymentTransactions,
  fetchUserTickets,
  markTransactionProcessing,
} from '@/lib/firestore-service';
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

interface StoredPendingOrder {
  orderId: string;
  drawId: string;
  quantity: number;
  amount: number;
  currency: string;
  createdAtMs: number;
  idempotencyKey?: string;
}

function getPendingOrderKey(uid: string): string {
  return `bg_pending_order_${uid}`;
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
  const storageKey = `bg_checkout_idem_${drawId}`;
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
    window.sessionStorage.removeItem(`bg_checkout_idem_${drawId}`);
  } catch {
    // ignore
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
  const { user, isOnline, privateProfile, settings } = usePlatform();
  const [agreedVoluntary, setAgreedVoluntary] = useState(true);
  const [quantity, setQuantity] = useState(1);
  const [fetchedExistingCount, setFetchedExistingCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusLabel, setStatusLabel] = useState('');
  const [error, setError] = useState('');
  const [recoveryNotice, setRecoveryNotice] = useState('');
  const [pendingReconcileOrder, setPendingReconcileOrder] = useState<StoredPendingOrder | null>(
    () => readPendingOrderForDraw(uid, draw.drawId),
  );
  const [gatewayState, setGatewayState] = useState<{
    checked: boolean;
    configured: boolean;
    sdkInitialized: boolean;
    liveReachable: boolean | null;
    liveMessage?: string;
    checkFailed: boolean;
    mode: 'live' | 'test' | 'unconfigured';
  }>({
    checked: false,
    configured: false,
    sdkInitialized: false,
    liveReachable: null,
    checkFailed: false,
    mode: 'unconfigured',
  });

  const reconcileInFlightRef = useRef(false);

  const reconcileOrderById = useCallback(
    async (orderId: string, silentIfStillPending = false) => {
      if (!user || !orderId || reconcileInFlightRef.current) return;
      if (!isOnline) {
        setRecoveryNotice(
          'Internet disconnected. Your payment order is safely saved as Pending — reconnect to verify status automatically without paying again.',
        );
        return;
      }

      reconcileInFlightRef.current = true;
      setBusy(true);
      setError('');
      setStatusLabel('Checking actual payment status with Razorpay...');

      try {
        const token = await user.getIdToken();
        const res = await fetch('/api/razorpay/reconcile', {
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
            drawId: string;
            newStatus: string;
            needsTicketIssuance: boolean;
            razorpayPaymentId?: string;
            paymentMethod?: string;
            amountPaid?: number;
            currency: string;
            quantity: number;
            escalatedToAdmin: boolean;
            message: string;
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
          if (item.needsTicketIssuance && item.razorpayPaymentId) {
            setStatusLabel('Payment confirmed! Issuing your tickets safely...');
            const outcome = await enterDemonstrationDraw(
              uid,
              draw.drawId,
              displayName,
              {
                method: item.paymentMethod || 'RAZORPAY',
                ref: item.razorpayPaymentId,
                amount: item.amountPaid ?? (draw.ticketPrice || 0) * item.quantity,
                currency: item.currency || draw.currency || 'INR',
                razorpayOrderId: item.orderId,
                razorpayPaymentId: item.razorpayPaymentId,
              },
              item.quantity || 1,
            );
            clearPendingOrder(uid);
            clearCheckoutIdempotencyKey(draw.drawId);
            setPendingReconcileOrder(null);
            setStatusLabel('');
            onPurchased(outcome.ticket, outcome.drawClosedAutomatically, outcome.tickets);
            return;
          }
          clearPendingOrder(uid);
          clearCheckoutIdempotencyKey(draw.drawId);
          setPendingReconcileOrder(null);
          setRecoveryNotice('Payment verified and tickets were already issued cleanly.');
          return;
        }

        if (item.newStatus === 'PAYMENT_FAILED') {
          clearPendingOrder(uid);
          clearCheckoutIdempotencyKey(draw.drawId);
          setPendingReconcileOrder(null);
          setError(item.message || 'Previous payment attempt failed. You can safely retry.');
          return;
        }

        if (!silentIfStillPending || item.escalatedToAdmin) {
          setRecoveryNotice(
            item.message ||
              'Transaction is still pending confirmation with Razorpay. Please verify status before retrying payment.',
          );
        }
      } catch (err) {
        if (!silentIfStillPending) {
          setError(
            err instanceof Error
              ? err.message
              : 'Network interrupted while verifying payment. Please tap Verify Payment Status again.',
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
    let lastErrorMessage = 'Unable to verify gateway status right now. Check connection and retry.';
    for (let attempt = startAttempt; attempt < 2; attempt++) {
      try {
        const res = await fetch(`/api/razorpay/create-order?verify=1&_t=${Date.now()}`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) {
          lastErrorMessage = `Gateway status check returned HTTP ${res.status}. You can retry below or click Pay to test directly.`;
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 700));
            continue;
          }
          break;
        }
        const data = (await res.json()) as {
          configured?: boolean;
          sdkInitialized?: boolean;
          liveReachable?: boolean | null;
          liveMessage?: string;
          mode?: 'live' | 'test' | 'unconfigured';
        };
        setGatewayState({
          checked: true,
          configured: Boolean(data.configured),
          sdkInitialized: Boolean(data.sdkInitialized),
          liveReachable: typeof data.liveReachable === 'boolean' ? data.liveReachable : null,
          liveMessage: data.liveMessage,
          checkFailed: false,
          mode: data.mode || 'unconfigured',
        });
        return;
      } catch {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 700));
          continue;
        }
      }
    }

    setGatewayState({
      checked: true,
      configured: false,
      sdkInitialized: false,
      liveReachable: null,
      checkFailed: true,
      liveMessage: lastErrorMessage,
      mode: 'unconfigured',
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/razorpay/create-order?verify=1&_t=${Date.now()}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return res.json();
      })
      .then(
        (data: {
          configured?: boolean;
          sdkInitialized?: boolean;
          liveReachable?: boolean | null;
          liveMessage?: string;
          mode?: 'live' | 'test' | 'unconfigured';
        }) => {
          if (cancelled) return;
          setGatewayState({
            checked: true,
            configured: Boolean(data.configured),
            sdkInitialized: Boolean(data.sdkInitialized),
            liveReachable: typeof data.liveReachable === 'boolean' ? data.liveReachable : null,
            liveMessage: data.liveMessage,
            checkFailed: false,
            mode: data.mode || 'unconfigured',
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

    // Check Firestore for any unresolved payment for this draw
    fetchUserPaymentTransactions(uid)
      .then((txs) => {
        if (cancelled) return;
        const unresolved = txs.find(
          (t) =>
            t.drawId === draw.drawId &&
            t.gateway === 'RAZORPAY' &&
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
          };
          savePendingOrderForDraw(uid, pending);
          setPendingReconcileOrder(pending);
          reconcileOrderById(unresolved.orderId, true);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [draw.drawId, uid, reconcileOrderById, checkGatewayStatus]);

  // Auto-reconcile pending payment immediately on reconnect AND poll directly via Razorpay API Key
  useEffect(() => {
    if (typeof window === 'undefined' || !pendingReconcileOrder) return;
    const orderId = pendingReconcileOrder.orderId;
    const onReconnect = () => {
      reconcileOrderById(orderId, true);
    };
    window.addEventListener('online', onReconnect);

    let pollCount = 0;
    const pollTimer = window.setInterval(() => {
      if (!isOnline || pollCount >= 12) return;
      pollCount += 1;
      reconcileOrderById(orderId, true);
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

  const handleConfirmPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError('');
    setRecoveryNotice('');
    setStatusLabel('');

    if (!isOnline) {
      setError(
        pendingReconcileOrder
          ? 'Internet connection is offline. Reconnect so we can verify your pending payment safely before retrying.'
          : 'Internet connection is offline. Please reconnect before starting payment.',
      );
      return;
    }

    if (pendingReconcileOrder) {
      await reconcileOrderById(pendingReconcileOrder.orderId, false);
      return;
    }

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

      const idempotencyKey = getOrCreateCheckoutIdempotencyKey(draw.drawId);
      setStatusLabel('Creating secure Razorpay order...');
      const orderRes = await fetch('/api/razorpay/create-order', {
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
        signal: AbortSignal.timeout(10000),
      });

      const orderData = (await orderRes.json()) as {
        freeEntry?: boolean;
        alreadyPaidPendingReconcile?: boolean;
        existingOrderId?: string;
        reusedPendingOrder?: boolean;
        keyId?: string;
        orderId?: string;
        amount?: number;
        currency?: string;
        quantity?: number;
        message?: string;
        error?: string;
      };

      if (!orderRes.ok) {
        throw new Error(orderData.error || 'Unable to create Razorpay payment order.');
      }

      if (orderData.alreadyPaidPendingReconcile && orderData.existingOrderId) {
        setRecoveryNotice(
          orderData.message ||
            'A completed payment from your previous session was found — verifying and issuing your tickets without charging you again.',
        );
        await reconcileOrderById(orderData.existingOrderId, false);
        return;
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

      const activePending: StoredPendingOrder = {
        orderId: orderData.orderId,
        drawId: draw.drawId,
        quantity: verifiedQty,
        amount: orderData.amount / 100,
        currency: orderData.currency || currency,
        createdAtMs: Date.now(),
        idempotencyKey,
      };
      savePendingOrderForDraw(uid, activePending);
      setPendingReconcileOrder(activePending);

      // Transition order to PAYMENT_PROCESSING right before opening gateway popup
      void markTransactionProcessing(orderData.orderId);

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
          idempotencyKey,
        },
        theme: {
          color: '#d4af37',
        },
        modal: {
          ondismiss: () => {
            setBusy(false);
            setStatusLabel('');
            setRecoveryNotice(
              'Checkout window closed. If any money was debited, click Verify Payment Status before retrying so you are never charged twice.',
            );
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
              signal: AbortSignal.timeout(10000),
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
            clearPendingOrder(uid);
            clearCheckoutIdempotencyKey(draw.drawId);
            setPendingReconcileOrder(null);
            setStatusLabel('');
            onPurchased(outcome.ticket, outcome.drawClosedAutomatically, outcome.tickets);
          } catch (verifyErr) {
            setRecoveryNotice(
              'Connection interrupted while confirming your payment. Your transaction is safely saved as Pending — click "Verify Payment Status" below instead of paying again.',
            );
            setError(
              verifyErr instanceof Error
                ? verifyErr.message
                : 'Payment verification interrupted. Use Verify Payment Status below to sync cleanly.',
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
        setRecoveryNotice(
          'Payment did not complete. Click "Verify Payment Status" to reconcile or retry safely.',
        );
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

        {!isOnline && (
          <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-950/40 p-3.5 text-xs text-amber-200">
            <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <div>
              <p className="font-semibold text-amber-100">Internet Disconnected</p>
              <p className="mt-0.5 text-amber-100/90">
                Any in-progress order is preserved in Pending state. Once back online, payment status
                reconciles automatically with Razorpay before allowing another charge.
              </p>
            </div>
          </div>
        )}

        {pendingReconcileOrder && (
          <div className="mt-4 rounded-xl border border-[#d4af37]/45 bg-[#d4af37]/10 p-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold text-[#f3d27a]">
                Pending Payment Protection ({pendingReconcileOrder.orderId.slice(0, 18)}...)
              </p>
              <span className="rounded bg-black/50 px-2 py-0.5 text-[10px] font-semibold uppercase text-[#f8e59d]">
                Status Verification Required
              </span>
            </div>
            <p className="mt-1 text-[#d4d0c8]">
              {recoveryNotice ||
                'Your previous payment attempt is safely saved. Verify status with Razorpay first to claim paid tickets without paying twice.'}
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy || !isOnline}
                onClick={() => reconcileOrderById(pendingReconcileOrder.orderId, false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d4af37]/50 bg-[#d4af37]/20 px-3 py-1.5 text-[11px] font-semibold text-[#f3d27a] hover:bg-[#d4af37]/30 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                <span>Verify Payment Status</span>
              </button>
            </div>
          </div>
        )}

        {!pendingReconcileOrder && recoveryNotice && (
          <div className="mt-4 rounded-lg border border-[#d4af37]/40 bg-[#d4af37]/10 px-3.5 py-2.5 text-xs text-[#f8e59d]">
            {recoveryNotice}
          </div>
        )}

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
                {gatewayState.checked ? (
                  <span
                    className={`rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                      gatewayState.checkFailed
                        ? 'border border-amber-500/40 bg-amber-950/40 text-amber-200'
                        : gatewayState.configured && gatewayState.liveReachable === false
                          ? 'border border-red-500/40 bg-red-950/40 text-red-200'
                          : gatewayState.configured
                            ? 'border border-emerald-500/40 bg-emerald-950/40 text-emerald-300'
                            : 'border border-amber-500/40 bg-amber-950/40 text-amber-200'
                    }`}
                  >
                    {gatewayState.checkFailed
                      ? 'Retry Check'
                      : gatewayState.configured && gatewayState.liveReachable === false
                        ? 'Auth Error'
                        : gatewayState.configured
                          ? gatewayState.mode === 'live'
                            ? 'Live Ready'
                            : 'Test Mode Ready'
                          : 'Keys Required'}
                  </span>
                ) : (
                  <span className="rounded-md border border-white/15 bg-black/40 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#c9c5bc]">
                    Checking...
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

              {gatewayState.checked && gatewayState.configured && gatewayState.liveReachable !== false && (
                <p className="mt-2.5 text-[11px] text-[#a8a49c]">
                  Direct Razorpay API Key verification &amp; automatic pending-order recovery
                  enabled.
                </p>
              )}

              {gatewayState.checked && gatewayState.configured && gatewayState.liveReachable === false && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] leading-relaxed text-red-200">
                  <span>
                    {gatewayState.liveMessage ||
                      'Razorpay rejected the configured API credentials. Verify key_id & key_secret in Settings -> Secrets.'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void checkGatewayStatus(0)}
                    className="rounded border border-red-400/40 px-2 py-0.5 text-[10px] font-semibold text-red-100 hover:bg-red-950/50"
                  >
                    Recheck
                  </button>
                </div>
              )}

              {gatewayState.checked && gatewayState.checkFailed && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] leading-relaxed text-amber-200">
                  <span>{gatewayState.liveMessage}</span>
                  <button
                    type="button"
                    onClick={() => void checkGatewayStatus(0)}
                    className="rounded border border-amber-400/40 px-2 py-0.5 text-[10px] font-semibold text-amber-100 hover:bg-amber-950/50"
                  >
                    Recheck Gateway
                  </button>
                </div>
              )}

              {gatewayState.checked && !gatewayState.checkFailed && !gatewayState.configured && (
                <div className="mt-3 space-y-1.5 text-[11px] leading-relaxed text-amber-200">
                  <p>
                    Razorpay API keys are not detected by the running server yet. Verify{' '}
                    <span className="font-mono-tabular font-semibold">RAZORPAY_KEY_ID</span> and{' '}
                    <span className="font-mono-tabular font-semibold">RAZORPAY_KEY_SECRET</span> in
                    AI Studio Settings &rarr; Secrets (and redeploy/publish if you added them after
                    the last publish).
                  </p>
                  <button
                    type="button"
                    onClick={() => void checkGatewayStatus(0)}
                    className="rounded border border-amber-400/40 px-2 py-0.5 text-[10px] font-semibold text-amber-100 hover:bg-amber-950/50"
                  >
                    Recheck Status
                  </button>
                </div>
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
              !isOnline ||
              maxPurchasableNow <= 0 ||
              (ticketPrice > 0 &&
                gatewayState.checked &&
                !gatewayState.checkFailed &&
                !gatewayState.configured)
            }
            className="gold-cta-btn flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold disabled:opacity-60"
          >
            <Ticket className="h-4 w-4" />
            <span>
              {busy
                ? statusLabel || 'Processing Razorpay Payment...'
                : pendingReconcileOrder
                  ? 'Verify Pending Payment Status First'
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
