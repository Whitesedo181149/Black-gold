'use client';

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  Award,
  BadgeCheck,
  Bell,
  Calendar,
  Camera,
  CheckCircle2,
  Clock,
  CreditCard,
  History,
  Landmark,
  Laptop,
  LayoutDashboard,
  LifeBuoy,
  Lock,
  LogOut,
  MailCheck,
  Menu,
  RefreshCw,
  Search,
  Shield,
  Ticket,
  Trash2,
  Trophy,
  User as UserIcon,
  WifiOff,
  X,
} from 'lucide-react';
import { usePlatform } from '@/components/PlatformProvider';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import { AuthModal } from '@/components/AuthModal';
import { TicketPassModal } from '@/components/TicketPassModal';
import { TicketBuyModal } from '@/components/TicketBuyModal';
import { CountdownClock } from '@/components/CountdownClock';
import {
  calculateAgeFromDob,
  deleteAllUserAccountData,
  enterDemonstrationDraw,
  fetchUserNotifications,
  fetchUserPaymentTransactions,
  fetchUserSessions,
  fetchUserSupportRequests,
  fetchUserTickets,
  markNotificationRead,
  revokeOtherUserSessions,
  revokeUserSession,
  submitSupportRequest,
  updateUserBankDetails,
  updateUserProfileDetails,
} from '@/lib/firestore-service';
import { compressImageFile, formatDrawTiming, formatTicketPrice } from '@/lib/image-compress';
import { formatFirebaseAuthError } from '@/lib/firebase';
import { OFFICIAL_CONTACT_EMAIL } from '@/lib/default-cms';
import { INDIAN_STATES_AND_UTS } from '@/lib/india-states';
import type {
  AppNotification,
  DemonstrationDraw,
  PaymentLifecycleStatus,
  PaymentTransactionRecord,
  SupportRequest,
  TicketRecord,
  UserSessionRecord,
} from '@/lib/types';

function formatPaymentStatusLabel(status: PaymentLifecycleStatus): string {
  switch (status) {
    case 'PAYMENT_PENDING':
      return 'Payment Pending';
    case 'PAYMENT_PROCESSING':
      return 'Payment Processing';
    case 'PAYMENT_SUCCESSFUL':
      return 'Payment Successful';
    case 'PAYMENT_FAILED':
      return 'Payment Failed';
    case 'REFUND_INITIATED':
      return 'Refund Initiated';
    case 'REFUND_PROCESSING':
      return 'Refund Processing';
    case 'REFUND_COMPLETED':
      return 'Refund Completed';
    case 'REFUND_FAILED':
      return 'Refund Failed';
    default:
      return status;
  }
}

function getPaymentStatusBadgeClass(status: PaymentLifecycleStatus): string {
  switch (status) {
    case 'PAYMENT_SUCCESSFUL':
      return 'border-emerald-500/40 bg-emerald-950/40 text-emerald-300';
    case 'PAYMENT_FAILED':
    case 'REFUND_FAILED':
      return 'border-red-500/40 bg-red-950/40 text-red-200';
    case 'REFUND_COMPLETED':
      return 'border-sky-500/40 bg-sky-950/40 text-sky-200';
    case 'REFUND_INITIATED':
    case 'REFUND_PROCESSING':
      return 'border-amber-500/40 bg-amber-950/40 text-amber-200';
    default:
      return 'border-[#d4af37]/40 bg-[#d4af37]/15 text-[#f3d27a]';
  }
}

type DashboardTab =
  | 'overview'
  | 'tickets'
  | 'draws'
  | 'history'
  | 'results'
  | 'rewards'
  | 'notifications'
  | 'profile'
  | 'bank'
  | 'security'
  | 'support';

const SIDEBAR_ITEMS: Array<{
  id: DashboardTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'tickets', label: 'My Tickets', icon: Ticket },
  { id: 'draws', label: 'Available Draws', icon: Calendar },
  { id: 'history', label: 'Transactions & History', icon: History },
  { id: 'results', label: 'Draw Results', icon: Trophy },
  { id: 'rewards', label: 'Milestones', icon: Award },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'profile', label: 'My Profile', icon: UserIcon },
  { id: 'bank', label: 'Bank Details', icon: Landmark },
  { id: 'security', label: 'Security Settings', icon: Shield },
  { id: 'support', label: 'Support Center', icon: LifeBuoy },
];

export default function UserDashboardPage() {
  const {
    user,
    authReady,
    isOnline,
    currentSessionId,
    isEmailVerified,
    publicUser,
    privateProfile,
    settings,
    draws,
    winners,
    openAuthModal,
    handleResendVerification,
    handleCheckEmailVerification,
    handleForgotPassword,
    handleSignOut,
    refreshPlatformData,
    refreshUserData,
  } = usePlatform();

  const bankSkipped = useSyncExternalStore(
    (onStoreChange) => {
      if (typeof window === 'undefined') return () => {};
      window.addEventListener('storage', onStoreChange);
      window.addEventListener('bg-bank-skip-change', onStoreChange);
      return () => {
        window.removeEventListener('storage', onStoreChange);
        window.removeEventListener('bg-bank-skip-change', onStoreChange);
      };
    },
    () => {
      if (!user?.uid || typeof window === 'undefined') return false;
      try {
        return window.localStorage.getItem(`bg_bank_skipped_${user.uid}`) === '1';
      } catch {
        return false;
      }
    },
    () => false,
  );

  const handleSkipBank = () => {
    if (user?.uid && typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(`bg_bank_skipped_${user.uid}`, '1');
        window.dispatchEvent(new Event('bg-bank-skip-change'));
      } catch {
        // ignore storage errors
      }
    }
    setActiveTab('overview');
  };

  const [activeTab, setActiveTab] = useState<DashboardTab>('overview');
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [tickets, setTickets] = useState<TicketRecord[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [supportRequests, setSupportRequests] = useState<SupportRequest[]>([]);
  const [paymentTransactions, setPaymentTransactions] = useState<PaymentTransactionRecord[]>([]);
  const [sessions, setSessions] = useState<UserSessionRecord[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [reconcilingOrderId, setReconcilingOrderId] = useState<string | null>(null);
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(null);

  // Ticket filtering/sorting
  const [ticketQuery, setTicketQuery] = useState('');
  const [ticketStatusFilter, setTicketStatusFilter] = useState<'ALL' | 'ACTIVE' | 'FINALIZED'>('ALL');
  const [ticketSort, setTicketSort] = useState<'NEWEST' | 'ID_ASC'>('NEWEST');
  const [selectedTicket, setSelectedTicket] = useState<TicketRecord | null>(null);
  const [checkoutDraw, setCheckoutDraw] = useState<DemonstrationDraw | null>(null);

  // Action feedback
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Profile form overrides
  const [profileEdits, setProfileEdits] = useState<{
    displayName?: string;
    fullName?: string;
    mobileNumber?: string;
    dateOfBirth?: string;
    stateName?: string;
    city?: string;
    photoUrl?: string;
    twoFactorEnabled?: boolean;
  }>({});
  const [savingProfile, setSavingProfile] = useState(false);

  const [bankEdits, setBankEdits] = useState<{
    bankHolderName?: string;
    bankCifNumber?: string;
    bankAccountNumber?: string;
    bankIfscCode?: string;
    bankName?: string;
    bankBranch?: string;
  }>({});
  const [savingBank, setSavingBank] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deletedBanner, setDeletedBanner] = useState('');

  const displayName = profileEdits.displayName ?? publicUser?.displayName ?? '';
  const fullName = profileEdits.fullName ?? privateProfile?.fullName ?? '';
  const mobileNumber = profileEdits.mobileNumber ?? privateProfile?.mobileNumber ?? '';
  const dateOfBirth = profileEdits.dateOfBirth ?? privateProfile?.dateOfBirth ?? '';
  const stateName = profileEdits.stateName ?? privateProfile?.state ?? '';
  const city = profileEdits.city ?? privateProfile?.city ?? '';
  const photoUrl = profileEdits.photoUrl ?? publicUser?.photoUrl ?? user?.photoURL ?? '';
  const twoFactorEnabled =
    profileEdits.twoFactorEnabled ?? Boolean(privateProfile?.twoFactorEnabled);

  const bankHolderName =
    bankEdits.bankHolderName ?? privateProfile?.bankHolderName ?? fullName ?? '';
  const bankCifNumber = bankEdits.bankCifNumber ?? privateProfile?.bankCifNumber ?? '';
  const bankAccountNumber =
    bankEdits.bankAccountNumber ?? privateProfile?.bankAccountNumber ?? '';
  const bankIfscCode = bankEdits.bankIfscCode ?? privateProfile?.bankIfscCode ?? '';
  const bankName = bankEdits.bankName ?? privateProfile?.bankName ?? '';
  const bankBranch = bankEdits.bankBranch ?? privateProfile?.bankBranch ?? '';

  // Support form state
  const [supportSubject, setSupportSubject] = useState('');
  const [supportMessage, setSupportMessage] = useState('');
  const [sendingSupport, setSendingSupport] = useState(false);

  // Email verification gate actions
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyFeedback, setVerifyFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const id = setInterval(() => {
      setResendCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(id);
  }, [resendCooldown]);

  const loadDashboardData = useCallback(async () => {
    if (!user || !isEmailVerified) return;
    setLoadingData(true);
    try {
      const [t, n, s, ptx, sess] = await Promise.all([
        fetchUserTickets(user.uid),
        fetchUserNotifications(user.uid),
        fetchUserSupportRequests(user.uid),
        fetchUserPaymentTransactions(user.uid).catch(() => [] as PaymentTransactionRecord[]),
        fetchUserSessions(user.uid).catch(() => [] as UserSessionRecord[]),
      ]);
      setTickets(t);
      setNotifications(n);
      setSupportRequests(s);
      setPaymentTransactions(ptx);
      setSessions(sess);
    } catch (err) {
      console.error('Failed to load user dashboard data:', err);
    } finally {
      setLoadingData(false);
    }
  }, [user, isEmailVerified]);

  useEffect(() => {
    if (!authReady || !user || !isEmailVerified) return;
    let cancelled = false;
    Promise.all([
      fetchUserTickets(user.uid),
      fetchUserNotifications(user.uid),
      fetchUserSupportRequests(user.uid),
      fetchUserPaymentTransactions(user.uid).catch(() => [] as PaymentTransactionRecord[]),
      fetchUserSessions(user.uid).catch(() => [] as UserSessionRecord[]),
    ])
      .then(([t, n, s, ptx, sess]) => {
        if (cancelled) return;
        setTickets(t);
        setNotifications(n);
        setSupportRequests(s);
        setPaymentTransactions(ptx);
        setSessions(sess);
      })
      .catch((err) => {
        console.error('Failed to load user dashboard data:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [authReady, user, isEmailVerified]);

  const handleVerifyPaymentStatus = useCallback(
    async (orderId?: string) => {
      if (!user) return;
      if (!isOnline) {
        setFeedback({
          type: 'err',
          text: 'You are currently offline. Reconnect to the internet to verify payment status with Youpi PG.',
        });
        return;
      }
      setReconcilingOrderId(orderId || 'ALL');
      setFeedback(null);
      try {
        const token = await user.getIdToken();
        const res = await fetch('/api/youpi-pg/reconcile', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(orderId ? { orderId } : { sweepAllPending: true }),
          signal: AbortSignal.timeout(12000),
        });
        const data = (await res.json()) as {
          results?: Array<{
            orderId: string;
            drawId: string;
            newStatus: PaymentLifecycleStatus;
            needsTicketIssuance: boolean;
            youpiPaymentId?: string;
            utrNumber?: string;
            paymentMethod?: string;
            amountPaid?: number;
            currency: string;
            quantity: number;
            message: string;
          }>;
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || 'Unable to verify payment status.');
        }

        const results = data.results || [];
        let issuedCount = 0;
        for (const item of results) {
          const paymentRef = item.utrNumber || item.youpiPaymentId || item.orderId;
          if (item.newStatus === 'PAYMENT_SUCCESSFUL' && item.needsTicketIssuance) {
            await enterDemonstrationDraw(
              user.uid,
              item.drawId,
              publicUser?.displayName || user.displayName || 'Participant',
              {
                method: item.paymentMethod || 'YOUPI_UPI',
                ref: paymentRef,
                amount: item.amountPaid ?? 0,
                currency: item.currency || 'INR',
                youpiOrderId: item.orderId,
                youpiPaymentId: item.youpiPaymentId || paymentRef,
                utrNumber: item.utrNumber,
              },
              item.quantity || 1,
            );
            issuedCount += item.quantity || 1;
          }
        }

        await Promise.all([loadDashboardData(), refreshPlatformData()]);
        if (issuedCount > 0) {
          setFeedback({
            type: 'ok',
            text: `Verified payment with Youpi PG and safely issued ${issuedCount} ticket(s) without charging you again.`,
          });
        } else if (results.length > 0) {
          setFeedback({
            type: results[0].newStatus === 'PAYMENT_FAILED' ? 'err' : 'ok',
            text: results[0].message,
          });
        } else {
          setFeedback({
            type: 'ok',
            text: 'All transactions are already up to date.',
          });
        }
      } catch (err) {
        setFeedback({
          type: 'err',
          text: err instanceof Error ? err.message : 'Unable to reconcile transaction status.',
        });
      } finally {
        setReconcilingOrderId(null);
      }
    },
    [user, isOnline, publicUser, loadDashboardData, refreshPlatformData],
  );

  const filteredTickets = useMemo(() => {
    const q = ticketQuery.trim().toLowerCase();
    const list = tickets.filter((t) => {
      if (ticketStatusFilter !== 'ALL' && t.ticketStatus !== ticketStatusFilter) return false;
      if (!q) return true;
      return (
        t.ticketId.toLowerCase().includes(q) ||
        t.drawId.toLowerCase().includes(q) ||
        t.drawName.toLowerCase().includes(q)
      );
    });
    if (ticketSort === 'ID_ASC') {
      return [...list].sort((a, b) => a.ticketId.localeCompare(b.ticketId));
    }
    return [...list].reverse();
  }, [tickets, ticketQuery, ticketStatusFilter, ticketSort]);

  const stats = useMemo(() => {
    const activeDraws = draws.filter((d) => d.status === 'ACTIVE').length;
    const completedDraws = draws.filter((d) => d.status === 'COMPLETED').length;
    const pendingResults = tickets.filter((t) => t.resultStatus === 'PENDING').length;
    const winningTickets = tickets.filter((t) =>
      ['WINNER_1ST', 'WINNER_2ND', 'WINNER_3RD'].includes(t.resultStatus),
    );
    return {
      totalTickets: tickets.length,
      activeDraws,
      completedDraws,
      pendingResults,
      winnerStatus:
        winningTickets.length > 0
          ? `${winningTickets.length} Simulated Position`
          : 'No Simulated Selection Yet',
    };
  }, [tickets, draws]);

  const handleOpenBuyCheckout = (draw: DemonstrationDraw) => {
    if (!user) {
      openAuthModal('signin');
      return;
    }
    if (!isEmailVerified || publicUser?.verifiedStatus !== 'VERIFIED' || !publicUser?.isAdultConfirmed) {
      openAuthModal('verify');
      return;
    }
    setFeedback(null);
    setCheckoutDraw(draw);
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFeedback(null);
    try {
      const compressed = await compressImageFile(file, 200, 0.8, 85000);
      setProfileEdits((p) => ({ ...p, photoUrl: compressed }));
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to process image.',
      });
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setFeedback(null);
    if (dateOfBirth && calculateAgeFromDob(dateOfBirth) < 18) {
      setFeedback({
        type: 'err',
        text: '18+ eligibility requirement: Date of Birth must verify age 18 or older.',
      });
      return;
    }
    setSavingProfile(true);
    try {
      await updateUserProfileDetails(user.uid, {
        displayName,
        fullName,
        mobileNumber,
        dateOfBirth,
        state: stateName,
        city,
        twoFactorEnabled,
        ...(profileEdits.photoUrl !== undefined ? { photoUrl: profileEdits.photoUrl } : {}),
      });
      await refreshUserData();
      setFeedback({ type: 'ok', text: 'Participant profile updated securely.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update profile.',
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSaveBankDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setFeedback(null);
    setSavingBank(true);
    try {
      await updateUserBankDetails(user.uid, {
        bankHolderName,
        bankCifNumber,
        bankAccountNumber,
        bankIfscCode,
        bankName,
        bankBranch,
      });
      await refreshUserData();
      setFeedback({ type: 'ok', text: 'Bank account details saved securely.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update bank details.',
      });
    } finally {
      setSavingBank(false);
    }
  };

  const handleDeleteAllDetails = async () => {
    if (!user) return;
    setDeletingAccount(true);
    setFeedback(null);
    try {
      const outcome = await deleteAllUserAccountData(user.uid);
      setTickets([]);
      setNotifications([]);
      setSupportRequests([]);
      setConfirmDeleteOpen(false);
      if (outcome.requiresRecentLogin) {
        await handleSignOut();
      }
      setDeletedBanner(
        outcome.requiresRecentLogin
          ? 'All of your profile, bank details, and personal data have been permanently deleted from BLACK GOLD. You have been signed out cleanly.'
          : 'Your account and all personal & bank details have been permanently deleted from BLACK GOLD.',
      );
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to delete your account details.',
      });
    } finally {
      setDeletingAccount(false);
    }
  };

  const handleSupportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSendingSupport(true);
    setFeedback(null);
    try {
      await submitSupportRequest(
        user.uid,
        privateProfile?.email || user.email || '',
        supportSubject,
        supportMessage,
      );
      setSupportSubject('');
      setSupportMessage('');
      setFeedback({ type: 'ok', text: 'Support inquiry submitted to the BLACK GOLD team.' });
      await loadDashboardData();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to submit inquiry.',
      });
    } finally {
      setSendingSupport(false);
    }
  };

  const unreadNotifCount = notifications.filter((n) => !n.read).length;

  return (
    <>
      <SiteHeader />
      <AuthModal />
      <TicketBuyModal
        draw={checkoutDraw}
        uid={user?.uid ?? null}
        displayName={publicUser?.displayName || user?.displayName || 'Participant'}
        existingDrawTicketCount={
          checkoutDraw ? tickets.filter((t) => t.drawId === checkoutDraw.drawId).length : 0
        }
        onClose={() => setCheckoutDraw(null)}
        onPurchased={async (ticket, drawClosedAutomatically, allTickets) => {
          setCheckoutDraw(null);
          setSelectedTicket(ticket);
          const count = allTickets?.length || 1;
          const ticketLabel =
            count > 1
              ? `${count} tickets (${allTickets![0].ticketId} – ${allTickets![count - 1].ticketId})`
              : `Ticket ${ticket.ticketId}`;
          setFeedback({
            type: 'ok',
            text: drawClosedAutomatically
              ? `${ticketLabel} purchased! Capacity reached — 2-hour verification countdown started.`
              : `${ticketLabel} purchased and generated for ${ticket.drawName}.`,
          });
          await Promise.all([loadDashboardData(), refreshPlatformData()]);
        }}
      />
      <TicketPassModal ticket={selectedTicket} onClose={() => setSelectedTicket(null)} />

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 lg:px-8">
        {!authReady ? (
          <div className="gold-border-surface rounded-2xl p-12 text-center text-sm text-[#a8a49c]">
            Synchronizing participant session...
          </div>
        ) : !user ? (
          <div className="gold-border-surface mx-auto max-w-xl rounded-2xl p-8 text-center sm:p-10">
            {deletedBanner && (
              <div className="mb-6 rounded-xl border border-emerald-500/40 bg-emerald-950/35 px-4 py-3 text-left text-xs text-emerald-200">
                {deletedBanner}
              </div>
            )}
            <Lock className="mx-auto h-10 w-10 text-[#d4af37]" />
            <h1 className="font-display mt-4 text-2xl font-bold text-[#f3f1eb]">
              Participant Sign-In Required
            </h1>
            <p className="mt-3 text-sm text-[#a8a49c]">
              Log in to your verified account or sign up as a new participant to access your BLACK
              GOLD Dashboard and tickets.
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => openAuthModal('signin')}
                className="rounded-xl border border-[#d4af37]/50 bg-black/50 px-6 py-3 text-sm font-semibold text-[#f3d27a] hover:bg-[#d4af37]/10"
              >
                Log In
              </button>
              <button
                type="button"
                onClick={() => openAuthModal('register')}
                className="gold-cta-btn rounded-xl px-6 py-3 text-sm font-semibold"
              >
                Sign Up
              </button>
            </div>
          </div>
        ) : !isEmailVerified ? (
          <div className="gold-border-surface mx-auto max-w-xl rounded-2xl p-8 text-center sm:p-10">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-[#d4af37]/50 bg-[#d4af37]/10">
              <MailCheck className="h-7 w-7 text-[#f3d27a]" />
            </div>
            <h1 className="font-display mt-4 text-2xl font-bold text-[#f3f1eb]">
              Verify Your Email to Unlock Dashboard
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-[#c9c5bc]">
              Your account is signed in as:
            </p>
            <p className="mx-auto mt-2 max-w-md break-all rounded-lg border border-white/10 bg-black/50 px-4 py-2 font-mono-tabular text-sm font-semibold text-[#f3d27a]">
              {user.email}
            </p>
            <p className="mt-3 text-xs leading-relaxed text-[#a8a49c]">
              Protected dashboard features are restricted until you click the verification link in
              your email inbox (check spam/junk folders as well).
            </p>

            {verifyFeedback && (
              <div
                className={`mt-4 rounded-xl border px-4 py-3 text-xs ${
                  verifyFeedback.type === 'ok'
                    ? 'border-[#d4af37]/50 bg-[#d4af37]/10 text-[#f8e59d]'
                    : 'border-red-500/40 bg-red-950/40 text-red-200'
                }`}
              >
                {verifyFeedback.text}
              </div>
            )}

            <div className="mt-6 space-y-3">
              <button
                type="button"
                disabled={verifyBusy}
                onClick={async () => {
                  setVerifyBusy(true);
                  setVerifyFeedback(null);
                  try {
                    const ok = await handleCheckEmailVerification();
                    if (!ok) {
                      setVerifyFeedback({
                        type: 'err',
                        text: 'Email is not verified yet. Open the link sent to your inbox first, then refresh.',
                      });
                    }
                  } catch (err) {
                    setVerifyFeedback({
                      type: 'err',
                      text: formatFirebaseAuthError(err),
                    });
                  } finally {
                    setVerifyBusy(false);
                  }
                }}
                className="gold-cta-btn flex w-full items-center justify-center gap-2 rounded-xl px-6 py-3 text-sm font-semibold disabled:opacity-60"
              >
                <RefreshCw className={`h-4 w-4 ${verifyBusy ? 'animate-spin' : ''}`} />
                <span>{verifyBusy ? 'Checking Verification...' : "I've Verified Email · Refresh Status"}</span>
              </button>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={verifyBusy || resendCooldown > 0}
                  onClick={async () => {
                    setVerifyBusy(true);
                    setVerifyFeedback(null);
                    try {
                      await handleResendVerification();
                      setResendCooldown(60);
                      setVerifyFeedback({
                        type: 'ok',
                        text: `Verification email resent to ${user.email}.`,
                      });
                    } catch (err) {
                      setVerifyFeedback({
                        type: 'err',
                        text: formatFirebaseAuthError(err),
                      });
                    } finally {
                      setVerifyBusy(false);
                    }
                  }}
                  className="rounded-xl border border-[#d4af37]/45 bg-[#d4af37]/10 px-4 py-2.5 text-xs font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20 disabled:opacity-50"
                >
                  {resendCooldown > 0
                    ? `Resend Email (${resendCooldown}s)`
                    : 'Resend Verification Email'}
                </button>

                <button
                  type="button"
                  disabled={verifyBusy}
                  onClick={async () => {
                    await handleSignOut();
                    openAuthModal('signin');
                  }}
                  className="rounded-xl border border-white/15 bg-black/40 px-4 py-2.5 text-xs font-semibold text-[#d4d0c8] hover:border-white/30 hover:text-white"
                >
                  Back to Login
                </button>
              </div>
            </div>

            <p className="mt-5 text-[11px] text-[#8d8980]">
              Support contact:{' '}
              <a
                href={`mailto:${settings.contactEmail || OFFICIAL_CONTACT_EMAIL}`}
                className="text-[#f3d27a] hover:underline"
              >
                {settings.contactEmail || OFFICIAL_CONTACT_EMAIL}
              </a>
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-5 lg:flex-row lg:gap-6">
            {/* Mobile Quick-Tab Strip & Drawer Toggle */}
            <div className="space-y-3 lg:hidden">
              <div className="flex items-center justify-between rounded-xl border border-white/10 bg-black/50 px-3.5 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="h-8 w-8 shrink-0 overflow-hidden rounded-full border border-[#d4af37]/60 bg-[#141418]">
                    {photoUrl ? (
                      <img src={photoUrl} alt="Avatar" className="h-full w-full object-cover" />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-[#e6c25a]">
                        <UserIcon className="h-4 w-4" />
                      </div>
                    )}
                  </div>
                  <span className="truncate text-sm font-semibold text-[#f3d27a]">
                    {SIDEBAR_ITEMS.find((i) => i.id === activeTab)?.label}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setSidebarOpen((p) => !p)}
                  aria-label={sidebarOpen ? 'Close dashboard menu' : 'Open dashboard menu'}
                  className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/10 text-[#f3f1eb]"
                >
                  {sidebarOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
                </button>
              </div>

              <div className="flex gap-2 overflow-x-auto pb-1">
                {SIDEBAR_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveTab(item.id);
                        setSidebarOpen(false);
                      }}
                      className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium whitespace-nowrap transition-colors ${
                        active
                          ? 'border-[#d4af37]/50 bg-[#d4af37]/15 text-[#f3d27a]'
                          : 'border-white/10 bg-black/45 text-[#c9c5bc] hover:text-white'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span>{item.label}</span>
                      {item.id === 'notifications' && unreadNotifCount > 0 && (
                        <span className="font-mono-tabular text-[10px] font-bold text-[#f3d27a]">
                          ({unreadNotifCount})
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Sidebar */}
            <aside
              className={`gold-border-surface w-full shrink-0 rounded-2xl p-4 lg:block lg:w-64 lg:self-start ${
                sidebarOpen ? 'block' : 'hidden'
              }`}
            >
              <div className="border-b border-white/10 pb-4">
                <div className="flex items-center gap-3">
                  <div className="h-11 w-11 shrink-0 overflow-hidden rounded-full border border-[#d4af37]/60 bg-[#141418]">
                    {photoUrl ? (
                      <img src={photoUrl} alt="Avatar" className="h-full w-full object-cover" />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-[#e6c25a]">
                        <UserIcon className="h-5 w-5" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-[#f3f1eb]">
                      {publicUser?.displayName || user.displayName}
                    </p>
                    <p className="truncate text-xs text-[#a8a49c]">{user.email}</p>
                  </div>
                </div>
                <div className="mt-2.5 flex items-center gap-2 text-[11px]">
                  <span className="text-emerald-400">EMAIL VERIFIED</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#a8a49c]">
                    {publicUser?.isAdultConfirmed ? '18+ Confirmed' : 'Age Unverified'}
                  </span>
                </div>
              </div>

              <nav className="mt-4 space-y-1">
                {SIDEBAR_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveTab(item.id);
                        setSidebarOpen(false);
                      }}
                      className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-left text-xs font-medium transition-colors ${
                        active
                          ? 'border border-[#d4af37]/40 bg-[#d4af37]/15 text-[#f3d27a]'
                          : 'text-[#c9c5bc] hover:bg-white/5 hover:text-white'
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon className="h-4 w-4 shrink-0" />
                        <span>{item.label}</span>
                      </span>
                      {item.id === 'notifications' && unreadNotifCount > 0 && (
                        <span className="font-mono-tabular text-[11px] text-[#f3d27a]">
                          {unreadNotifCount}
                        </span>
                      )}
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={handleSignOut}
                  className="mt-3 flex min-h-[44px] w-full items-center gap-2.5 rounded-xl border-t border-white/10 px-3.5 pt-3.5 pb-2 text-left text-xs font-medium text-red-300 hover:text-red-200"
                >
                  <LogOut className="h-4 w-4 shrink-0" />
                  <span>Logout</span>
                </button>
              </nav>
            </aside>

            {/* Main Viewport */}
            <div className="min-w-0 flex-1 space-y-6">
              {/* 18+ Profile Gate Banner */}
              {!publicUser?.isAdultConfirmed && (
                <div className="flex flex-col items-start justify-between gap-4 rounded-2xl border border-[#d4af37]/50 bg-[#d4af37]/10 p-5 sm:flex-row sm:items-center">
                  <div>
                    <p className="text-sm font-semibold text-[#f8e59d]">
                      Complete 18+ Age Confirmation
                    </p>
                    <p className="mt-1 text-xs text-[#d4d0c8]">
                      Your email is verified. Confirm your 18+ Date of Birth to participate
                      voluntarily in BLACK GOLD draws.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openAuthModal('verify')}
                    className="gold-cta-btn rounded-xl px-4 py-2 text-xs font-semibold whitespace-nowrap shrink-0"
                  >
                    Complete 18+ Profile
                  </button>
                </div>
              )}

              {/* Bank Account Setup Banner */}
              {publicUser?.isAdultConfirmed && !privateProfile?.bankAccountNumber && !bankSkipped && (
                <div className="flex flex-col items-start justify-between gap-4 rounded-2xl border border-[#d4af37]/50 bg-[#d4af37]/10 p-5 sm:flex-row sm:items-center">
                  <div>
                    <p className="text-sm font-semibold text-[#f8e59d]">
                      Add Bank Account Details (Optional)
                    </p>
                    <p className="mt-1 text-xs text-[#d4d0c8]">
                      Add your bank details now or skip and update anytime from your Dashboard.
                    </p>
                  </div>
                  <div className="flex w-full shrink-0 flex-wrap items-center gap-2 sm:w-auto">
                    <button
                      type="button"
                      onClick={handleSkipBank}
                      className="min-h-[40px] flex-1 rounded-xl border border-white/20 bg-black/40 px-4 py-2 text-xs font-semibold text-[#d4d0c8] transition-colors hover:text-white sm:flex-none"
                    >
                      Skip
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('bank')}
                      className="gold-cta-btn min-h-[40px] flex-1 rounded-xl px-4 py-2 text-xs font-semibold whitespace-nowrap sm:flex-none"
                    >
                      Add Bank Details
                    </button>
                  </div>
                </div>
              )}

              {!isOnline && (
                <div className="flex items-start gap-2.5 rounded-2xl border border-amber-500/45 bg-amber-950/35 p-4 text-xs text-amber-200">
                  <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <div>
                    <p className="font-semibold text-amber-100">Internet Connection Lost</p>
                    <p className="mt-0.5">
                      Offline mode active. Any pending Youpi PG UPI order will stay safe until your
                      connection returns.
                    </p>
                  </div>
                </div>
              )}

              {paymentTransactions.some(
                (t) =>
                  t.status === 'PAYMENT_PENDING' ||
                  t.status === 'PAYMENT_PROCESSING' ||
                  (t.status === 'PAYMENT_SUCCESSFUL' && !t.ticketsIssued),
              ) && (
                <div className="flex flex-col items-start justify-between gap-3 rounded-2xl border border-[#d4af37]/50 bg-[#d4af37]/10 p-4 sm:flex-row sm:items-center">
                  <div className="text-xs">
                    <p className="font-semibold text-[#f8e59d]">
                      Pending Payment Verification Detected
                    </p>
                    <p className="mt-0.5 text-[#d4d0c8]">
                      You have an unresolved or UTR-submitted payment order. Check its verification
                      status with Youpi PG before making a new purchase.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={reconcilingOrderId !== null || !isOnline}
                    onClick={() => handleVerifyPaymentStatus()}
                    className="gold-cta-btn inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${reconcilingOrderId ? 'animate-spin' : ''}`}
                    />
                    <span>Verify Pending Payments</span>
                  </button>
                </div>
              )}

              {feedback && (
                <div
                  className={`rounded-xl border px-4 py-3 text-xs ${
                    feedback.type === 'ok'
                      ? 'border-[#d4af37]/50 bg-[#d4af37]/10 text-[#f8e59d]'
                      : 'border-red-500/40 bg-red-950/40 text-red-200'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              {/* 1. OVERVIEW */}
              {activeTab === 'overview' && (
                <section className="space-y-6">
                  <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-5">
                    <div className="gold-border-surface rounded-xl p-3.5 sm:p-5">
                      <p className="text-[11px] text-[#a8a49c] sm:text-xs">My Total Tickets</p>
                      <p className="font-mono-tabular mt-1 text-xl font-bold text-[#f3f1eb] sm:mt-1.5 sm:text-2xl">
                        {stats.totalTickets}
                      </p>
                    </div>
                    <div className="gold-border-surface rounded-xl p-3.5 sm:p-5">
                      <p className="text-[11px] text-[#a8a49c] sm:text-xs">Active Draws</p>
                      <p className="font-mono-tabular mt-1 text-xl font-bold text-[#f3d27a] sm:mt-1.5 sm:text-2xl">
                        {stats.activeDraws}
                      </p>
                    </div>
                    <div className="gold-border-surface rounded-xl p-3.5 sm:p-5">
                      <p className="text-[11px] text-[#a8a49c] sm:text-xs">Completed Draws</p>
                      <p className="font-mono-tabular mt-1 text-xl font-bold text-[#f3f1eb] sm:mt-1.5 sm:text-2xl">
                        {stats.completedDraws}
                      </p>
                    </div>
                    <div className="gold-border-surface rounded-xl p-3.5 sm:p-5">
                      <p className="text-[11px] text-[#a8a49c] sm:text-xs">Pending Results</p>
                      <p className="font-mono-tabular mt-1 text-xl font-bold text-[#f3f1eb] sm:mt-1.5 sm:text-2xl">
                        {stats.pendingResults}
                      </p>
                    </div>
                    <div className="gold-border-surface col-span-2 rounded-xl p-3.5 sm:col-span-1 sm:p-5">
                      <p className="text-[11px] text-[#a8a49c] sm:text-xs">Winner Status</p>
                      <p className="mt-1 text-sm font-semibold text-[#e6c25a] sm:mt-1.5">
                        {stats.winnerStatus}
                      </p>
                    </div>
                  </div>

                  <div className="gold-border-surface rounded-2xl p-4 sm:p-6">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="font-display text-lg font-semibold text-[#f3f1eb]">
                        Recent Tickets
                      </h2>
                      <button
                        type="button"
                        onClick={() => setActiveTab('tickets')}
                        className="py-1 text-xs font-semibold text-[#f3d27a] hover:underline"
                      >
                        View All Tickets →
                      </button>
                    </div>
                    {loadingData ? (
                      <p className="mt-4 text-xs text-[#a8a49c]">Loading tickets...</p>
                    ) : tickets.length === 0 ? (
                      <div className="mt-4 rounded-xl border border-white/10 bg-black/35 p-6 text-center">
                        <p className="text-sm text-[#d4d0c8]">
                          You do not have any draw tickets yet.
                        </p>
                        <button
                          type="button"
                          onClick={() => setActiveTab('draws')}
                          className="gold-cta-btn mt-4 min-h-[44px] rounded-lg px-4 py-2 text-xs font-semibold"
                        >
                          Browse Available Draws
                        </button>
                      </div>
                    ) : (
                      <>
                        {/* Mobile Cards */}
                        <div className="mt-4 space-y-2.5 sm:hidden">
                          {tickets.slice(0, 5).map((t) => (
                            <div
                              key={t.ticketId}
                              className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/45 p-3 text-xs"
                            >
                              <div className="min-w-0">
                                <p className="font-mono-tabular truncate font-semibold text-[#f3d27a]">
                                  {t.ticketId}
                                </p>
                                <p className="mt-0.5 truncate text-[#f3f1eb]">{t.drawName}</p>
                                <p className="mt-0.5 text-[11px] text-[#a8a49c]">
                                  {t.ticketStatus} · {t.resultStatus}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => setSelectedTicket(t)}
                                className="min-h-[38px] shrink-0 rounded-lg border border-[#d4af37]/40 bg-[#d4af37]/10 px-3 py-1.5 text-xs font-semibold text-[#f3d27a]"
                              >
                                View
                              </button>
                            </div>
                          ))}
                        </div>

                        {/* Desktop Table */}
                        <div className="mt-4 hidden overflow-x-auto sm:block">
                          <table className="w-full text-left text-xs">
                            <thead className="border-b border-white/10 text-[#a8a49c]">
                              <tr>
                                <th className="py-2.5 pr-4">Ticket ID</th>
                                <th className="py-2.5 pr-4">Draw</th>
                                <th className="py-2.5 pr-4">Status</th>
                                <th className="py-2.5 text-right">Pass</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-white/10">
                              {tickets.slice(0, 5).map((t) => (
                                <tr key={t.ticketId}>
                                  <td className="font-mono-tabular py-3 pr-4 font-semibold text-[#f3d27a]">
                                    {t.ticketId}
                                  </td>
                                  <td className="py-3 pr-4 text-[#f3f1eb]">{t.drawName}</td>
                                  <td className="py-3 pr-4 text-[#a8a49c]">
                                    {t.ticketStatus} · {t.resultStatus}
                                  </td>
                                  <td className="py-3 text-right">
                                    <button
                                      type="button"
                                      onClick={() => setSelectedTicket(t)}
                                      className="text-xs font-semibold text-[#f3d27a] hover:underline"
                                    >
                                      View Ticket
                                    </button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </>
                    )}
                  </div>
                </section>
              )}

              {/* 2. MY TICKETS */}
              {activeTab === 'tickets' && (
                <section className="gold-border-surface rounded-2xl p-4 sm:p-6">
                  <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                    <div>
                      <h2 className="font-display text-xl font-bold text-[#f3f1eb]">
                        My Tickets
                      </h2>
                      <p className="text-xs text-[#a8a49c]">
                        18+ adults only · Voluntary ticket entries at your own discretion.
                      </p>
                    </div>
                    <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
                      <div className="relative col-span-2 sm:col-span-1">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#a8a49c]" />
                        <input
                          type="text"
                          value={ticketQuery}
                          onChange={(e) => setTicketQuery(e.target.value)}
                          placeholder="Search BG-DEMO ID..."
                          className="w-full rounded-lg border border-white/15 bg-black/50 py-2 pl-8 pr-3 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-xs"
                        />
                      </div>
                      <select
                        value={ticketStatusFilter}
                        onChange={(e) =>
                          setTicketStatusFilter(e.target.value as 'ALL' | 'ACTIVE' | 'FINALIZED')
                        }
                        className="rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base text-[#f3f1eb] sm:text-xs"
                      >
                        <option value="ALL">All Statuses</option>
                        <option value="ACTIVE">Active</option>
                        <option value="FINALIZED">Finalized</option>
                      </select>
                      <select
                        value={ticketSort}
                        onChange={(e) => setTicketSort(e.target.value as 'NEWEST' | 'ID_ASC')}
                        className="rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base text-[#f3f1eb] sm:text-xs"
                      >
                        <option value="NEWEST">Newest First</option>
                        <option value="ID_ASC">Ticket ID (A–Z)</option>
                      </select>
                    </div>
                  </div>

                  {filteredTickets.length === 0 ? (
                    <p className="mt-6 text-sm text-[#a8a49c]">
                      No tickets match your current filters.
                    </p>
                  ) : (
                    <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2">
                      {filteredTickets.map((t) => (
                        <div
                          key={t.ticketId}
                          className="rounded-xl border border-[#d4af37]/30 bg-black/45 p-4 sm:p-5"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-[11px] text-[#a8a49c]">Ticket ID</p>
                              <p className="font-mono-tabular break-all text-base font-bold text-[#f3d27a] sm:text-lg">
                                {t.ticketId}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => setSelectedTicket(t)}
                              className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg border border-[#d4af37]/40 bg-[#d4af37]/10 px-3 py-1.5 text-xs font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20"
                            >
                              <Ticket className="h-3.5 w-3.5" />
                              <span>View / Download</span>
                            </button>
                          </div>
                          <div className="mt-4 space-y-1 text-xs text-[#c9c5bc]">
                            <p className="truncate">Draw: {t.drawName}</p>
                            <p className="font-mono-tabular text-[#a8a49c]">
                              Draw ID: {t.drawId} · {t.ticketStatus} · {t.resultStatus}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}

              {/* 3. AVAILABLE DRAWS */}
              {activeTab === 'draws' && (
                <section className="grid grid-cols-1 gap-5 md:grid-cols-2">
                  {draws.map((d) => {
                    const remaining = Math.max(0, d.maxEntries - d.currentEntries);
                    const userDrawTicketCount = tickets.filter((t) => t.drawId === d.drawId).length;
                    const userPct = Math.min(100, Math.round((userDrawTicketCount / 10) * 100));
                    const reachedUserMax = userDrawTicketCount >= 10;

                    return (
                      <div
                        key={d.drawId}
                        className="gold-border-surface overflow-hidden rounded-2xl"
                      >
                        <div className="relative aspect-video w-full overflow-hidden bg-[#121216]">
                          <img
                            src={d.prizeImageUrl}
                            alt={d.prizeTitle}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-[#09090b] via-black/25 to-transparent" />
                          <span className="font-mono-tabular absolute top-3 right-3 rounded-md border border-[#d4af37]/50 bg-black/80 px-2.5 py-1 text-xs font-bold text-[#f3d27a]">
                            {formatTicketPrice(d.ticketPrice, d.currency)}
                          </span>
                          <span className="font-mono-tabular absolute bottom-3 left-4 text-xs text-[#d4af37]">
                            {d.drawId}
                          </span>
                        </div>

                        <div className="p-5 sm:p-6">
                          <h3 className="font-display text-lg font-bold text-[#f3f1eb]">
                            {d.name}
                          </h3>
                          <p className="mt-1 text-xs font-medium text-[#e6c25a]">{d.prizeTitle}</p>
                          <p className="mt-2 text-xs text-[#a8a49c]">{d.prizeDescription}</p>

                          <div className="mt-3 grid grid-cols-1 gap-1.5 rounded-lg border border-white/10 bg-black/40 p-2.5 text-[11px] text-[#c9c5bc]">
                            <div className="flex items-center justify-between">
                              <span className="flex items-center gap-1 text-[#8d8980]">
                                <Clock className="h-3 w-3 text-[#d4af37]" />
                                Closing:
                              </span>
                              <span>{formatDrawTiming(d.closingTime)}</span>
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="flex items-center gap-1 text-[#8d8980]">
                                <Trophy className="h-3 w-3 text-[#d4af37]" />
                                Final Result:
                              </span>
                              <span>{formatDrawTiming(d.finalResultTime)}</span>
                            </div>
                          </div>

                          <div className="mt-4 space-y-1.5">
                            <div className="flex justify-between text-xs">
                              <span className="text-[#a8a49c]">My Tickets in This Draw</span>
                              <span className="font-mono-tabular text-[#f3d27a]">
                                {userDrawTicketCount} / 10 max
                              </span>
                            </div>
                            <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                              <div
                                className="h-full bg-[#d4af37] transition-all duration-300"
                                style={{ width: `${userPct}%` }}
                              />
                            </div>
                            <p className="text-[11px] text-[#8d8980]">
                              {d.status === 'ACTIVE' && remaining > 0
                                ? reachedUserMax
                                  ? 'Maximum 10 tickets per user reached'
                                  : `Booking Open · Up to ${10 - userDrawTicketCount} more ticket(s) allowed`
                                : `Status: ${d.status}`}
                            </p>
                          </div>

                          {d.countdownEndsAtMs && d.status !== 'COMPLETED' && (
                            <div className="mt-3 rounded-lg border border-white/10 bg-black/40 px-3 py-2">
                              <CountdownClock
                                targetMs={d.countdownEndsAtMs}
                                label={
                                  d.status === 'RESULT_PENDING'
                                    ? '2h Verification Lock'
                                    : 'Window Countdown'
                                }
                              />
                            </div>
                          )}

                          <div className="mt-5">
                            {reachedUserMax ? (
                              <div className="flex items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-950/30 px-3.5 py-2.5 text-xs font-semibold text-emerald-300">
                                <CheckCircle2 className="h-4 w-4 shrink-0" />
                                <span>Maximum 10 / 10 Tickets Purchased</span>
                              </div>
                            ) : d.status === 'ACTIVE' && remaining > 0 ? (
                              <button
                                type="button"
                                onClick={() => handleOpenBuyCheckout(d)}
                                className="gold-cta-btn flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold"
                              >
                                <Ticket className="h-4 w-4" />
                                <span>
                                  {userDrawTicketCount > 0
                                    ? `Buy More Tickets (${userDrawTicketCount}/10 owned)`
                                    : `Buy Ticket · ${formatTicketPrice(d.ticketPrice, d.currency)}`}
                                </span>
                              </button>
                            ) : (
                              <p className="text-xs text-[#a8a49c]">
                                Draw booking is currently closed ({d.status}).
                              </p>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </section>
              )}

              {/* 4. TRANSACTIONS & PARTICIPATION HISTORY */}
              {activeTab === 'history' && (
                <section className="space-y-6">
                  <div className="gold-border-surface rounded-2xl p-4 sm:p-6">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="font-display text-xl font-bold text-[#f3f1eb]">
                          Payment &amp; Refund Transactions
                        </h2>
                        <p className="mt-1 text-xs text-[#a8a49c]">
                          Complete transaction audit ledger with disconnection recovery and refund
                          status tracking.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={reconcilingOrderId !== null || !isOnline}
                        onClick={() => handleVerifyPaymentStatus()}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#d4af37]/45 bg-[#d4af37]/10 px-3.5 py-2 text-xs font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20 disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${reconcilingOrderId === 'ALL' ? 'animate-spin' : ''}`}
                        />
                        <span>Sync Pending Payments</span>
                      </button>
                    </div>

                    {paymentTransactions.length === 0 ? (
                      <p className="mt-4 py-6 text-center text-xs text-[#a8a49c]">
                        No Youpi PG UPI transactions recorded yet.
                      </p>
                    ) : (
                      <div className="mt-4 space-y-3">
                        {paymentTransactions.map((tx) => {
                          const canVerify =
                            tx.status === 'PAYMENT_PENDING' ||
                            tx.status === 'PAYMENT_PROCESSING' ||
                            tx.status === 'REFUND_INITIATED' ||
                            tx.status === 'REFUND_PROCESSING' ||
                            (tx.status === 'PAYMENT_SUCCESSFUL' && !tx.ticketsIssued);
                          const matchedDraw = draws.find((d) => d.drawId === tx.drawId);
                          return (
                            <div
                              key={tx.orderId}
                              className="rounded-xl border border-white/10 bg-black/45 p-4 text-xs"
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div>
                                  <p className="font-semibold text-[#f3f1eb]">
                                    {tx.drawName} · {tx.quantity} Ticket
                                    {tx.quantity > 1 ? 's' : ''}
                                  </p>
                                  <p className="font-mono-tabular mt-0.5 text-[11px] text-[#a8a49c]">
                                    Order: {tx.orderId}
                                    {tx.utrNumber ? ` · UTR: ${tx.utrNumber}` : ''}
                                    {tx.upiApp ? ` · ${tx.upiApp}` : ''}
                                    {tx.youpiPaymentId ? ` · Pay ID: ${tx.youpiPaymentId}` : ''}
                                  </p>
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-mono-tabular font-bold text-[#f3d27a]">
                                    {formatTicketPrice(tx.amount, tx.currency)}
                                  </span>
                                  <span
                                    className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold ${getPaymentStatusBadgeClass(tx.status)}`}
                                  >
                                    {formatPaymentStatusLabel(tx.status)}
                                  </span>
                                </div>
                              </div>

                              {tx.failureReason && (
                                <p className="mt-2 text-[11px] text-red-200">
                                  Details: {tx.failureReason}
                                </p>
                              )}
                              {tx.refundId && (
                                <p className="mt-2 text-[11px] text-sky-200">
                                  Refund ID: <span className="font-mono-tabular">{tx.refundId}</span>{' '}
                                  · Amount:{' '}
                                  {formatTicketPrice(tx.refundAmount || tx.amount, tx.currency)}
                                  {tx.refundReason ? ` · ${tx.refundReason}` : ''}
                                </p>
                              )}
                              {tx.escalatedToAdmin && (
                                <p className="mt-2 text-[11px] text-amber-200">
                                  Pending beyond 15 minutes — escalated to BLACK GOLD Admin review.
                                </p>
                              )}

                              <div className="mt-3 flex flex-wrap items-center gap-2">
                                {canVerify && (
                                  <button
                                    type="button"
                                    disabled={reconcilingOrderId !== null || !isOnline}
                                    onClick={() => handleVerifyPaymentStatus(tx.orderId)}
                                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#d4af37]/45 bg-[#d4af37]/15 px-3 py-1.5 text-[11px] font-semibold text-[#f3d27a] hover:bg-[#d4af37]/25 disabled:opacity-50"
                                  >
                                    <RefreshCw
                                      className={`h-3 w-3 ${reconcilingOrderId === tx.orderId ? 'animate-spin' : ''}`}
                                    />
                                    <span>Verify Payment Status</span>
                                  </button>
                                )}
                                {tx.status === 'PAYMENT_FAILED' && matchedDraw && (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenBuyCheckout(matchedDraw)}
                                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-white/5 px-3 py-1.5 text-[11px] font-semibold text-[#f3f1eb] hover:bg-white/10"
                                  >
                                    <CreditCard className="h-3 w-3 text-[#d4af37]" />
                                    <span>Safe Retry Purchase</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="gold-border-surface rounded-2xl p-4 sm:p-6">
                    <h2 className="font-display text-xl font-bold text-[#f3f1eb]">
                      Ticket Participation History
                    </h2>

                    {/* Mobile Cards */}
                    <div className="mt-4 space-y-3 sm:hidden">
                      {tickets.length === 0 ? (
                        <p className="py-4 text-center text-xs text-[#a8a49c]">
                          No participation history recorded yet.
                        </p>
                      ) : (
                        tickets.map((t) => (
                          <div
                            key={t.ticketId}
                            className="rounded-xl border border-white/10 bg-black/45 p-3.5 text-xs space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono-tabular font-semibold text-[#f3d27a]">
                                {t.ticketId}
                              </span>
                              <span className="text-[#e6c25a]">{t.resultStatus}</span>
                            </div>
                            <p className="font-medium text-[#f3f1eb]">{t.drawName}</p>
                            <p className="font-mono-tabular text-[11px] text-[#a8a49c]">
                              {t.drawId} · {t.ticketStatus}
                            </p>
                          </div>
                        ))
                      )}
                    </div>

                    {/* Desktop Table */}
                    <div className="mt-4 hidden overflow-x-auto sm:block">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-white/10 text-[#a8a49c]">
                          <tr>
                            <th className="py-3 pr-4">Ticket ID</th>
                            <th className="py-3 pr-4">Draw ID</th>
                            <th className="py-3 pr-4">Draw Title</th>
                            <th className="py-3 pr-4">Ticket State</th>
                            <th className="py-3">Result State</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/10">
                          {tickets.length === 0 ? (
                            <tr>
                              <td colSpan={5} className="py-6 text-center text-[#a8a49c]">
                                No participation history recorded yet.
                              </td>
                            </tr>
                          ) : (
                            tickets.map((t) => (
                              <tr key={t.ticketId}>
                                <td className="font-mono-tabular py-3 pr-4 text-[#f3d27a]">
                                  {t.ticketId}
                                </td>
                                <td className="font-mono-tabular py-3 pr-4">{t.drawId}</td>
                                <td className="py-3 pr-4">{t.drawName}</td>
                                <td className="py-3 pr-4">{t.ticketStatus}</td>
                                <td className="py-3 text-[#e6c25a]">{t.resultStatus}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </section>
              )}

              {/* 5. RESULTS */}
              {activeTab === 'results' && (
                <section className="gold-border-surface rounded-2xl p-6">
                  <h2 className="font-display text-xl font-bold text-[#f3f1eb]">
                    Winner Announcements
                  </h2>
                  <p className="mt-1 text-xs text-[#a8a49c]">
                    Verified First, Second, and Third position draw results.
                  </p>
                  <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
                    {winners.map((w) => (
                      <div
                        key={w.winnerId}
                        className="rounded-xl border border-[#d4af37]/40 bg-black/50 p-4"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-[#e6c25a]">
                            {w.drawName}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-950/40 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                            <BadgeCheck className="h-3 w-3" />
                            VERIFIED
                          </span>
                        </div>
                        <div className="mt-3 flex items-center justify-between gap-3">
                          <div>
                            <p className="text-base font-bold text-[#f3f1eb]">{w.displayName}</p>
                            <p className="font-mono-tabular text-xs text-[#f3d27a]">{w.ticketId}</p>
                          </div>
                          <div className="text-right">
                            <span className="inline-block rounded-lg border border-[#d4af37]/50 bg-[#d4af37]/15 px-2.5 py-1 text-xs font-bold text-[#f3d27a]">
                              {w.position === 1
                                ? '1st Prize'
                                : w.position === 2
                                  ? '2nd Prize'
                                  : '3rd Prize'}
                            </span>
                            {w.prizeTitle && (
                              <p className="mt-1 text-[11px] text-[#c9c5bc]">{w.prizeTitle}</p>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* 6. MILESTONES */}
              {activeTab === 'rewards' && (
                <section className="gold-border-surface rounded-2xl p-6">
                  <h2 className="font-display text-xl font-bold text-[#f3f1eb]">
                    Member Milestones
                  </h2>
                  <p className="mt-1 text-xs text-[#a8a49c]">
                    Account verification and ticket participation milestones on BLACK GOLD.
                  </p>
                  <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div className="rounded-xl border border-white/10 bg-black/45 p-5">
                      <p className="text-sm font-semibold text-[#f3d27a]">Verified Member</p>
                      <p className="mt-1 text-xs text-[#a8a49c]">
                        {isEmailVerified
                          ? 'Unlocked · Email Verified'
                          : 'Locked · Complete Email Verification'}
                      </p>
                    </div>
                    <div className="rounded-xl border border-white/10 bg-black/45 p-5">
                      <p className="text-sm font-semibold text-[#f3d27a]">First Draw Ticket</p>
                      <p className="mt-1 text-xs text-[#a8a49c]">
                        {tickets.length > 0
                          ? `Unlocked · ${tickets.length} Ticket(s) Issued`
                          : 'Locked · Enter 1 Draw'}
                      </p>
                    </div>
                    <div className="rounded-xl border border-white/10 bg-black/45 p-5">
                      <p className="text-sm font-semibold text-[#f3d27a]">18+ Adult Verified</p>
                      <p className="mt-1 text-xs text-[#a8a49c]">
                        {publicUser?.isAdultConfirmed
                          ? 'Unlocked · Age 18+ Confirmed'
                          : 'Locked · Complete Profile DOB'}
                      </p>
                    </div>
                  </div>
                </section>
              )}

              {/* 7. NOTIFICATIONS */}
              {activeTab === 'notifications' && (
                <section className="gold-border-surface rounded-2xl p-6">
                  <h2 className="font-display text-xl font-bold text-[#f3f1eb]">Notifications</h2>
                  <div className="mt-4 space-y-3">
                    {notifications.length === 0 ? (
                      <p className="text-xs text-[#a8a49c]">No notifications yet.</p>
                    ) : (
                      notifications.map((n) => (
                        <div
                          key={n.notificationId}
                          className="flex items-start justify-between gap-4 rounded-xl border border-white/10 bg-black/45 p-4"
                        >
                          <div>
                            <p className="text-sm font-semibold text-[#f3f1eb]">{n.title}</p>
                            <p className="mt-1 text-xs text-[#c9c5bc]">{n.message}</p>
                            <p className="mt-1.5 text-[11px] text-[#8d8980]">{n.type}</p>
                          </div>
                          {!n.read && n.userId !== 'ALL' && (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await markNotificationRead(n.notificationId);
                                  await loadDashboardData();
                                } catch (err) {
                                  setFeedback({
                                    type: 'err',
                                    text:
                                      err instanceof Error
                                        ? err.message
                                        : 'Unable to mark notification as read.',
                                  });
                                }
                              }}
                              className="min-h-[36px] shrink-0 text-xs font-semibold text-[#f3d27a] hover:underline"
                            >
                              Mark Read
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </section>
              )}

              {/* 8. MY PROFILE */}
              {activeTab === 'profile' && (
                <section className="gold-border-surface rounded-2xl p-6">
                  <h2 className="font-display text-xl font-bold text-[#f3f1eb]">
                    Participant Profile (18+ Eligible)
                  </h2>
                  <p className="mt-1 text-xs text-[#a8a49c]">
                    Update your participant photo and verified 18+ details.
                  </p>

                  {/* Profile Photo Upload */}
                  <div className="mt-5 flex flex-col gap-4 rounded-xl border border-white/10 bg-black/45 p-4 sm:flex-row sm:items-center">
                    <div className="h-16 w-16 shrink-0 overflow-hidden rounded-full border border-[#d4af37]/60 bg-[#141418]">
                      {photoUrl ? (
                        <img src={photoUrl} alt="Profile" className="h-full w-full object-cover" />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-[#a8a49c]">
                          <UserIcon className="h-7 w-7" />
                        </div>
                      )}
                    </div>
                    <div className="flex-1">
                      <p className="text-xs font-semibold text-[#f3f1eb]">Profile Photo</p>
                      <p className="mt-0.5 text-[11px] text-[#a8a49c]">
                        Upload a clear photo for your BLACK GOLD member account.
                      </p>
                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#d4af37]/45 bg-[#d4af37]/10 px-3 py-1.5 text-xs font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20">
                          <Camera className="h-3.5 w-3.5" />
                          <span>{photoUrl ? 'Change Photo' : 'Upload Photo'}</span>
                          <input
                            type="file"
                            accept="image/*"
                            onChange={handlePhotoUpload}
                            className="sr-only"
                          />
                        </label>
                        {photoUrl && (
                          <button
                            type="button"
                            onClick={() => setProfileEdits((p) => ({ ...p, photoUrl: '' }))}
                            className="inline-flex items-center gap-1 rounded-lg border border-white/15 px-3 py-1.5 text-xs text-[#a8a49c] hover:text-red-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>Remove</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  <form onSubmit={handleSaveProfile} className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs text-[#a8a49c]">Full Name</label>
                      <input
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) =>
                          setProfileEdits((p) => ({ ...p, fullName: e.target.value }))
                        }
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-base text-[#f3f1eb] sm:text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">Display Name (Public)</label>
                      <input
                        type="text"
                        required
                        value={displayName}
                        onChange={(e) =>
                          setProfileEdits((p) => ({ ...p, displayName: e.target.value }))
                        }
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-base text-[#f3f1eb] sm:text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">Verified Email</label>
                      <input
                        type="email"
                        readOnly
                        value={privateProfile?.email || user.email || ''}
                        className="mt-1 w-full rounded-lg border border-white/10 bg-white/5 px-3.5 py-2.5 text-base text-[#a8a49c] sm:text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">Mobile Number</label>
                      <input
                        type="tel"
                        value={mobileNumber}
                        onChange={(e) =>
                          setProfileEdits((p) => ({ ...p, mobileNumber: e.target.value }))
                        }
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-base text-[#f3f1eb] sm:text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">
                        Date of Birth (18+ Required)
                      </label>
                      <input
                        type="date"
                        required
                        value={dateOfBirth}
                        onChange={(e) =>
                          setProfileEdits((p) => ({ ...p, dateOfBirth: e.target.value }))
                        }
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-base text-[#f3f1eb] sm:text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">
                        State / Union Territory (India)
                      </label>
                      <select
                        value={stateName}
                        onChange={(e) =>
                          setProfileEdits((p) => ({ ...p, stateName: e.target.value }))
                        }
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/70 px-3.5 py-2.5 text-base text-[#f3f1eb] sm:text-sm"
                      >
                        <option value="">Select State / UT</option>
                        {INDIAN_STATES_AND_UTS.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">City</label>
                      <input
                        type="text"
                        value={city}
                        onChange={(e) =>
                          setProfileEdits((p) => ({ ...p, city: e.target.value }))
                        }
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-base text-[#f3f1eb] sm:text-sm"
                      />
                    </div>
                    <div className="flex items-end">
                      <button
                        type="submit"
                        disabled={savingProfile}
                        className="gold-cta-btn min-h-[44px] w-full rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-60"
                      >
                        {savingProfile ? 'Saving...' : 'Save Profile Changes'}
                      </button>
                    </div>
                  </form>

                  {/* Quick Bank Summary Card in Profile */}
                  <div className="mt-6 flex flex-col justify-between gap-3 rounded-xl border border-[#d4af37]/30 bg-black/45 p-4 sm:flex-row sm:items-center">
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#d4af37]/40 bg-[#d4af37]/10 text-[#f3d27a]">
                        <Landmark className="h-5 w-5" />
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-[#f3f1eb]">
                          Bank Account Details
                        </p>
                        <p className="mt-0.5 text-[11px] text-[#a8a49c]">
                          {privateProfile?.bankAccountNumber
                            ? `${privateProfile.bankName || 'Bank'} · A/C ${privateProfile.bankAccountNumber} · IFSC ${privateProfile.bankIfscCode || ''}`
                            : 'No bank account added yet.'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('bank')}
                      className="min-h-[40px] shrink-0 rounded-lg border border-[#d4af37]/45 bg-[#d4af37]/10 px-4 py-2 text-xs font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20"
                    >
                      {privateProfile?.bankAccountNumber ? 'Edit Bank Details' : 'Add Bank Details'}
                    </button>
                  </div>
                </section>
              )}

              {/* 8B. BANK DETAILS */}
              {activeTab === 'bank' && (
                <section className="gold-border-surface rounded-2xl p-4 sm:p-6">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <Landmark className="h-5 w-5 text-[#f3d27a]" />
                      <div>
                        <h2 className="font-display text-xl font-bold text-[#f3f1eb]">
                          Bank Account Details (Optional)
                        </h2>
                        <p className="mt-0.5 text-xs text-[#a8a49c]">
                          Add or update your bank details, or click Skip for Now if you prefer not
                          to add them right now.
                        </p>
                      </div>
                    </div>
                    {privateProfile?.bankAccountNumber && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-950/40 px-2.5 py-1 text-[11px] font-semibold text-emerald-300">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Bank Details Saved</span>
                      </span>
                    )}
                  </div>

                  <form
                    onSubmit={handleSaveBankDetails}
                    className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2"
                  >
                    <div>
                      <label className="block text-xs text-[#a8a49c]">Account Holder Name</label>
                      <input
                        type="text"
                        required
                        value={bankHolderName}
                        onChange={(e) =>
                          setBankEdits((b) => ({ ...b, bankHolderName: e.target.value }))
                        }
                        placeholder="As per bank passbook"
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-base text-[#f3f1eb] sm:text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">CIF Number</label>
                      <input
                        type="text"
                        required
                        value={bankCifNumber}
                        onChange={(e) =>
                          setBankEdits((b) => ({ ...b, bankCifNumber: e.target.value }))
                        }
                        placeholder="e.g. 89234120941"
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-base text-[#f3f1eb] sm:text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">Account Number</label>
                      <input
                        type="text"
                        required
                        value={bankAccountNumber}
                        onChange={(e) =>
                          setBankEdits((b) => ({ ...b, bankAccountNumber: e.target.value }))
                        }
                        placeholder="Bank account number"
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-base text-[#f3f1eb] sm:text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">IFSC Code</label>
                      <input
                        type="text"
                        required
                        value={bankIfscCode}
                        onChange={(e) =>
                          setBankEdits((b) => ({
                            ...b,
                            bankIfscCode: e.target.value.toUpperCase(),
                          }))
                        }
                        placeholder="e.g. SBIN0001234"
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-base uppercase text-[#f3f1eb] sm:text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">Bank Name</label>
                      <input
                        type="text"
                        required
                        value={bankName}
                        onChange={(e) =>
                          setBankEdits((b) => ({ ...b, bankName: e.target.value }))
                        }
                        placeholder="e.g. State Bank of India"
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-base text-[#f3f1eb] sm:text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">Branch Name</label>
                      <input
                        type="text"
                        required
                        value={bankBranch}
                        onChange={(e) =>
                          setBankEdits((b) => ({ ...b, bankBranch: e.target.value }))
                        }
                        placeholder="e.g. Main Branch"
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-base text-[#f3f1eb] sm:text-sm"
                      />
                    </div>
                    <div className="flex flex-col gap-2.5 sm:col-span-2 sm:flex-row sm:items-center">
                      <button
                        type="submit"
                        disabled={savingBank}
                        className="gold-cta-btn min-h-[44px] w-full rounded-xl px-6 py-2.5 text-sm font-semibold disabled:opacity-60 sm:w-auto"
                      >
                        {savingBank ? 'Saving Bank Details...' : 'Save Bank Details'}
                      </button>
                      <button
                        type="button"
                        onClick={handleSkipBank}
                        disabled={savingBank}
                        className="min-h-[44px] w-full rounded-xl border border-white/20 bg-white/5 px-6 py-2.5 text-sm font-semibold text-[#f3f1eb] transition-colors hover:bg-white/10 disabled:opacity-60 sm:w-auto"
                      >
                        Skip for Now
                      </button>
                    </div>
                  </form>
                </section>
              )}

              {/* 9. SECURITY SETTINGS */}
              {activeTab === 'security' && (
                <section className="gold-border-surface space-y-5 rounded-2xl p-4 sm:p-6">
                  <h2 className="font-display text-xl font-bold text-[#f3f1eb]">
                    Security Settings
                  </h2>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="rounded-xl border border-white/10 bg-black/45 p-4">
                      <p className="text-xs text-[#a8a49c]">Firebase Email Verification</p>
                      <p className="mt-1 text-sm font-semibold text-emerald-400">
                        {isEmailVerified ? 'VERIFIED' : 'UNVERIFIED'}
                      </p>
                      <p className="mt-1 break-all text-xs text-[#a8a49c]">{user.email}</p>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!user.email) return;
                          setFeedback(null);
                          try {
                            await handleForgotPassword(user.email);
                            setFeedback({
                              type: 'ok',
                              text: `Password reset email sent to ${user.email}.`,
                            });
                          } catch (err) {
                            setFeedback({
                              type: 'err',
                              text: formatFirebaseAuthError(err),
                            });
                          }
                        }}
                        className="mt-3 py-1 text-xs font-semibold text-[#f3d27a] underline"
                      >
                        Send Password Reset Email
                      </button>
                    </div>
                    <div className="rounded-xl border border-white/10 bg-black/45 p-4">
                      <p className="text-xs text-[#a8a49c]">Two-Factor Challenge Preference</p>
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <span className="text-sm text-[#f3f1eb]">
                          {twoFactorEnabled ? 'Enabled' : 'Standard'}
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            const prev = twoFactorEnabled;
                            const next = !twoFactorEnabled;
                            setProfileEdits((p) => ({ ...p, twoFactorEnabled: next }));
                            try {
                              await updateUserProfileDetails(user.uid, {
                                displayName,
                                fullName,
                                mobileNumber,
                                dateOfBirth,
                                state: stateName,
                                city,
                                twoFactorEnabled: next,
                              });
                              await refreshUserData();
                            } catch (err) {
                              setProfileEdits((p) => ({ ...p, twoFactorEnabled: prev }));
                              setFeedback({
                                type: 'err',
                                text:
                                  err instanceof Error
                                    ? err.message
                                    : 'Unable to update 2FA preference.',
                              });
                            }
                          }}
                          className="min-h-[38px] rounded-lg border border-[#d4af37]/40 px-3 py-1.5 text-xs font-semibold text-[#f3d27a]"
                        >
                          {twoFactorEnabled ? 'Disable' : 'Enable'}
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Active Devices & Multi-Session Management */}
                  <div className="rounded-xl border border-white/10 bg-black/45 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <Laptop className="h-4 w-4 text-[#f3d27a]" />
                        <div>
                          <h3 className="text-sm font-semibold text-[#f3f1eb]">
                            Active Devices &amp; Sessions
                          </h3>
                          <p className="text-[11px] text-[#a8a49c]">
                            Manage signed-in browsers and revoke unfamiliar sessions.
                          </p>
                        </div>
                      </div>
                      {sessions.filter((s) => s.sessionId !== currentSessionId && !s.revoked)
                        .length > 0 && (
                        <button
                          type="button"
                          disabled={revokingSessionId !== null}
                          onClick={async () => {
                            setRevokingSessionId('OTHER');
                            setFeedback(null);
                            try {
                              const count = await revokeOtherUserSessions(
                                user.uid,
                                currentSessionId,
                              );
                              await loadDashboardData();
                              setFeedback({
                                type: 'ok',
                                text: `Signed out ${count} other device session(s).`,
                              });
                            } catch (err) {
                              setFeedback({
                                type: 'err',
                                text:
                                  err instanceof Error
                                    ? err.message
                                    : 'Failed to revoke other sessions.',
                              });
                            } finally {
                              setRevokingSessionId(null);
                            }
                          }}
                          className="rounded-lg border border-amber-500/40 bg-amber-950/30 px-3 py-1.5 text-[11px] font-semibold text-amber-200 hover:bg-amber-950/50 disabled:opacity-50"
                        >
                          Sign Out All Other Devices
                        </button>
                      )}
                    </div>

                    <div className="mt-3 space-y-2 text-xs">
                      {sessions.length === 0 ? (
                        <p className="text-[#a8a49c]">
                          Active session registered for this browser.
                        </p>
                      ) : (
                        sessions.map((sess) => {
                          const isCurrent = sess.sessionId === currentSessionId;
                          return (
                            <div
                              key={sess.sessionId}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/50 px-3 py-2.5"
                            >
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="font-semibold text-[#f3f1eb]">
                                    {sess.deviceLabel || 'Web Browser'}
                                  </span>
                                  {isCurrent && (
                                    <span className="rounded bg-emerald-950/60 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                                      Current Device
                                    </span>
                                  )}
                                  {sess.revoked && (
                                    <span className="rounded bg-red-950/60 px-2 py-0.5 text-[10px] font-semibold text-red-300">
                                      Revoked
                                    </span>
                                  )}
                                </div>
                                <p className="font-mono-tabular mt-0.5 text-[11px] text-[#a8a49c]">
                                  IP: {sess.ipAddress || 'unknown'} · ID: {sess.sessionId.slice(0, 16)}
                                </p>
                              </div>
                              {!isCurrent && !sess.revoked && (
                                <button
                                  type="button"
                                  disabled={revokingSessionId !== null}
                                  onClick={async () => {
                                    setRevokingSessionId(sess.sessionId);
                                    setFeedback(null);
                                    try {
                                      await revokeUserSession(user.uid, sess.sessionId);
                                      await loadDashboardData();
                                      setFeedback({
                                        type: 'ok',
                                        text: `Session ${sess.deviceLabel} revoked.`,
                                      });
                                    } catch (err) {
                                      setFeedback({
                                        type: 'err',
                                        text:
                                          err instanceof Error
                                            ? err.message
                                            : 'Unable to revoke session.',
                                      });
                                    } finally {
                                      setRevokingSessionId(null);
                                    }
                                  }}
                                  className="rounded-lg border border-red-500/40 px-2.5 py-1 text-[11px] font-semibold text-red-200 hover:bg-red-950/40 disabled:opacity-50"
                                >
                                  Revoke Device
                                </button>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* Permanent Self-Service Data Deletion */}
                  <div className="rounded-xl border border-red-500/35 bg-red-950/20 p-4 sm:p-5">
                    <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                      <div>
                        <h3 className="text-sm font-semibold text-red-200">
                          Delete All My Account &amp; Personal Details
                        </h3>
                        <p className="mt-1 text-xs text-[#c9c5bc]">
                          Permanently remove your profile, bank account details, support requests,
                          and personal notifications from BLACK GOLD.
                        </p>
                      </div>
                      {!confirmDeleteOpen && (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteOpen(true)}
                          className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl border border-red-500/50 bg-red-950/50 px-4 py-2.5 text-xs font-semibold text-red-200 transition-colors hover:bg-red-900/60"
                        >
                          <Trash2 className="h-4 w-4" />
                          <span>Delete My Details</span>
                        </button>
                      )}
                    </div>

                    {confirmDeleteOpen && (
                      <div className="mt-4 flex flex-col gap-3 rounded-lg border border-red-500/40 bg-black/50 p-4 sm:flex-row sm:items-center sm:justify-between">
                        <p className="text-xs text-red-200">
                          This permanently deletes all of your personal and bank details from the
                          website. Confirm deletion?
                        </p>
                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={deletingAccount}
                            onClick={() => setConfirmDeleteOpen(false)}
                            className="min-h-[40px] rounded-lg border border-white/15 px-3.5 py-2 text-xs font-semibold text-[#d4d0c8] hover:text-white"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={deletingAccount}
                            onClick={handleDeleteAllDetails}
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-60"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>
                              {deletingAccount ? 'Deleting...' : 'Confirm Permanent Deletion'}
                            </span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </section>
              )}

              {/* 10. SUPPORT CENTER */}
              {activeTab === 'support' && (
                <section className="space-y-6">
                  <div className="gold-border-surface rounded-2xl p-4 sm:p-6">
                    <h2 className="font-display text-xl font-bold text-[#f3f1eb]">
                      Support Center
                    </h2>
                    <p className="mt-1 text-xs text-[#a8a49c]">
                      Official support email:{' '}
                      <a
                        href={`mailto:${settings.contactEmail || OFFICIAL_CONTACT_EMAIL}`}
                        className="break-all font-semibold text-[#f3d27a] hover:underline"
                      >
                        {settings.contactEmail || OFFICIAL_CONTACT_EMAIL}
                      </a>
                    </p>
                    <form onSubmit={handleSupportSubmit} className="mt-4 space-y-4">
                      <div>
                        <label className="block text-xs text-[#a8a49c]">Subject</label>
                        <input
                          type="text"
                          required
                          value={supportSubject}
                          onChange={(e) => setSupportSubject(e.target.value)}
                          placeholder="Ticket verification, profile update, or general inquiry"
                          className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-base text-[#f3f1eb] sm:text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[#a8a49c]">Message</label>
                        <textarea
                          rows={4}
                          required
                          value={supportMessage}
                          onChange={(e) => setSupportMessage(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-base text-[#f3f1eb] sm:text-sm"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={sendingSupport}
                        className="gold-cta-btn min-h-[44px] w-full rounded-xl px-5 py-2.5 text-xs font-semibold sm:w-auto"
                      >
                        {sendingSupport ? 'Submitting...' : 'Submit Support Request'}
                      </button>
                    </form>
                  </div>

                  <div className="gold-border-surface rounded-2xl p-6">
                    <h3 className="text-sm font-semibold text-[#f3f1eb]">My Support Requests</h3>
                    <div className="mt-4 space-y-3">
                      {supportRequests.length === 0 ? (
                        <p className="text-xs text-[#a8a49c]">No support inquiries submitted.</p>
                      ) : (
                        supportRequests.map((req) => (
                          <div
                            key={req.requestId}
                            className="rounded-xl border border-white/10 bg-black/45 p-4 text-xs"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-semibold text-[#f3f1eb]">{req.subject}</span>
                              <span className="text-[#e6c25a]">{req.status}</span>
                            </div>
                            <p className="mt-1.5 text-[#c9c5bc]">{req.message}</p>
                            {req.adminReply && (
                              <p className="mt-2 border-t border-white/10 pt-2 text-[#f3d27a]">
                                Admin Response: {req.adminReply}
                              </p>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </section>
              )}
            </div>
          </div>
        )}
      </main>

      <SiteFooter />
    </>
  );
}
