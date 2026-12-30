'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Award,
  BadgeCheck,
  Bell,
  Camera,
  CheckCircle2,
  Clock,
  Cpu,
  CreditCard,
  Database,
  Download,
  Eye,
  EyeOff,
  FileEdit,
  Gift,
  Globe,
  Image as ImageIcon,
  KeyRound,
  LayoutDashboard,
  Lock,
  LogOut,
  MailCheck,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ServerCrash,
  Settings,
  ShieldAlert,
  Ticket,
  Trash2,
  Trophy,
  User as UserIcon,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { usePlatform } from '@/components/PlatformProvider';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import { AuthModal } from '@/components/AuthModal';
import {
  adminBroadcastNotification,
  adminDeleteWinner,
  adminFetchAllPaymentTransactions,
  adminFetchAllTickets,
  adminFetchAllUsers,
  adminFetchDrawTickets,
  adminFetchLogsAndSupport,
  adminGiftFreeTickets,
  adminPublishSimulatedWinners,
  adminResolveSupportRequest,
  adminSaveAdminRole,
  adminSaveCustomWinner,
  adminToggleWinnerHomepage,
  adminUpdateUserStatus,
  deleteDemonstrationDraw,
  saveDemonstrationDraw,
  saveWebsiteSettings,
  seedInitialPlatformData,
} from '@/lib/firestore-service';
import { compressImageFile, formatDrawTiming, formatTicketPrice } from '@/lib/image-compress';
import {
  formatFirebaseAuthError,
  requestEmailChange,
  updateCurrentUserPassword,
} from '@/lib/firebase';
import { normalizeUtrNumber, parseBankStatementUtrEntries } from '@/lib/payment-shared';
import type {
  AdminLog,
  AdminUserRecord,
  DemonstrationDraw,
  DemonstrationWinner,
  PaymentTransactionRecord,
  SupportRequest,
  TicketRecord,
  UserPrivateProfile,
  UserPublic,
  WebsiteSettings,
} from '@/lib/types';

type AdminModule =
  | 'overview'
  | 'approvals'
  | 'users'
  | 'verification'
  | 'draws'
  | 'tickets'
  | 'winners'
  | 'prizes'
  | 'cms'
  | 'notifications'
  | 'security'
  | 'settings'
  | 'database'
  | 'monitoring'
  | 'payments';

interface AdminMonitoringSnapshot {
  generatedAtIso: string;
  database: {
    provider: string;
    reachable: boolean;
    latencyMs: number;
  };
  uptimeSeconds: number;
  activeUsers5m: number;
  concurrentRequests: number;
  concurrentLogins: number;
  totalRequests: number;
  totalErrors: number;
  errorRatePercent: number;
  latency: {
    sampleCount: number;
    avgMs: number;
    p95Ms: number;
    p99Ms: number;
  };
  auth: {
    successfulLogins: number;
    failedLogins: number;
  };
  system: {
    cpuPercent: number;
    cpuCores: number;
    loadAvg1m: number;
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    systemMemoryUsedPercent: number;
    totalSysMemMb: number;
    redisMode: string;
  };
  circuits: Record<
    string,
    {
      state: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
      failures: number;
      openUntilMs: number;
    }
  >;
  recentRouteSamples: Array<{
    route: string;
    durationMs: number;
    status: number;
    timestampMs: number;
  }>;
  errorLogs: Array<{
    id: string;
    timestampIso: string;
    route: string;
    severity: string;
    message: string;
  }>;
  securityAlerts: Array<{
    id: string;
    timestampIso: string;
    category: string;
    ip: string;
    summary: string;
  }>;
  paymentGateway?: {
    configured: boolean;
    apiTokenConfigured: boolean;
    webhookSecretConfigured: boolean;
    externalGatewayConfigured: boolean;
    upiConfigured: boolean;
    maskedVpa: string;
    payeeName: string;
    mode: string;
    missingKeys: string[];
    apiTokenFingerprint: string;
    webhookSecretFingerprint: string;
  };
  payments?: {
    ordersCreated: number;
    utrSubmitted: number;
    paymentsConfirmed: number;
    paymentsFailed: number;
    refundsProcessed: number;
    webhookVerified: number;
    webhookRejected: number;
  };
  recentWebhookEvents?: Array<{
    id: string;
    timestampIso: string;
    orderId: string;
    eventType: string;
    verified: boolean;
    reason: string;
  }>;
}

const ADMIN_NAV: Array<{
  id: AdminModule;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'overview', label: 'A. Overview', icon: LayoutDashboard },
  { id: 'approvals', label: 'A.1 Ticket Approvals', icon: BadgeCheck },
  { id: 'users', label: 'B. Users', icon: Users },
  { id: 'verification', label: 'C. Email Verify', icon: MailCheck },
  { id: 'draws', label: 'D. Demo Draws', icon: Activity },
  { id: 'tickets', label: 'E. Tickets', icon: Ticket },
  { id: 'winners', label: 'F. Winners & Audit', icon: Trophy },
  { id: 'prizes', label: 'G. Prize Content', icon: ImageIcon },
  { id: 'cms', label: 'H. Website CMS', icon: FileEdit },
  { id: 'notifications', label: 'I. Notifications', icon: Bell },
  { id: 'security', label: 'J. Security & Roles', icon: ShieldAlert },
  { id: 'settings', label: 'K. Site Settings', icon: Settings },
  { id: 'database', label: 'L. Database Ops', icon: Database },
  { id: 'monitoring', label: 'M. System Monitor', icon: Cpu },
  { id: 'payments', label: 'N. Payments & Refunds', icon: CreditCard },
];

function parseFirestoreTimestamp(val: unknown): Date | null {
  if (!val) return null;
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? null : val;
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    const d = new Date(val > 1e12 ? val : val * 1000);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isNaN(parsed) ? null : new Date(parsed);
  }
  if (typeof val === 'object') {
    const obj = val as {
      toDate?: () => Date;
      seconds?: number;
      _seconds?: number;
    };
    if (typeof obj.toDate === 'function') {
      const d = obj.toDate();
      return Number.isNaN(d.getTime()) ? null : d;
    }
    const sec =
      typeof obj.seconds === 'number'
        ? obj.seconds
        : typeof obj._seconds === 'number'
          ? obj._seconds
          : null;
    if (sec !== null) {
      const d = new Date(sec * 1000);
      return Number.isNaN(d.getTime()) ? null : d;
    }
  }
  return null;
}

export default function SuperAdminPage() {
  const {
    user,
    authReady,
    isAdmin,
    settings,
    draws,
    winners,
    handleEmailSignIn,
    handleGoogleSignIn,
    handleForgotPassword,
    handleSignOut,
    refreshPlatformData,
  } = usePlatform();

  const [activeModule, setActiveModule] = useState<AdminModule>('overview');

  // Admin Email/Password Login Gate
  const [adminLoginEmail, setAdminLoginEmail] = useState('');
  const [adminLoginPassword, setAdminLoginPassword] = useState('');
  const [showAdminPw, setShowAdminPw] = useState(false);
  const [adminLoginBusy, setAdminLoginBusy] = useState(false);
  const [adminLoginErr, setAdminLoginErr] = useState('');
  const [adminLoginInfo, setAdminLoginInfo] = useState('');
  const [adminLoginLockout, setAdminLoginLockout] = useState<{
    locked: boolean;
    attempts: number;
    remainingAttempts: number;
    lockedUntilMs: number;
  } | null>(null);

  // Admin 2FA Passcode Gate
  const [passcodeStatus, setPasscodeStatus] = useState<{
    loaded: boolean;
    configured: boolean;
    mode: string;
  }>({ loaded: false, configured: false, mode: 'unclaimed' });
  const [passcodeUnlocked, setPasscodeUnlocked] = useState(false);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [passcodeError, setPasscodeError] = useState('');
  const [passcodeLockout, setPasscodeLockout] = useState<{
    locked: boolean;
    attempts: number;
    remainingAttempts: number;
    lockedUntilMs: number;
  } | null>(null);
  const [nowMs, setNowMs] = useState(0);
  const [clientOrigin, setClientOrigin] = useState('');

  // Admin datasets
  const [usersList, setUsersList] = useState<
    Array<{ pub: UserPublic; priv?: UserPrivateProfile }>
  >([]);
  const [ticketsList, setTicketsList] = useState<TicketRecord[]>([]);
  const [logs, setLogs] = useState<AdminLog[]>([]);
  const [supportList, setSupportList] = useState<SupportRequest[]>([]);
  const [adminsList, setAdminsList] = useState<AdminUserRecord[]>([]);
  const [monitoringData, setMonitoringData] = useState<AdminMonitoringSnapshot | null>(null);
  const [monitoringBusy, setMonitoringBusy] = useState(false);
  const [liveMonitorPolling, setLiveMonitorPolling] = useState(false);
  const [giftModalOpen, setGiftModalOpen] = useState(false);
  const [giftTargetUid, setGiftTargetUid] = useState('');
  const [giftDrawId, setGiftDrawId] = useState('');
  const [giftQuantity, setGiftQuantity] = useState(1);
  const [giftNote, setGiftNote] = useState('');
  const [giftUserSearch, setGiftUserSearch] = useState('');
  const [giftBusy, setGiftBusy] = useState(false);
  const [selectedUserDetail, setSelectedUserDetail] = useState<{
    pub: UserPublic;
    priv?: UserPrivateProfile;
  } | null>(null);

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Payment Transactions & Refund Ops
  const [paymentTxs, setPaymentTxs] = useState<PaymentTransactionRecord[]>([]);
  const [txStatusFilter, setTxStatusFilter] = useState<
    | 'ALL'
    | 'NEEDS_ACTION'
    | 'TICKET_RETRY'
    | 'PAYMENT_PENDING'
    | 'PAYMENT_PROCESSING'
    | 'PAYMENT_SUCCESSFUL'
    | 'PAYMENT_CANCELLED'
    | 'PAYMENT_FAILED'
    | 'REFUNDED'
  >('ALL');
  const [txSearch, setTxSearch] = useState('');
  const [bankSmsText, setBankSmsText] = useState('');
  const [txBusyId, setTxBusyId] = useState('');
  const [bulkRecoverBusy, setBulkRecoverBusy] = useState(false);
  const [bulkRecoverProgress, setBulkRecoverProgress] = useState('');
  const [autoApproveBusy, setAutoApproveBusy] = useState(false);
  const [approvalSearch, setApprovalSearch] = useState('');
  const autoIssuedPaidOrdersRef = useRef<Set<string>>(new Set());
  const [recoverRefInput, setRecoverRefInput] = useState('');
  const [recoverRefBusy, setRecoverRefBusy] = useState(false);
  const [refundTargetTx, setRefundTargetTx] = useState<PaymentTransactionRecord | null>(null);
  const [refundAmountInput, setRefundAmountInput] = useState('');
  const [refundReasonInput, setRefundReasonInput] = useState('');
  const [refundUtrInput, setRefundUtrInput] = useState('');
  const [refundBusy, setRefundBusy] = useState(false);

  const userMapByUid = useMemo(() => {
    const map = new Map<string, { pub: UserPublic; priv?: UserPrivateProfile }>();
    for (const entry of usersList) {
      map.set(entry.pub.uid, entry);
    }
    return map;
  }, [usersList]);

  const openUserDetailByUid = useCallback(
    (uid: string, fallbackName?: string) => {
      const matched = userMapByUid.get(uid);
      if (matched) {
        setSelectedUserDetail(matched);
        return;
      }
      setSelectedUserDetail({
        pub: {
          uid,
          displayName: fallbackName || 'Participant',
          verifiedStatus: 'VERIFIED',
          accountStatus: 'ACTIVE',
          role: 'USER',
          isAdultConfirmed: true,
        },
      });
    },
    [userMapByUid],
  );

  // Search/Filters
  const [userSearch, setUserSearch] = useState('');
  const [userBankFilter, setUserBankFilter] = useState<'ALL' | 'BANK_ADDED' | 'BANK_PENDING'>('ALL');
  const [ticketSearch, setTicketSearch] = useState('');
  const [ticketDrawFilter, setTicketDrawFilter] = useState('ALL');
  const [ticketPaymentFilter, setTicketPaymentFilter] = useState<'ALL' | 'PAID' | 'FREE' | 'ADMIN_GIFT'>('ALL');
  const [ticketVerificationMap, setTicketVerificationMap] = useState<
    Record<string, { checking?: boolean; authentic?: boolean; legacy?: boolean; summary?: string }>
  >({});

  // CMS & Settings editable draft
  const [cmsEdits, setCmsEdits] = useState<Partial<WebsiteSettings>>({});
  const cmsDraft = useMemo<WebsiteSettings>(
    () => ({ ...settings, ...cmsEdits }),
    [settings, cmsEdits],
  );
  const setCmsDraft = (next: WebsiteSettings) => setCmsEdits(next);

  // Draw editor draft
  const [drawForm, setDrawForm] = useState<DemonstrationDraw>({
    drawId: '',
    name: '',
    description: '',
    prizeTitle: '',
    prizeDescription: '',
    prizeImageUrl: '/images/prizes/chronometer.jpg',
    ticketPrice: 199,
    currency: 'INR',
    maxEntries: 50000,
    currentEntries: 0,
    startDate: '2026-12-14',
    closingTime: '',
    finalResultTime: '',
    status: 'ACTIVE',
  });
  const [editingExistingDraw, setEditingExistingDraw] = useState(false);
  const [limitEdits, setLimitEdits] = useState<Record<string, string>>({});

  // Custom / Manual Winner Announcement draft
  const [customWinnerDrawId, setCustomWinnerDrawId] = useState('');
  const [customWinnerPosition, setCustomWinnerPosition] = useState<1 | 2 | 3>(1);
  const [customWinnerName, setCustomWinnerName] = useState('');
  const [customWinnerTicketId, setCustomWinnerTicketId] = useState('');
  const [customWinnerUserId, setCustomWinnerUserId] = useState('');
  const [customWinnerPrize, setCustomWinnerPrize] = useState('');
  const [customWinnerHomepage, setCustomWinnerHomepage] = useState(true);

  // Notification broadcast draft
  const [notifTarget, setNotifTarget] = useState('ALL');
  const [notifTitle, setNotifTitle] = useState('');
  const [notifMessage, setNotifMessage] = useState('');

  // Admin role & credential reset drafts
  const [newAdminUid, setNewAdminUid] = useState('');
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminRole, setNewAdminRole] = useState<AdminUserRecord['role']>('MODERATOR');
  const [currentPasscodeInput, setCurrentPasscodeInput] = useState('');
  const [newPasscodeInput, setNewPasscodeInput] = useState('');
  const [passcodeUpdateBusy, setPasscodeUpdateBusy] = useState(false);
  const [resetPasscodeMode, setResetPasscodeMode] = useState(false);
  const [adminNewEmail, setAdminNewEmail] = useState('');
  const [adminNewPassword, setAdminNewPassword] = useState('');
  const [showNewAdminPw, setShowNewAdminPw] = useState(false);
  const [credBusy, setCredBusy] = useState(false);

  const adminLoginRemainingMs =
    adminLoginLockout?.locked && adminLoginLockout.lockedUntilMs > nowMs
      ? adminLoginLockout.lockedUntilMs - nowMs
      : 0;
  const isAdminLoginLocked = adminLoginRemainingMs > 0;

  const passcodeRemainingMs =
    passcodeLockout?.locked && passcodeLockout.lockedUntilMs > nowMs
      ? passcodeLockout.lockedUntilMs - nowMs
      : 0;
  const isPasscodeLocked = passcodeRemainingMs > 0;

  const formatCountdown = (ms: number) => {
    const totalSec = Math.max(1, Math.ceil(ms / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return mins > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${secs}s`;
  };

  useEffect(() => {
    const syncTimer = setTimeout(() => {
      setNowMs(Date.now());
      if (typeof window !== 'undefined') {
        setClientOrigin(window.location.origin);
      }
    }, 0);
    return () => clearTimeout(syncTimer);
  }, []);

  useEffect(() => {
    if (!adminLoginLockout?.locked && !passcodeLockout?.locked) return;
    const id = setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (adminLoginLockout?.locked && current >= adminLoginLockout.lockedUntilMs) {
        setAdminLoginLockout(null);
      }
      if (passcodeLockout?.locked && current >= passcodeLockout.lockedUntilMs) {
        setPasscodeLockout(null);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [adminLoginLockout, passcodeLockout]);

  useEffect(() => {
    if (!authReady || user) return;
    const normalized = adminLoginEmail.trim().toLowerCase();
    const timer = setTimeout(() => {
      const url = normalized
        ? `/api/auth/login-attempt?scope=admin&email=${encodeURIComponent(normalized)}`
        : '/api/auth/login-attempt?scope=admin';
      fetch(url, { cache: 'no-store' })
        .then((r) => r.json())
        .then((d: { locked?: boolean; attempts?: number; remainingAttempts?: number; lockedUntilMs?: number }) => {
          if (d.locked && typeof d.lockedUntilMs === 'number' && d.lockedUntilMs > Date.now()) {
            setNowMs(Date.now());
            setAdminLoginLockout({
              locked: true,
              attempts: d.attempts ?? 5,
              remainingAttempts: 0,
              lockedUntilMs: d.lockedUntilMs,
            });
          } else if (typeof d.attempts === 'number' && d.attempts > 0) {
            setAdminLoginLockout({
              locked: false,
              attempts: d.attempts,
              remainingAttempts: d.remainingAttempts ?? Math.max(0, 5 - d.attempts),
              lockedUntilMs: 0,
            });
          } else {
            setAdminLoginLockout(null);
          }
        })
        .catch(() => {});
    }, 250);
    return () => clearTimeout(timer);
  }, [authReady, user, adminLoginEmail]);

  useEffect(() => {
    if (!authReady || !user || !isAdmin) return;
    let cancelled = false;
    user
      .getIdToken()
      .then((token) =>
        fetch('/api/admin/passcode', {
          headers: { Authorization: `Bearer ${token}` },
        }),
      )
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) {
          throw new Error(d.error || 'Unable to verify cloud passcode status.');
        }
        return d;
      })
      .then((d: {
        configured?: boolean;
        mode?: string;
        locked?: boolean;
        attempts?: number;
        remainingAttempts?: number;
        lockedUntilMs?: number;
      }) => {
        if (cancelled) return;
        setPasscodeStatus({
          loaded: true,
          configured: Boolean(d.configured),
          mode: d.mode || 'unclaimed',
        });
        if (d.locked && typeof d.lockedUntilMs === 'number' && d.lockedUntilMs > Date.now()) {
          setNowMs(Date.now());
          setPasscodeLockout({
            locked: true,
            attempts: d.attempts ?? 5,
            remainingAttempts: 0,
            lockedUntilMs: d.lockedUntilMs,
          });
        } else if (typeof d.attempts === 'number' && d.attempts > 0) {
          setPasscodeLockout({
            locked: false,
            attempts: d.attempts,
            remainingAttempts: d.remainingAttempts ?? Math.max(0, 5 - d.attempts),
            lockedUntilMs: 0,
          });
        } else {
          setPasscodeLockout(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setPasscodeStatus({ loaded: true, configured: false, mode: 'unclaimed' });
          if (err instanceof Error && err.message) {
            setPasscodeError(err.message);
          }
        }
      });
    return () => {
      cancelled = true;
    };
  }, [authReady, user, isAdmin]);

  const loadMonitoringSnapshot = useCallback(async () => {
    if (!user || !isAdmin) return;
    setMonitoringBusy(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/admin/monitoring', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || 'Failed to load monitoring snapshot.');
      }
      const data = (await res.json()) as AdminMonitoringSnapshot;
      setMonitoringData(data);
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to fetch monitoring metrics.',
      });
    } finally {
      setMonitoringBusy(false);
    }
  }, [user, isAdmin]);

  const loadAdminDatasets = useCallback(async () => {
    if (!user || !isAdmin) return;
    setBusy(true);
    try {
      const [u, t, extra, txs] = await Promise.all([
        adminFetchAllUsers(),
        adminFetchAllTickets(),
        adminFetchLogsAndSupport(),
        adminFetchAllPaymentTransactions(),
      ]);
      setUsersList(u);
      setTicketsList(t);
      setLogs(extra.logs);
      setSupportList(extra.supportRequests);
      setAdminsList(extra.admins);
      setPaymentTxs(txs);
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to fetch admin datasets.',
      });
    } finally {
      setBusy(false);
    }
  }, [user, isAdmin]);

  useEffect(() => {
    if (!authReady || !user || !isAdmin || !passcodeUnlocked) return;
    let cancelled = false;
    Promise.all([
      adminFetchAllUsers(),
      adminFetchAllTickets(),
      adminFetchLogsAndSupport(),
      adminFetchAllPaymentTransactions(),
    ])
      .then(([u, t, extra, txs]) => {
        if (cancelled) return;
        setUsersList(u);
        setTicketsList(t);
        setLogs(extra.logs);
        setSupportList(extra.supportRequests);
        setAdminsList(extra.admins);
        setPaymentTxs(txs);
      })
      .catch((err) => {
        if (!cancelled) {
          setStatusMsg({
            type: 'err',
            text: err instanceof Error ? err.message : 'Unable to fetch admin datasets.',
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [authReady, user, isAdmin, passcodeUnlocked]);

  useEffect(() => {
    if (
      !authReady ||
      !user ||
      !isAdmin ||
      !passcodeUnlocked ||
      (activeModule !== 'monitoring' && activeModule !== 'payments')
    ) {
      return;
    }
    let cancelled = false;
    user
      .getIdToken()
      .then((token) =>
        fetch('/api/admin/monitoring', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        }),
      )
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as AdminMonitoringSnapshot;
      })
      .then((data) => {
        if (!cancelled && data) setMonitoringData(data);
      })
      .catch(() => {});

    if (!liveMonitorPolling) {
      return () => {
        cancelled = true;
      };
    }
    const id = setInterval(() => {
      loadMonitoringSnapshot();
    }, 15000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [authReady, user, isAdmin, passcodeUnlocked, activeModule, liveMonitorPolling, loadMonitoringSnapshot]);

  const openGiftTicketModal = (presetUid?: string) => {
    const firstEligibleDraw =
      draws.find((d) => d.status === 'ACTIVE') ||
      draws.find((d) => d.status !== 'COMPLETED') ||
      draws[0];
    setGiftTargetUid(presetUid || usersList[0]?.pub.uid || '');
    setGiftDrawId(firstEligibleDraw?.drawId || '');
    setGiftQuantity(1);
    setGiftNote('');
    setGiftUserSearch('');
    setGiftModalOpen(true);
  };

  const handleGiftFreeTicketSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || giftBusy) return;
    const target = usersList.find((u) => u.pub.uid === giftTargetUid);
    if (!target) {
      setStatusMsg({ type: 'err', text: 'Please select a user to receive the free ticket.' });
      return;
    }
    if (!giftDrawId) {
      setStatusMsg({ type: 'err', text: 'Please select a draw.' });
      return;
    }

    setGiftBusy(true);
    setStatusMsg(null);
    try {
      const targetName = target.priv?.fullName || target.pub.displayName;
      const result = await adminGiftFreeTickets({
        targetUid: target.pub.uid,
        targetDisplayName: targetName,
        drawId: giftDrawId,
        quantity: giftQuantity,
        giftNote,
        actorUid: user.uid,
        actorEmail: user.email || '',
      });
      await Promise.all([loadAdminDatasets(), refreshPlatformData()]);
      const ticketRange =
        result.tickets.length > 1
          ? `${result.tickets[0].ticketId} - ${result.tickets[result.tickets.length - 1].ticketId}`
          : result.tickets[0]?.ticketId || '';
      setGiftModalOpen(false);
      setStatusMsg({
        type: 'ok',
        text: `Gifted ${result.tickets.length} free ticket(s) (${ticketRange}) to ${targetName}.${result.drawClosedAutomatically ? ' Draw reached 100% capacity and started countdown.' : ''}`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to gift free ticket.',
      });
    } finally {
      setGiftBusy(false);
    }
  };

  const handlePasscodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setPasscodeError('');
    try {
      const token = await user.getIdToken();
      const action = resetPasscodeMode
        ? 'reset'
        : passcodeStatus.configured
          ? 'verify'
          : 'claim';
      const res = await fetch('/api/admin/passcode', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action,
          passcode: passcodeInput,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        mode?: string;
        locked?: boolean;
        attempts?: number;
        remainingAttempts?: number;
        lockedUntilMs?: number;
      };
      if (!res.ok) {
        if (res.status === 429 || data.locked) {
          setNowMs(Date.now());
          setPasscodeLockout({
            locked: true,
            attempts: data.attempts ?? 5,
            remainingAttempts: 0,
            lockedUntilMs: data.lockedUntilMs || Date.now() + 60 * 60 * 1000,
          });
        } else if (typeof data.attempts === 'number') {
          setPasscodeLockout({
            locked: false,
            attempts: data.attempts,
            remainingAttempts: data.remainingAttempts ?? Math.max(0, 5 - data.attempts),
            lockedUntilMs: 0,
          });
        }
        throw new Error(data.error || 'Passcode verification failed.');
      }
      setPasscodeLockout(null);
      setPasscodeStatus((prev) => ({ ...prev, configured: true, mode: data.mode || prev.mode }));
      setPasscodeUnlocked(true);
      setResetPasscodeMode(false);
      setPasscodeInput('');
    } catch (err) {
      setPasscodeError(err instanceof Error ? err.message : 'Passcode rejected.');
    }
  };

  const handleSeedDatabase = async () => {
    if (!user) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      await seedInitialPlatformData(user.uid, user.email || '');
      await Promise.all([refreshPlatformData(), loadAdminDatasets()]);
      setStatusMsg({
        type: 'ok',
        text: 'Initialized live CMS, ticket counter, demonstration draws, and founding winners in Firestore.',
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to initialize database.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCms = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      await saveWebsiteSettings(cmsDraft, user.uid, user.email || '');
      await refreshPlatformData();
      await loadAdminDatasets();
      setStatusMsg({
        type: 'ok',
        text: 'Website CMS & Settings published live.',
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to publish CMS changes.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAdminEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const emailNormalized = adminLoginEmail.trim().toLowerCase();
    setAdminLoginBusy(true);
    setAdminLoginErr('');
    setAdminLoginInfo('');
    try {
      const checkRes = await fetch('/api/auth/login-attempt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'check', email: emailNormalized, scope: 'admin' }),
      });
      const checkData = (await checkRes.json()) as {
        locked?: boolean;
        lockedUntilMs?: number;
        error?: string;
      };
      if (checkRes.status === 429 || checkData.locked) {
        setNowMs(Date.now());
        setAdminLoginLockout({
          locked: true,
          attempts: 5,
          remainingAttempts: 0,
          lockedUntilMs: checkData.lockedUntilMs || Date.now() + 60 * 60 * 1000,
        });
        setAdminLoginErr(
          checkData.error ||
            'Maximum 5 wrong password attempts reached. Please try again after 1 hour.',
        );
        return;
      }

      const signedIn = await handleEmailSignIn(adminLoginEmail, adminLoginPassword);
      await fetch('/api/auth/login-attempt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'success', email: emailNormalized, scope: 'admin' }),
      }).catch(() => {});
      setAdminLoginLockout(null);

      if (!signedIn.emailVerified) {
        setAdminLoginErr(
          `Your admin email (${signedIn.email}) is not verified yet. Check your inbox and verify first.`,
        );
      }
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      const isCredentialFailure =
        code === 'auth/invalid-credential' ||
        code === 'auth/wrong-password' ||
        code === 'auth/user-not-found' ||
        code === 'auth/too-many-requests';

      if (isCredentialFailure) {
        try {
          const failRes = await fetch('/api/auth/login-attempt', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'failure', email: emailNormalized, scope: 'admin' }),
          });
          const failData = (await failRes.json()) as {
            locked?: boolean;
            attempts?: number;
            remainingAttempts?: number;
            lockedUntilMs?: number;
            error?: string;
          };
          if (failRes.status === 429 || failData.locked) {
            setNowMs(Date.now());
            setAdminLoginLockout({
              locked: true,
              attempts: 5,
              remainingAttempts: 0,
              lockedUntilMs: failData.lockedUntilMs || Date.now() + 60 * 60 * 1000,
            });
            setAdminLoginErr(
              failData.error ||
                'Wrong password entered 5 times. Login locked for 1 hour — please try again after 1 hour.',
            );
            return;
          }
          const attempts = failData.attempts ?? 1;
          const remaining = failData.remainingAttempts ?? Math.max(0, 5 - attempts);
          setAdminLoginLockout({
            locked: false,
            attempts,
            remainingAttempts: remaining,
            lockedUntilMs: 0,
          });
          setAdminLoginErr(
            failData.error ||
              `Invalid email or password. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining before 1-hour lock (${attempts}/5).`,
          );
          return;
        } catch {
          // Fall back to standard Firebase formatting
        }
      }
      setAdminLoginErr(formatFirebaseAuthError(err));
    } finally {
      setAdminLoginBusy(false);
    }
  };

  const handleDrawImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setStatusMsg(null);
    try {
      const compressed = await compressImageFile(file, 960, 0.82, 175000, 16 / 9);
      setDrawForm((prev) => ({ ...prev, prizeImageUrl: compressed }));
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to compress prize image.',
      });
    }
  };

  const handleQuickUpdateDrawLimit = async (draw: DemonstrationDraw, nextMaxEntries: number) => {
    if (!user) return;
    const clamped = Math.max(Math.max(3, draw.currentEntries), Math.floor(nextMaxEntries));
    if (!Number.isFinite(clamped) || clamped < 3) {
      setStatusMsg({ type: 'err', text: 'Ticket limit must be at least 3.' });
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const nextStatus: DemonstrationDraw['status'] =
        draw.status === 'FULL' && clamped > draw.currentEntries ? 'ACTIVE' : draw.status;
      await saveDemonstrationDraw(
        {
          ...draw,
          maxEntries: clamped,
          status: nextStatus,
        },
        user.uid,
        user.email || '',
        false,
      );
      setLimitEdits((prev) => ({ ...prev, [draw.drawId]: String(clamped) }));
      await refreshPlatformData();
      setStatusMsg({
        type: 'ok',
        text: `Updated ticket limit for ${draw.name} to ${clamped.toLocaleString('en-IN')} tickets.`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update ticket limit.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleQuickToggleBooking = async (draw: DemonstrationDraw) => {
    if (!user) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const opening = draw.status !== 'ACTIVE';
      if (opening && draw.currentEntries >= draw.maxEntries) {
        setStatusMsg({
          type: 'err',
          text: `Cannot open booking for ${draw.name} because current entries (${draw.currentEntries}) reached limit (${draw.maxEntries}). Increase the limit first.`,
        });
        setBusy(false);
        return;
      }
      const nextStatus: DemonstrationDraw['status'] = opening ? 'ACTIVE' : 'LOCKED';
      await saveDemonstrationDraw(
        {
          ...draw,
          status: nextStatus,
        },
        user.uid,
        user.email || '',
        false,
      );
      await refreshPlatformData();
      setStatusMsg({
        type: 'ok',
        text: opening
          ? `Booking opened for ${draw.name} (${draw.drawId}).`
          : `Booking stopped for ${draw.name} (${draw.drawId}).`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to update booking state.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDraw = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const normalizedId = drawForm.drawId.trim().replace(/[^a-zA-Z0-9_-]/g, '-');
      await saveDemonstrationDraw(
        {
          ...drawForm,
          drawId: normalizedId,
          ticketPrice: Number(drawForm.ticketPrice ?? 199),
          currency: drawForm.currency || 'INR',
          maxEntries: Number(drawForm.maxEntries),
          currentEntries: Number(drawForm.currentEntries),
        },
        user.uid,
        user.email || '',
        !editingExistingDraw,
      );
      await Promise.all([refreshPlatformData(), loadAdminDatasets()]);
      setStatusMsg({
        type: 'ok',
        text: `Draw ${normalizedId} saved cleanly.`,
      });
      setEditingExistingDraw(false);
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save draw.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleAdminApproveOrder = async (tx: PaymentTransactionRecord, overrideUtr?: string) => {
    if (!user) return;
    setTxBusyId(tx.orderId);
    setStatusMsg(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/payments/admin-verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          orderId: tx.orderId,
          action: 'APPROVE',
          ...(overrideUtr ? { utrNumber: normalizeUtrNumber(overrideUtr) } : {}),
        }),
      });
      const data = (await res.json()) as {
        approved?: boolean;
        needsTicketIssuance?: boolean;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Unable to approve payment order.');
      }

      let issuedCount = 0;
      if (data.needsTicketIssuance) {
        const issueRes = await fetch('/api/payments/verify-and-issue', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ orderId: tx.orderId, triggerSource: 'ADMIN_RETRY' }),
          cache: 'no-store',
        });
        const issueData = (await issueRes.json().catch(() => ({}))) as {
          tickets?: TicketRecord[];
          error?: string;
        };
        if (!issueRes.ok && issueRes.status !== 202) {
          throw new Error(issueData.error || 'Approved order, but ticket issuance failed.');
        }
        issuedCount = issueData.tickets?.length || 0;
      }

      await Promise.all([refreshPlatformData(), loadAdminDatasets()]);
      setStatusMsg({
        type: 'ok',
        text:
          issuedCount > 0
            ? `Order ${tx.orderId} approved and ${issuedCount} ticket(s) issued to ${tx.displayName}.`
            : `Order ${tx.orderId} approved.`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Order approval failed.',
      });
    } finally {
      setTxBusyId('');
    }
  };

  const handleAdminIssueVerifiedOrderTickets = async (tx: PaymentTransactionRecord) => {
    if (!user) return;
    setTxBusyId(tx.orderId);
    setStatusMsg(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/payments/verify-and-issue', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ orderId: tx.orderId, triggerSource: 'ADMIN_RETRY' }),
        cache: 'no-store',
      });
      const data = (await res.json().catch(() => ({}))) as {
        ticketsIssued?: boolean;
        tickets?: TicketRecord[];
        error?: string;
        ticketErrorReason?: string;
      };
      if (!res.ok && res.status !== 202) {
        throw new Error(data.ticketErrorReason || data.error || 'Failed to verify and issue tickets.');
      }
      if (data.ticketsIssued || (Array.isArray(data.tickets) && data.tickets.length > 0)) {
        const issuedIds = (data.tickets || []).map((t) => t.ticketId).filter(Boolean);
        setPaymentTxs((prev) =>
          prev.map((item) =>
            item.orderId === tx.orderId
              ? {
                  ...item,
                  ticketsIssued: true,
                  ticketGenerationStatus: 'ISSUED',
                  ...(issuedIds.length > 0 ? { issuedTicketIds: issuedIds } : {}),
                }
              : item,
          ),
        );
      }
      await Promise.all([refreshPlatformData(), loadAdminDatasets()]);
      setStatusMsg({
        type: 'ok',
        text: `Issued ${data.tickets?.length || tx.quantity} ticket(s) for verified order ${tx.orderId}.`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to issue tickets.',
      });
    } finally {
      setTxBusyId('');
    }
  };

  const handleAdminRecoverByReference = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const raw = recoverRefInput.trim();
    if (!raw) {
      setStatusMsg({
        type: 'err',
        text: 'Enter an Order ID (ORD_...) or 12-digit Transaction Reference / UTR.',
      });
      return;
    }
    setRecoverRefBusy(true);
    setStatusMsg(null);
    try {
      const token = await user.getIdToken();
      const looksLikeOrderId = raw.toUpperCase().startsWith('ORD_');
      const res = await fetch('/api/payments/verify-and-issue', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(
          looksLikeOrderId
            ? { orderId: raw, triggerSource: 'ADMIN_RETRY' }
            : { transactionRef: raw, triggerSource: 'ADMIN_RETRY' },
        ),
        cache: 'no-store',
      });
      const data = (await res.json().catch(() => ({}))) as {
        orderId?: string;
        alreadyIssued?: boolean;
        tickets?: TicketRecord[];
        error?: string;
        ticketErrorReason?: string;
      };
      if (!res.ok) {
        throw new Error(
          data.ticketErrorReason || data.error || 'Could not recover ticket for that reference.',
        );
      }
      await Promise.all([refreshPlatformData(), loadAdminDatasets()]);
      setRecoverRefInput('');
      setStatusMsg({
        type: 'ok',
        text: data.alreadyIssued
          ? `Order ${data.orderId || raw} already has ${data.tickets?.length || 1} verified ticket(s) issued.`
          : `Recovered payment ${data.orderId || raw}: issued ${data.tickets?.length || 1} ticket(s) cleanly.`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Ticket recovery failed.',
      });
    } finally {
      setRecoverRefBusy(false);
    }
  };

  const ticketsByOrderId = useMemo(() => {
    const map = new Map<string, TicketRecord[]>();
    for (const t of ticketsList) {
      const oid = t.orderId || t.paymentOrderId;
      if (!oid) continue;
      const arr = map.get(oid);
      if (arr) {
        arr.push(t);
      } else {
        map.set(oid, [t]);
      }
    }
    return map;
  }, [ticketsList]);

  const isOrderTicketGenerated = useCallback(
    (tx: PaymentTransactionRecord) =>
      Boolean(tx.ticketsIssued) ||
      tx.ticketGenerationStatus === 'ISSUED' ||
      (Array.isArray(tx.issuedTicketIds) && tx.issuedTicketIds.length > 0) ||
      ticketsByOrderId.has(tx.orderId),
    [ticketsByOrderId],
  );

  const isOrderPaymentVerified = useCallback(
    (tx: PaymentTransactionRecord) =>
      tx.status === 'PAYMENT_SUCCESSFUL' &&
      (Boolean(tx.gatewayVerifiedSig) ||
        Boolean(tx.verifiedByAdmin) ||
        Boolean(tx.paymentConfirmedAtIso) ||
        Boolean(tx.utrNumber) ||
        Boolean(tx.gatewayPaymentId)),
    [],
  );

  const unissuedPaymentCandidates = useMemo(
    () =>
      paymentTxs.filter(
        (tx) => isOrderPaymentVerified(tx) && !isOrderTicketGenerated(tx),
      ),
    [isOrderPaymentVerified, isOrderTicketGenerated, paymentTxs],
  );

  const paidUnissuedCount = unissuedPaymentCandidates.length;

  const paidAwaitingApprovalTxs = useMemo(() => {
    const q = approvalSearch.trim().toLowerCase();
    return paymentTxs.filter((tx) => {
      if (!isOrderPaymentVerified(tx) || isOrderTicketGenerated(tx)) return false;
      if (!q) return true;
      const u = userMapByUid.get(tx.userId);
      const hay = [
        tx.orderId,
        tx.displayName,
        tx.userId,
        tx.drawName,
        tx.drawId,
        tx.utrNumber || '',
        tx.gatewayPaymentId || '',
        u?.priv?.email || '',
        u?.priv?.mobileNumber || '',
        u?.priv?.fullName || '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [approvalSearch, isOrderPaymentVerified, isOrderTicketGenerated, paymentTxs, userMapByUid]);

  const issuedPaidTxs = useMemo(() => {
    const q = approvalSearch.trim().toLowerCase();
    return paymentTxs.filter((tx) => {
      if (!isOrderTicketGenerated(tx)) return false;
      if (!q) return true;
      const u = userMapByUid.get(tx.userId);
      const linkedTickets = ticketsByOrderId.get(tx.orderId) || [];
      const hay = [
        tx.orderId,
        tx.displayName,
        tx.userId,
        tx.drawName,
        tx.drawId,
        tx.utrNumber || '',
        tx.gatewayPaymentId || '',
        ...(tx.issuedTicketIds || []),
        ...linkedTickets.map((t) => `${t.ticketId} ${t.ticketNumber || ''}`),
        u?.priv?.email || '',
        u?.priv?.mobileNumber || '',
        u?.priv?.fullName || '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [approvalSearch, isOrderTicketGenerated, paymentTxs, ticketsByOrderId, userMapByUid]);

  const pendingOrCancelledOrderCount = useMemo(
    () =>
      paymentTxs.filter(
        (tx) =>
          !isOrderTicketGenerated(tx) &&
          (tx.status === 'PAYMENT_PENDING' ||
            tx.status === 'PAYMENT_PROCESSING' ||
            tx.status === 'PAYMENT_CANCELLED' ||
            tx.status === 'PAYMENT_FAILED'),
      ).length,
    [isOrderTicketGenerated, paymentTxs],
  );

  const handleToggleAutoApprove = useCallback(async () => {
    if (!user || autoApproveBusy) return;
    const nextEnabled = !Boolean(settings.autoApproveTicketIssuance);
    setAutoApproveBusy(true);
    setStatusMsg(null);
    try {
      await saveWebsiteSettings(
        { ...settings, autoApproveTicketIssuance: nextEnabled },
        user.uid,
        user.email || '',
      );
      if (nextEnabled) {
        autoIssuedPaidOrdersRef.current.clear();
      }
      await refreshPlatformData();
      setStatusMsg({
        type: 'ok',
        text: nextEnabled
          ? 'Auto-Approve turned ON — verified payments will now generate tickets automatically.'
          : 'Auto-Approve turned OFF — verified payments will wait in Ticket Approvals for Admin approval.',
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to update Auto-Approve setting.',
      });
    } finally {
      setAutoApproveBusy(false);
    }
  }, [autoApproveBusy, refreshPlatformData, settings, user]);

  const handleAdminBulkIssueAllPaid = useCallback(async () => {
    if (!user || bulkRecoverBusy) return;
    if (unissuedPaymentCandidates.length === 0) {
      setStatusMsg({
        type: 'ok',
        text: 'All paid payment orders already have their tickets issued.',
      });
      return;
    }

    setBulkRecoverBusy(true);
    setStatusMsg(null);
    let issuedOrders = 0;
    let issuedTicketsCount = 0;
    let alreadyIssuedCount = 0;
    let stillPendingCount = 0;
    const failedMsgs: string[] = [];

    try {
      const token = await user.getIdToken();
      for (let i = 0; i < unissuedPaymentCandidates.length; i++) {
        const tx = unissuedPaymentCandidates[i];
        setBulkRecoverProgress(
          `Checking ${i + 1}/${unissuedPaymentCandidates.length}: ${tx.orderId}`,
        );
        try {
          const res = await fetch('/api/payments/verify-and-issue', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ orderId: tx.orderId, triggerSource: 'ADMIN_RETRY' }),
            cache: 'no-store',
          });
          const data = (await res.json().catch(() => ({}))) as {
            status?: string;
            ticketsIssued?: boolean;
            issuedNow?: boolean;
            alreadyIssued?: boolean;
            tickets?: TicketRecord[];
            ticketErrorReason?: string;
            error?: string;
          };
          if (data.issuedNow) {
            issuedOrders += 1;
            issuedTicketsCount += data.tickets?.length || tx.quantity;
          } else if (data.ticketsIssued || data.alreadyIssued) {
            alreadyIssuedCount += 1;
          } else if (data.ticketErrorReason || (!res.ok && res.status !== 202)) {
            failedMsgs.push(
              `${tx.orderId}: ${data.ticketErrorReason || data.error || 'Ticket issue failed'}`,
            );
          } else {
            stillPendingCount += 1;
          }
        } catch (err) {
          failedMsgs.push(
            `${tx.orderId}: ${err instanceof Error ? err.message : 'Network error'}`,
          );
        }

        if (i < unissuedPaymentCandidates.length - 1) {
          await new Promise((r) => setTimeout(r, 200));
        }
      }

      await Promise.all([refreshPlatformData(), loadAdminDatasets()]);

      const parts: string[] = [];
      if (issuedOrders > 0) {
        parts.push(`Issued ${issuedTicketsCount} ticket(s) across ${issuedOrders} paid order(s)`);
      }
      if (alreadyIssuedCount > 0) {
        parts.push(`${alreadyIssuedCount} already issued`);
      }
      if (stillPendingCount > 0) {
        parts.push(`${stillPendingCount} unpaid / awaiting UPI confirmation`);
      }
      if (failedMsgs.length > 0) {
        parts.push(`Errors: ${failedMsgs.slice(0, 3).join('; ')}`);
      }

      setStatusMsg({
        type: failedMsgs.length > 0 && issuedOrders === 0 ? 'err' : 'ok',
        text:
          parts.length > 0
            ? parts.join(' · ')
            : 'Checked all open payment orders — no new paid tickets to issue.',
      });
    } finally {
      setBulkRecoverBusy(false);
      setBulkRecoverProgress('');
    }
  }, [
    bulkRecoverBusy,
    loadAdminDatasets,
    refreshPlatformData,
    unissuedPaymentCandidates,
    user,
  ]);

  const autoApproveEnabled = Boolean(settings.autoApproveTicketIssuance);

  useEffect(() => {
    if (
      !authReady ||
      !user ||
      !isAdmin ||
      !passcodeUnlocked ||
      !autoApproveEnabled ||
      paymentTxs.length === 0
    ) {
      return;
    }
    const paidQueue = paymentTxs.filter(
      (tx) =>
        isOrderPaymentVerified(tx) &&
        !isOrderTicketGenerated(tx) &&
        !autoIssuedPaidOrdersRef.current.has(tx.orderId),
    );
    if (paidQueue.length === 0) return;

    for (const tx of paidQueue) {
      autoIssuedPaidOrdersRef.current.add(tx.orderId);
    }

    let cancelled = false;
    void (async () => {
      let recoveredAny = false;
      let recoveredTickets = 0;
      let recoveredOrders = 0;
      try {
        const token = await user.getIdToken();
        for (let i = 0; i < paidQueue.length; i++) {
          if (cancelled) return;
          const tx = paidQueue[i];
          const res = await fetch('/api/payments/verify-and-issue', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ orderId: tx.orderId, triggerSource: 'ADMIN_RETRY' }),
            cache: 'no-store',
          }).catch(() => null);
          if (res?.ok) {
            const data = (await res.json().catch(() => ({}))) as {
              issuedNow?: boolean;
              ticketsIssued?: boolean;
              tickets?: TicketRecord[];
            };
            if (data.issuedNow || data.ticketsIssued) {
              recoveredAny = true;
              if (data.issuedNow) {
                recoveredOrders += 1;
                recoveredTickets += data.tickets?.length || tx.quantity;
              }
            }
          }
          if (i < paidQueue.length - 1) {
            await new Promise((r) => setTimeout(r, 150));
          }
        }
        if (!cancelled && recoveredAny) {
          await Promise.all([refreshPlatformData(), loadAdminDatasets()]);
          if (recoveredOrders > 0) {
            setStatusMsg({
              type: 'ok',
              text: `Auto-Approve generated ${recoveredTickets} ticket(s) for ${recoveredOrders} verified paid order(s).`,
            });
          }
        }
      } catch {
        // Ignore transient background errors; manual button remains available
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    authReady,
    autoApproveEnabled,
    isAdmin,
    isOrderPaymentVerified,
    isOrderTicketGenerated,
    loadAdminDatasets,
    passcodeUnlocked,
    paymentTxs,
    refreshPlatformData,
    user,
  ]);

  const handleAdminVerifyTicket = async (ticket: TicketRecord) => {
    if (!user) return;
    setTicketVerificationMap((prev) => ({
      ...prev,
      [ticket.ticketId]: { checking: true },
    }));
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/tickets/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ ticketId: ticket.ticketId }),
        cache: 'no-store',
      });
      const data = (await res.json().catch(() => ({}))) as {
        found?: boolean;
        authentic?: boolean;
        signatureMode?: string;
        error?: string;
      };
      if (!res.ok) {
        setTicketVerificationMap((prev) => ({
          ...prev,
          [ticket.ticketId]: {
            checking: false,
            authentic: false,
            summary: data.error || 'Verification request failed.',
          },
        }));
        return;
      }
      const isLegacy = data.signatureMode === 'LEGACY_OR_GIFT_RECORD';
      setTicketVerificationMap((prev) => ({
        ...prev,
        [ticket.ticketId]: {
          checking: false,
          authentic: Boolean(data.authentic),
          legacy: isLegacy,
          summary: data.authentic
            ? isLegacy
              ? 'Valid Gift/Legacy Record'
              : 'HMAC-SHA256 Verified Authentic'
            : 'Signature Mismatch',
        },
      }));
    } catch {
      setTicketVerificationMap((prev) => ({
        ...prev,
        [ticket.ticketId]: {
          checking: false,
          authentic: false,
          summary: 'Network verification error',
        },
      }));
    }
  };

  const handleAdminRejectOrder = async (tx: PaymentTransactionRecord) => {
    if (!user) return;
    setTxBusyId(tx.orderId);
    setStatusMsg(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/payments/admin-verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          orderId: tx.orderId,
          action: 'REJECT',
          reason: 'UTR / payment could not be verified against merchant statement.',
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Unable to reject order.');
      }
      await loadAdminDatasets();
      setStatusMsg({
        type: 'ok',
        text: `Order ${tx.orderId} marked as PAYMENT_FAILED.`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Order rejection failed.',
      });
    } finally {
      setTxBusyId('');
    }
  };

  const handleAdminReconcileOrder = async (tx: PaymentTransactionRecord) => {
    if (!user) return;
    setTxBusyId(tx.orderId);
    setStatusMsg(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/payments/verify-and-issue', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ orderId: tx.orderId, triggerSource: 'RECONCILE' }),
        cache: 'no-store',
      });
      const data = (await res.json().catch(() => ({}))) as {
        status?: string;
        ticketsIssued?: boolean;
        issuedNow?: boolean;
        awaitingAdminApproval?: boolean;
        tickets?: TicketRecord[];
        ticketErrorReason?: string;
        error?: string;
      };
      if (!res.ok && res.status !== 202) {
        throw new Error(data.error || 'Reconciliation failed.');
      }
      if (data.issuedNow) {
        setStatusMsg({
          type: 'ok',
          text: `Verified ${tx.orderId} and auto-issued ${data.tickets?.length || tx.quantity} ticket(s).`,
        });
      } else if (data.awaitingAdminApproval) {
        setStatusMsg({
          type: 'ok',
          text: `Payment verified for ${tx.orderId} — moved to Ticket Approvals queue for Admin approval.`,
        });
      } else if (res.status === 202) {
        setStatusMsg({
          type: 'err',
          text: data.ticketErrorReason || data.error || `Paid order ${tx.orderId} failed ticket generation.`,
        });
      } else {
        setStatusMsg({
          type: 'ok',
          text: `Order ${tx.orderId} synced — status: ${data.status || tx.status}.`,
        });
      }
      await Promise.all([refreshPlatformData(), loadAdminDatasets()]);
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Order sync failed.',
      });
    } finally {
      setTxBusyId('');
    }
  };

  const handleAdminSubmitRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !refundTargetTx) return;
    setRefundBusy(true);
    setStatusMsg(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/payments/refund', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          orderId: refundTargetTx.orderId,
          refundAmount: Number(refundAmountInput || refundTargetTx.amount),
          refundReason: refundReasonInput.trim() || 'Admin initiated refund',
          ...(refundUtrInput.trim() ? { refundUtr: refundUtrInput.trim() } : {}),
        }),
      });
      const data = (await res.json()) as {
        refundId?: string;
        status?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Refund failed.');
      }
      setRefundTargetTx(null);
      setRefundAmountInput('');
      setRefundReasonInput('');
      setRefundUtrInput('');
      await loadAdminDatasets();
      setStatusMsg({
        type: 'ok',
        text: `Refund ${data.refundId || ''} recorded (${data.status || 'REFUND_INITIATED'}).`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to process refund.',
      });
    } finally {
      setRefundBusy(false);
    }
  };

  const handlePublishWinners = async (draw: DemonstrationDraw) => {
    if (!user) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const token = await user.getIdToken();
      const drawTickets = await adminFetchDrawTickets(draw.drawId);
      const candidateEntries =
        drawTickets.length > 0
          ? drawTickets.map((t) => ({
              userId: t.userId,
              ticketId: t.ticketId,
              displayName: t.displayName,
            }))
          : [
              { userId: 'sim-p1', ticketId: 'BG-DEMO-900001', displayName: 'Cohort Alpha' },
              { userId: 'sim-p2', ticketId: 'BG-DEMO-900002', displayName: 'Cohort Beta' },
              { userId: 'sim-p3', ticketId: 'BG-DEMO-900003', displayName: 'Cohort Gamma' },
            ];

      const res = await fetch('/api/draws/select-winners', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          drawId: draw.drawId,
          drawName: draw.name,
          entries: candidateEntries,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Server selection failed.');
      }
      await adminPublishSimulatedWinners(
        draw.drawId,
        data.winners,
        data.auditHash,
        user.uid,
        user.email || '',
        draw.prizeTitle,
      );
      await Promise.all([refreshPlatformData(), loadAdminDatasets()]);
      setStatusMsg({
        type: 'ok',
        text: `Published ${data.winners.length} verified winners for ${draw.drawId}. Audit Hash: ${data.auditHash.slice(0, 16)}...`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Winner publication failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCustomWinner = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const selectedDraw = draws.find((d) => d.drawId === customWinnerDrawId) ?? draws[0];
    if (!selectedDraw) {
      setStatusMsg({ type: 'err', text: 'Create or select a draw first.' });
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const posLabel: DemonstrationWinner['positionLabel'] =
        customWinnerPosition === 1
          ? 'First Demonstration Winner'
          : customWinnerPosition === 2
            ? 'Second Demonstration Winner'
            : 'Third Demonstration Winner';

      const matchedTicket = ticketsList.find(
        (t) => t.ticketId.toUpperCase() === customWinnerTicketId.trim().toUpperCase(),
      );

      await adminSaveCustomWinner(
        {
          winnerId: `${selectedDraw.drawId}-pos-${customWinnerPosition}`,
          drawId: selectedDraw.drawId,
          drawName: selectedDraw.name,
          userId:
            customWinnerUserId.trim() ||
            matchedTicket?.userId ||
            `admin-announced-${customWinnerPosition}`,
          displayName: customWinnerName.trim(),
          ticketId: customWinnerTicketId.trim().toUpperCase(),
          position: customWinnerPosition,
          positionLabel: posLabel,
          prizeTitle: customWinnerPrize.trim() || selectedDraw.prizeTitle,
          showOnHomepage: customWinnerHomepage,
          auditSeed: `admin-verified-${Date.now()}`,
          simulated: true,
        },
        user.uid,
        user.email || '',
      );
      setCustomWinnerName('');
      setCustomWinnerTicketId('');
      setCustomWinnerUserId('');
      setCustomWinnerPrize('');
      await Promise.all([refreshPlatformData(), loadAdminDatasets()]);
      setStatusMsg({
        type: 'ok',
        text: `Announced Position #${customWinnerPosition} winner for ${selectedDraw.name}.`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to announce winner.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleExportBackup = () => {
    const snapshot = {
      exportedAt: new Date().toISOString(),
      platform: 'BLACK GOLD',
      settings: cmsDraft,
      draws,
      winners,
      ticketsCount: ticketsList.length,
      usersCount: usersList.length,
      paymentTransactionsCount: paymentTxs.length,
      paymentTransactions: paymentTxs,
      logs,
    };
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `black-gold-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const parsedBankEntries = useMemo(() => parseBankStatementUtrEntries(bankSmsText), [bankSmsText]);

  const filteredPaymentTxs = useMemo(() => {
    const q = txSearch.trim().toLowerCase();
    return paymentTxs.filter((tx) => {
      if (txStatusFilter === 'NEEDS_ACTION') {
        const needsAction =
          tx.status === 'PAYMENT_PROCESSING' ||
          Boolean(tx.escalatedToAdmin) ||
          (tx.status === 'PAYMENT_SUCCESSFUL' && !tx.ticketsIssued);
        if (!needsAction) return false;
      } else if (txStatusFilter === 'TICKET_RETRY') {
        const isTicketRetry =
          tx.ticketGenerationStatus === 'FAILED_RETRY' ||
          (tx.status === 'PAYMENT_SUCCESSFUL' && !tx.ticketsIssued);
        if (!isTicketRetry) return false;
      } else if (txStatusFilter === 'REFUNDED') {
        if (!tx.status.startsWith('REFUND_')) return false;
      } else if (txStatusFilter !== 'ALL' && tx.status !== txStatusFilter) {
        return false;
      }

      if (!q) return true;
      return (
        tx.orderId.toLowerCase().includes(q) ||
        tx.displayName.toLowerCase().includes(q) ||
        tx.userId.toLowerCase().includes(q) ||
        tx.drawName.toLowerCase().includes(q) ||
        (tx.utrNumber || '').toLowerCase().includes(q) ||
        (tx.gatewayPaymentId || '').toLowerCase().includes(q)
      );
    });
  }, [paymentTxs, txStatusFilter, txSearch]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return usersList.filter(({ pub, priv }) => {
      const hasBank = Boolean(priv?.bankAccountNumber);
      if (userBankFilter === 'BANK_ADDED' && !hasBank) return false;
      if (userBankFilter === 'BANK_PENDING' && hasBank) return false;
      if (!q) return true;
      return (
        pub.displayName.toLowerCase().includes(q) ||
        pub.uid.toLowerCase().includes(q) ||
        (priv?.fullName || '').toLowerCase().includes(q) ||
        (priv?.email || '').toLowerCase().includes(q) ||
        (priv?.mobileNumber || '').toLowerCase().includes(q) ||
        (priv?.lastLoginIp || '').toLowerCase().includes(q) ||
        (priv?.signupIp || '').toLowerCase().includes(q) ||
        (priv?.bankUpdatedIp || '').toLowerCase().includes(q) ||
        (priv?.bankName || '').toLowerCase().includes(q) ||
        (priv?.bankAccountNumber || '').toLowerCase().includes(q) ||
        (priv?.bankIfscCode || '').toLowerCase().includes(q)
      );
    });
  }, [usersList, userSearch, userBankFilter]);

  const filteredTickets = useMemo(() => {
    const q = ticketSearch.trim().toLowerCase();
    return ticketsList.filter((t) => {
      if (ticketDrawFilter !== 'ALL' && t.drawId !== ticketDrawFilter) return false;
      if (ticketPaymentFilter === 'ADMIN_GIFT' && t.paymentMethod !== 'ADMIN_GIFT') return false;
      if (
        ticketPaymentFilter === 'PAID' &&
        (t.paymentMethod === 'ADMIN_GIFT' || t.paymentStatus === 'FREE')
      ) {
        return false;
      }
      if (
        ticketPaymentFilter === 'FREE' &&
        (t.paymentStatus !== 'FREE' || t.paymentMethod === 'ADMIN_GIFT')
      ) {
        return false;
      }
      if (!q) return true;
      return (
        t.ticketId.toLowerCase().includes(q) ||
        (t.ticketNumber || '').toLowerCase().includes(q) ||
        t.userId.toLowerCase().includes(q) ||
        (t.userEmail || '').toLowerCase().includes(q) ||
        t.displayName.toLowerCase().includes(q) ||
        t.drawId.toLowerCase().includes(q) ||
        (t.paymentId || t.paymentRef || '').toLowerCase().includes(q) ||
        (t.orderId || t.paymentOrderId || '').toLowerCase().includes(q) ||
        (t.utrNumber || '').toLowerCase().includes(q)
      );
    });
  }, [ticketsList, ticketSearch, ticketDrawFilter, ticketPaymentFilter]);

  const overviewStats = useMemo(() => {
    const verifiedCount = usersList.filter((u) => u.pub.verifiedStatus === 'VERIFIED').length;
    const activeUsersCount = usersList.filter((u) => u.pub.accountStatus === 'ACTIVE').length;
    const activeDraws = draws.filter((d) => d.status === 'ACTIVE').length;
    const completedDraws = draws.filter((d) => d.status === 'COMPLETED').length;

    const now = nowMs > 0 ? new Date(nowMs) : null;
    const todayStart = now
      ? new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
      : 0;
    const yesterdayStart = todayStart - 24 * 60 * 60 * 1000;
    const tomorrowStart = todayStart + 24 * 60 * 60 * 1000;

    let soldTodayCount = 0;
    let soldTodayRevenue = 0;
    let soldYesterdayCount = 0;
    let soldYesterdayRevenue = 0;
    let totalRealRevenue = 0;

    const drawSalesMap: Record<
      string,
      { total: number; today: number; yesterday: number; revenue: number }
    > = {};

    for (const t of ticketsList) {
      const price = typeof t.ticketPrice === 'number' ? t.ticketPrice : 0;
      totalRealRevenue += price;
      if (!drawSalesMap[t.drawId]) {
        drawSalesMap[t.drawId] = { total: 0, today: 0, yesterday: 0, revenue: 0 };
      }
      drawSalesMap[t.drawId].total += 1;
      drawSalesMap[t.drawId].revenue += price;

      const entryTime = parseFirestoreTimestamp(t.entryDate)?.getTime() ?? null;
      if (now && entryTime !== null) {
        if (entryTime >= todayStart && entryTime < tomorrowStart) {
          soldTodayCount += 1;
          soldTodayRevenue += price;
          drawSalesMap[t.drawId].today += 1;
        } else if (entryTime >= yesterdayStart && entryTime < todayStart) {
          soldYesterdayCount += 1;
          soldYesterdayRevenue += price;
          drawSalesMap[t.drawId].yesterday += 1;
        }
      }
    }

    return {
      totalUsers: usersList.length,
      verifiedCount,
      activeUsersCount,
      totalRealTickets: ticketsList.length,
      totalRealRevenue,
      soldTodayCount,
      soldTodayRevenue,
      soldYesterdayCount,
      soldYesterdayRevenue,
      drawSalesMap,
      activeDraws,
      completedDraws,
    };
  }, [usersList, ticketsList, draws, nowMs]);

  return (
    <>
      <SiteHeader />
      <AuthModal />

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 lg:px-8">
        {!authReady ? (
          <div className="gold-border-surface rounded-2xl p-12 text-center text-sm text-[#a8a49c]">
            Checking administrative clearance...
          </div>
        ) : !user ? (
          <div className="gold-border-surface mx-auto max-w-md rounded-2xl p-5 sm:p-8">
            <div className="text-center">
              <Lock className="mx-auto h-10 w-10 text-[#d4af37]" />
              <h1 className="font-display mt-4 text-2xl font-bold text-[#f3f1eb]">
                Super Admin Login
              </h1>
              <p className="mt-2 text-xs text-[#a8a49c]">
                Sign in with your authorized Admin email and password to access the BLACK GOLD Admin
                Panel.
              </p>
            </div>

            {adminLoginErr && (
              <p className="mt-4 rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs text-red-200">
                {adminLoginErr}
              </p>
            )}
            {adminLoginInfo && (
              <p className="mt-4 rounded-lg border border-[#d4af37]/40 bg-[#d4af37]/10 px-3 py-2 text-xs text-[#f8e59d]">
                {adminLoginInfo}
              </p>
            )}

            <form onSubmit={handleAdminEmailLogin} className="mt-5 space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-[#d4d0c8]">
                  Admin Gmail / Email
                </label>
                <input
                  type="email"
                  required
                  value={adminLoginEmail}
                  onChange={(e) => setAdminLoginEmail(e.target.value)}
                  placeholder="Enter authorized admin email"
                  className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                />
              </div>
              <div>
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-medium text-[#d4d0c8]">
                    Admin Password
                  </label>
                  <button
                    type="button"
                    onClick={async () => {
                      const targetEmail = adminLoginEmail.trim();
                      if (!targetEmail) {
                        setAdminLoginInfo('');
                        setAdminLoginErr('Please enter your authorized admin email address first.');
                        return;
                      }
                      try {
                        await handleForgotPassword(targetEmail);
                        setAdminLoginErr('');
                        setAdminLoginInfo(
                          `Password reset / setup email sent to ${targetEmail}. Check your inbox and spam folder.`,
                        );
                      } catch (err) {
                        setAdminLoginErr(formatFirebaseAuthError(err));
                      }
                    }}
                    className="py-1 text-xs font-medium text-[#f3d27a] hover:underline"
                  >
                    Reset Admin Password
                  </button>
                </div>
                <div className="relative mt-1">
                  <input
                    type={showAdminPw ? 'text' : 'password'}
                    required
                    value={adminLoginPassword}
                    onChange={(e) => setAdminLoginPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-lg border border-white/15 bg-black/50 py-2.5 pl-3.5 pr-11 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAdminPw((p) => !p)}
                    aria-label={showAdminPw ? 'Hide password' : 'Show password'}
                    className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded text-[#a8a49c] hover:text-[#f3d27a]"
                  >
                    {showAdminPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              {adminLoginLockout && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    isAdminLoginLocked
                      ? 'border-red-500/40 bg-red-950/40 text-red-200'
                      : 'border-amber-500/35 bg-amber-950/30 text-amber-200'
                  }`}
                >
                  {isAdminLoginLocked
                    ? `Admin login locked after 5 wrong password attempts. Try again after 1 hour (${formatCountdown(adminLoginRemainingMs)} remaining).`
                    : `Password attempts used: ${adminLoginLockout.attempts}/5 (${adminLoginLockout.remainingAttempts} remaining before 1-hour lock).`}
                </div>
              )}

              <button
                type="submit"
                disabled={adminLoginBusy || isAdminLoginLocked}
                className="gold-cta-btn min-h-[44px] w-full rounded-xl px-5 py-3 text-sm font-semibold disabled:opacity-60"
              >
                {isAdminLoginLocked
                  ? `Locked · Try again in ${formatCountdown(adminLoginRemainingMs)}`
                  : adminLoginBusy
                    ? 'Signing In...'
                    : 'Sign In to Admin Panel'}
              </button>
            </form>

            <div className="my-4 flex items-center gap-3 text-[11px] text-[#8d8980]">
              <span className="h-px flex-1 bg-white/10" />
              <span>OR</span>
              <span className="h-px flex-1 bg-white/10" />
            </div>

            <button
              type="button"
              disabled={adminLoginBusy}
              onClick={async () => {
                setAdminLoginErr('');
                try {
                  await handleGoogleSignIn();
                } catch (err) {
                  setAdminLoginErr(formatFirebaseAuthError(err));
                }
              }}
              className="min-h-[44px] w-full rounded-xl border border-[#d4af37]/40 bg-black/40 px-5 py-2.5 text-xs font-semibold text-[#f3f1eb] hover:border-[#d4af37] hover:text-[#f3d27a]"
            >
              Sign In with Authorized Google Account
            </button>
          </div>
        ) : !isAdmin ? (
          <div className="gold-border-surface mx-auto max-w-lg rounded-2xl p-8 text-center">
            <ShieldAlert className="mx-auto h-10 w-10 text-red-400" />
            <h1 className="font-display mt-4 text-2xl font-bold text-[#f3f1eb]">
              Restricted Admin Access
            </h1>
            <p className="mt-2 text-xs text-[#a8a49c]">
              Your currently signed-in account ({user.email}) is a standard participant account and
              does not hold Super Admin privileges.
            </p>
            <button
              type="button"
              onClick={async () => {
                await handleSignOut();
                setPasscodeUnlocked(false);
              }}
              className="gold-cta-btn mt-5 inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-semibold"
            >
              <LogOut className="h-4 w-4" />
              <span>Sign Out &amp; Login with Admin Account</span>
            </button>
          </div>
        ) : !passcodeUnlocked ? (
          <div className="gold-border-surface mx-auto max-w-md rounded-2xl p-5 sm:p-8">
            <div className="flex items-center gap-3">
              <KeyRound className="h-6 w-6 shrink-0 text-[#d4af37]" />
              <div>
                <h1 className="font-display text-xl font-bold text-[#f3f1eb]">
                  {resetPasscodeMode
                    ? 'Reset Cloud Admin Passcode'
                    : passcodeStatus.configured
                      ? 'Admin Two-Factor Passcode'
                      : 'First-Run Admin Setup'}
                </h1>
                <p className="text-xs text-[#a8a49c]">
                  {resetPasscodeMode
                    ? 'Enter a new Super Admin passcode to replace your previous cloud passcode.'
                    : passcodeStatus.configured
                      ? 'Enter your Super Admin passcode to unlock administrative controls.'
                      : 'Set your initial Super Admin passcode (saved in Cloud Firestore across restarts).'}
                </p>
              </div>
            </div>

            {passcodeError && (
              <p className="mt-4 rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs text-red-200">
                {passcodeError}
              </p>
            )}

            <form onSubmit={handlePasscodeSubmit} className="mt-5 space-y-4">
              <div className="relative">
                <input
                  type={showPasscode ? 'text' : 'password'}
                  required
                  minLength={4}
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                  placeholder={
                    resetPasscodeMode
                      ? 'Enter new admin passcode (min 4 chars)'
                      : passcodeStatus.configured
                        ? 'Enter admin passcode'
                        : 'Create admin passcode (min 4 chars)'
                  }
                  className="w-full rounded-lg border border-white/15 bg-black/50 py-2.5 pl-4 pr-11 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowPasscode((p) => !p)}
                  aria-label={showPasscode ? 'Hide passcode' : 'Show passcode'}
                  className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded text-[#a8a49c] hover:text-[#f3d27a]"
                >
                  {showPasscode ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {passcodeLockout && (
                <div
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    isPasscodeLocked
                      ? 'border-red-500/40 bg-red-950/40 text-red-200'
                      : 'border-amber-500/35 bg-amber-950/30 text-amber-200'
                  }`}
                >
                  {isPasscodeLocked
                    ? `Passcode locked after 5 wrong attempts. Try again after 1 hour (${formatCountdown(passcodeRemainingMs)} remaining).`
                    : `Passcode attempts used: ${passcodeLockout.attempts}/5 (${passcodeLockout.remainingAttempts} remaining before 1-hour lock).`}
                </div>
              )}

              <button
                type="submit"
                disabled={isPasscodeLocked}
                className="gold-cta-btn min-h-[44px] w-full rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-60"
              >
                {isPasscodeLocked
                  ? `Locked · Try again in ${formatCountdown(passcodeRemainingMs)}`
                  : resetPasscodeMode
                    ? 'Reset Passcode & Unlock'
                    : passcodeStatus.configured
                      ? 'Unlock Super Admin Panel'
                      : 'Save to Cloud & Unlock'}
              </button>
              <button
                type="button"
                onClick={async () => {
                  await handleSignOut();
                  setPasscodeUnlocked(false);
                }}
                className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-white/15 px-4 py-2 text-xs font-semibold text-[#c9c5bc] hover:text-white"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Sign Out Admin</span>
              </button>
            </form>
          </div>
        ) : (
          <div className="flex flex-col gap-5 lg:flex-row lg:gap-6">
            {/* Mobile Compact Admin Module Bar */}
            <div className="space-y-3 lg:hidden">
              <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/50 px-3.5 py-2.5">
                <div className="min-w-0">
                  <p className="font-display truncate text-xs font-bold text-[#f3d27a]">
                    SUPER ADMIN PANEL
                  </p>
                  <p className="text-[11px] text-emerald-400">
                    {ADMIN_NAV.find((i) => i.id === activeModule)?.label}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await handleSignOut();
                    setPasscodeUnlocked(false);
                  }}
                  className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-lg border border-red-500/35 bg-red-950/30 px-3 py-1.5 text-xs font-medium text-red-300"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>Sign Out</span>
                </button>
              </div>

              <div className="flex gap-2 overflow-x-auto pb-1">
                {ADMIN_NAV.map((item) => {
                  const Icon = item.icon;
                  const active = activeModule === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveModule(item.id)}
                      className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium whitespace-nowrap transition-colors ${
                        active
                          ? 'border-[#d4af37]/50 bg-[#d4af37]/15 text-[#f3d27a]'
                          : 'border-white/10 bg-black/45 text-[#c9c5bc] hover:text-white'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span>{item.label}</span>
                      {item.id === 'approvals' && paidUnissuedCount > 0 && (
                        <span className="font-mono-tabular rounded bg-amber-500/25 px-1.5 py-0.5 text-[10px] font-bold text-amber-200">
                          {paidUnissuedCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Desktop Admin Sidebar */}
            <aside className="gold-border-surface hidden w-full shrink-0 rounded-2xl p-4 lg:block lg:w-64 lg:self-start">
              <div className="border-b border-white/10 pb-3">
                <p className="font-display text-sm font-bold text-[#f3d27a]">SUPER ADMIN PANEL</p>
                <p className="truncate text-xs text-[#a8a49c]">{user.email}</p>
                <p className="mt-1 text-[10px] text-emerald-400">
                  Cloud Synced · Separate from User Dashboard
                </p>
              </div>

              <nav className="mt-3 space-y-1">
                {ADMIN_NAV.map((item) => {
                  const Icon = item.icon;
                  const active = activeModule === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveModule(item.id)}
                      className={`flex min-h-[42px] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium transition-colors ${
                        active
                          ? 'border border-[#d4af37]/40 bg-[#d4af37]/15 text-[#f3d27a]'
                          : 'text-[#c9c5bc] hover:bg-white/5 hover:text-white'
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {item.id === 'approvals' && paidUnissuedCount > 0 && (
                        <span className="font-mono-tabular shrink-0 rounded bg-amber-500/25 px-1.5 py-0.5 text-[10px] font-bold text-amber-200">
                          {paidUnissuedCount}
                        </span>
                      )}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={async () => {
                    await handleSignOut();
                    setPasscodeUnlocked(false);
                  }}
                  className="mt-2 flex min-h-[42px] w-full items-center gap-2.5 rounded-xl border-t border-white/10 px-3 pt-3 pb-2 text-left text-xs font-medium text-red-300 hover:text-red-200"
                >
                  <LogOut className="h-4 w-4 shrink-0" />
                  <span>Sign Out Admin</span>
                </button>
              </nav>
            </aside>

            {/* Admin Content Viewport */}
            <div className="min-w-0 flex-1 space-y-6">
              {statusMsg && (
                <div
                  className={`rounded-xl border px-4 py-3 text-xs ${
                    statusMsg.type === 'ok'
                      ? 'border-[#d4af37]/50 bg-[#d4af37]/10 text-[#f8e59d]'
                      : 'border-red-500/40 bg-red-950/40 text-red-200'
                  }`}
                >
                  {statusMsg.text}
                </div>
              )}

              {/* A. DASHBOARD OVERVIEW */}
              {activeModule === 'overview' && (
                <section className="space-y-6">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <h1 className="font-display text-2xl font-bold text-[#f3f1eb]">
                        Platform Command Overview
                      </h1>
                      <p className="text-xs text-[#a8a49c]">
                        Live Firestore metrics across users, tickets, draws, and CMS.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={loadAdminDatasets}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-black/40 px-3.5 py-2 text-xs font-semibold text-[#f3f1eb] hover:border-[#d4af37]/60"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>Refresh</span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleSeedDatabase}
                        className="gold-cta-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
                      >
                        <Database className="h-3.5 w-3.5" />
                        <span>Initialize / Seed Firestore</span>
                      </button>
                    </div>
                  </div>

                  {unissuedPaymentCandidates.length > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/45 bg-amber-950/25 p-4">
                      <div>
                        <p className="text-xs font-bold text-amber-200">
                          {paidUnissuedCount > 0
                            ? `${paidUnissuedCount} Verified Paid Order(s) Awaiting Admin Approval (+ ${unissuedPaymentCandidates.length - paidUnissuedCount} Open UPI Order(s))`
                            : `${unissuedPaymentCandidates.length} Open / Unissued Payment Order(s) Ready to Verify with PayQ`}
                        </p>
                        <p className="mt-0.5 text-[11px] text-[#c9c5bc]">
                          {bulkRecoverProgress ||
                            (autoApproveEnabled
                              ? 'Auto-Approve is ON: verified payments automatically issue tickets.'
                              : 'Auto-Approve is OFF: tickets are generated ONLY when Admin approves orders in Ticket Approvals.')}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setActiveModule('approvals')}
                          className="rounded-xl border border-[#d4af37]/45 bg-[#d4af37]/15 px-4 py-2 text-xs font-semibold text-[#f3d27a] hover:bg-[#d4af37]/25"
                        >
                          Open Ticket Approvals ({paidUnissuedCount})
                        </button>
                        <button
                          type="button"
                          disabled={bulkRecoverBusy}
                          onClick={() => void handleAdminBulkIssueAllPaid()}
                          className="gold-cta-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${bulkRecoverBusy ? 'animate-spin' : ''}`}
                          />
                          <span>
                            {bulkRecoverBusy
                              ? 'Approving...'
                              : 'Approve & Generate All Paid'}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Real Ticket Purchases: Today vs Yesterday vs Total */}
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div className="gold-border-surface rounded-xl border-[#d4af37]/50 bg-[#d4af37]/5 p-5">
                      <p className="text-xs font-semibold text-[#e6c25a]">
                        Sold Today (Aaj Bika)
                      </p>
                      <p className="font-mono-tabular mt-1.5 text-3xl font-bold text-[#f3f1eb]">
                        {overviewStats.soldTodayCount.toLocaleString('en-IN')}
                      </p>
                      <p className="font-mono-tabular mt-1 text-xs text-emerald-300">
                        Revenue: ₹{overviewStats.soldTodayRevenue.toLocaleString('en-IN')}
                      </p>
                    </div>
                    <div className="gold-border-surface rounded-xl p-5">
                      <p className="text-xs font-semibold text-[#c9c5bc]">
                        Sold Yesterday (Kal Bika)
                      </p>
                      <p className="font-mono-tabular mt-1.5 text-3xl font-bold text-[#f3f1eb]">
                        {overviewStats.soldYesterdayCount.toLocaleString('en-IN')}
                      </p>
                      <p className="font-mono-tabular mt-1 text-xs text-[#a8a49c]">
                        Revenue: ₹{overviewStats.soldYesterdayRevenue.toLocaleString('en-IN')}
                      </p>
                    </div>
                    <div className="gold-border-surface rounded-xl p-5">
                      <p className="text-xs font-semibold text-[#c9c5bc]">
                        Total Real Tickets Sold
                      </p>
                      <p className="font-mono-tabular mt-1.5 text-3xl font-bold text-[#f3d27a]">
                        {overviewStats.totalRealTickets.toLocaleString('en-IN')}
                      </p>
                      <p className="font-mono-tabular mt-1 text-xs text-[#a8a49c]">
                        Total Revenue: ₹{overviewStats.totalRealRevenue.toLocaleString('en-IN')}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
                    <div className="gold-border-surface rounded-xl p-4 sm:p-5">
                      <p className="text-xs text-[#a8a49c]">Total Registered Users</p>
                      <p className="font-mono-tabular mt-1.5 text-2xl font-bold">
                        {overviewStats.totalUsers}
                      </p>
                    </div>
                    <div className="gold-border-surface rounded-xl p-4 sm:p-5">
                      <p className="text-xs text-[#a8a49c]">Verified Users</p>
                      <p className="font-mono-tabular mt-1.5 text-2xl font-bold text-[#f3d27a]">
                        {overviewStats.verifiedCount}
                      </p>
                    </div>
                    <div className="gold-border-surface rounded-xl p-4 sm:p-5">
                      <p className="text-xs text-[#a8a49c]">Active Accounts</p>
                      <p className="font-mono-tabular mt-1.5 text-2xl font-bold">
                        {overviewStats.activeUsersCount}
                      </p>
                    </div>
                    <div className="gold-border-surface rounded-xl p-4 sm:p-5">
                      <p className="text-xs text-[#a8a49c]">Active Draws</p>
                      <p className="font-mono-tabular mt-1.5 text-2xl font-bold text-[#f3d27a]">
                        {overviewStats.activeDraws}
                      </p>
                    </div>
                    <div className="gold-border-surface col-span-2 rounded-xl p-4 sm:col-span-1 sm:p-5">
                      <p className="text-xs text-[#a8a49c]">Completed Draws</p>
                      <p className="font-mono-tabular mt-1.5 text-2xl font-bold">
                        {overviewStats.completedDraws}
                      </p>
                    </div>
                  </div>

                  {/* Per-Draw Real Ticket Sales & Quick Booking Summary */}
                  <div className="gold-border-surface rounded-2xl p-5 sm:p-6">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="font-display text-lg font-bold text-[#f3f1eb]">
                          Real Ticket Purchases by Draw
                        </h2>
                        <p className="text-xs text-[#a8a49c]">
                          Counts only real purchased tickets recorded in Firestore.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setActiveModule('draws')}
                        className="rounded-lg border border-[#d4af37]/40 bg-[#d4af37]/10 px-3 py-1.5 text-xs font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20"
                      >
                        Manage Booking &amp; Limits →
                      </button>
                    </div>

                    <div className="mt-4 overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-white/10 text-[#a8a49c]">
                          <tr>
                            <th className="py-2.5 pr-4">Draw</th>
                            <th className="py-2.5 pr-4">Status</th>
                            <th className="py-2.5 pr-4">Sold Today</th>
                            <th className="py-2.5 pr-4">Sold Yesterday</th>
                            <th className="py-2.5 pr-4">Real Total Sold</th>
                            <th className="py-2.5">Max Limit</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/10">
                          {draws.map((d) => {
                            const ds = overviewStats.drawSalesMap[d.drawId] || {
                              total: 0,
                              today: 0,
                              yesterday: 0,
                              revenue: 0,
                            };
                            return (
                              <tr key={d.drawId}>
                                <td className="py-2.5 pr-4">
                                  <p className="font-semibold text-[#f3f1eb]">{d.name}</p>
                                  <p className="font-mono-tabular text-[11px] text-[#d4af37]">
                                    {d.drawId}
                                  </p>
                                </td>
                                <td className="py-2.5 pr-4">
                                  <span
                                    className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                                      d.status === 'ACTIVE'
                                        ? 'border border-emerald-500/40 bg-emerald-950/40 text-emerald-300'
                                        : 'border border-white/15 bg-white/5 text-[#c9c5bc]'
                                    }`}
                                  >
                                    {d.status === 'ACTIVE' ? 'OPEN' : d.status}
                                  </span>
                                </td>
                                <td className="font-mono-tabular py-2.5 pr-4 font-semibold text-emerald-300">
                                  {ds.today}
                                </td>
                                <td className="font-mono-tabular py-2.5 pr-4 text-[#f3f1eb]">
                                  {ds.yesterday}
                                </td>
                                <td className="font-mono-tabular py-2.5 pr-4 font-bold text-[#f3d27a]">
                                  {ds.total} (₹{ds.revenue.toLocaleString('en-IN')})
                                </td>
                                <td className="font-mono-tabular py-2.5 text-[#c9c5bc]">
                                  {d.maxEntries.toLocaleString('en-IN')}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </section>
              )}

              {/* A.1 TICKET APPROVALS QUEUE & AUTO-APPROVE CONTROL */}
              {activeModule === 'approvals' && (
                <section className="space-y-6">
                  <div className="gold-border-surface rounded-2xl p-5 sm:p-6 space-y-5">
                    <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                      <div>
                        <h1 className="font-display text-xl font-bold text-[#f3f1eb] sm:text-2xl">
                          Ticket Approvals &amp; Auto-Approve Control
                        </h1>
                        <p className="mt-1 text-xs text-[#a8a49c]">
                          Completed PayQ payments arrive here with full customer and payment details.
                          Tickets generate strictly after Admin approval (or automatically when Auto-Approve is ON).
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void Promise.all([refreshPlatformData(), loadAdminDatasets()])}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/15 bg-black/50 px-3.5 py-2 text-xs font-semibold text-[#f3f1eb] hover:border-[#d4af37]/60 disabled:opacity-50"
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                          <span>Refresh Queue</span>
                        </button>
                        <button
                          type="button"
                          disabled={bulkRecoverBusy || unissuedPaymentCandidates.length === 0}
                          onClick={() => void handleAdminBulkIssueAllPaid()}
                          className="gold-cta-btn inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>
                            {bulkRecoverBusy
                              ? bulkRecoverProgress || 'Approving...'
                              : `Approve & Issue All Paid (${paidUnissuedCount})`}
                          </span>
                        </button>
                      </div>
                    </div>

                    {/* Auto-Approve Mode Toggle Card */}
                    <div
                      className={`flex flex-col justify-between gap-4 rounded-2xl border p-4 sm:flex-row sm:items-center ${
                        autoApproveEnabled
                          ? 'border-emerald-500/45 bg-emerald-950/25'
                          : 'border-[#d4af37]/40 bg-[#d4af37]/10'
                      }`}
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                              autoApproveEnabled
                                ? 'border border-emerald-400/50 bg-emerald-500/20 text-emerald-200'
                                : 'border border-amber-400/50 bg-amber-500/20 text-amber-200'
                            }`}
                          >
                            {autoApproveEnabled ? 'AUTO-APPROVE ON' : 'MANUAL ADMIN APPROVAL'}
                          </span>
                          <p className="text-sm font-bold text-[#f3f1eb]">
                            {autoApproveEnabled
                              ? 'Automatic Ticket Approval Active'
                              : 'Admin Approval Required Before Ticket Creation'}
                          </p>
                        </div>
                        <p className="text-xs text-[#c9c5bc]">
                          {autoApproveEnabled
                            ? 'Every verified PayQ payment automatically approves and generates numbered tickets right away.'
                            : 'Paid orders verify at PayQ first, send all details to this Admin queue, and generate tickets only when you click Approve.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={autoApproveBusy}
                        onClick={() => void handleToggleAutoApprove()}
                        className={`inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2.5 rounded-xl border px-5 py-2.5 text-xs font-bold transition-all disabled:opacity-50 ${
                          autoApproveEnabled
                            ? 'border-emerald-400/60 bg-emerald-500 text-black hover:bg-emerald-400'
                            : 'gold-cta-btn border-[#d4af37]/60'
                        }`}
                      >
                        <span
                          className={`inline-block h-2.5 w-2.5 rounded-full ${
                            autoApproveEnabled ? 'bg-black' : 'bg-emerald-400'
                          }`}
                        />
                        <span>
                          {autoApproveBusy
                            ? 'Updating Mode...'
                            : autoApproveEnabled
                              ? 'Auto-Approve: ON (Click to Turn OFF)'
                              : 'Auto-Approve: OFF (Click to Turn ON)'}
                        </span>
                      </button>
                    </div>

                    {/* Counters & Search */}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div className="rounded-xl border border-amber-500/35 bg-amber-950/20 p-3.5">
                        <p className="text-[11px] text-amber-200">Verified Paid · Awaiting Approval</p>
                        <p className="font-mono-tabular mt-1 text-2xl font-bold text-amber-300">
                          {paidUnissuedCount}
                        </p>
                      </div>
                      <div className="rounded-xl border border-emerald-500/35 bg-emerald-950/20 p-3.5">
                        <p className="text-[11px] text-emerald-200">Tickets Generated (Approved)</p>
                        <p className="font-mono-tabular mt-1 text-2xl font-bold text-emerald-300">
                          {paymentTxs.filter((t) => isOrderTicketGenerated(t)).length}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setActiveModule('payments')}
                        className="rounded-xl border border-white/15 bg-black/45 p-3.5 text-left transition-colors hover:border-[#d4af37]/50"
                      >
                        <p className="text-[11px] text-[#a8a49c]">
                          Pending / Cancelled (Payments Tab)
                        </p>
                        <p className="font-mono-tabular mt-1 text-2xl font-bold text-[#f3f1eb]">
                          {pendingOrCancelledOrderCount}
                        </p>
                      </button>
                    </div>

                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8d8980]" />
                      <input
                        type="text"
                        value={approvalSearch}
                        onChange={(e) => setApprovalSearch(e.target.value)}
                        placeholder="Search by user name, email, mobile, Order ID, Ticket ID, UTR, or draw..."
                        className="w-full rounded-xl border border-white/15 bg-black/50 py-2.5 pl-9 pr-3 text-xs text-[#f3f1eb]"
                      />
                    </div>
                  </div>

                  {/* Verified Paid Orders Waiting Admin Approval */}
                  <div className="gold-border-surface rounded-2xl p-5 sm:p-6">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="font-display text-lg font-bold text-[#f3f1eb]">
                          1. Verified Paid Orders Awaiting Approval ({paidAwaitingApprovalTxs.length})
                        </h2>
                        <p className="mt-0.5 text-xs text-[#a8a49c]">
                          Only orders with verified payments appear here (pending &amp; cancelled orders are excluded). Approved orders automatically move into Tickets Generated below.
                        </p>
                      </div>
                    </div>

                    <div className="mt-4 space-y-3">
                      {paidAwaitingApprovalTxs.length === 0 ? (
                        <div className="rounded-xl border border-white/10 bg-black/40 p-6 text-center text-xs text-[#a8a49c]">
                          No verified paid orders are waiting for approval right now.
                        </div>
                      ) : (
                        paidAwaitingApprovalTxs.map((tx) => {
                          const userEntry = userMapByUid.get(tx.userId);
                          const photoUrl = userEntry?.pub.photoUrl;
                          const customerEmail = userEntry?.priv?.email || 'Email in private profile';
                          const customerMobile = userEntry?.priv?.mobileNumber || '—';
                          const fullName = userEntry?.priv?.fullName || tx.displayName;
                          const isBusy = txBusyId === tx.orderId;
                          return (
                            <div
                              key={tx.orderId}
                              className="rounded-xl border border-amber-500/35 bg-black/55 p-4 text-xs"
                            >
                              <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
                                <div className="flex min-w-0 items-start gap-3">
                                  <button
                                    type="button"
                                    onClick={() => openUserDetailByUid(tx.userId, fullName)}
                                    title="Click user photo for full profile & ticket breakdown"
                                    className="h-12 w-12 shrink-0 overflow-hidden rounded-full border-2 border-[#d4af37]/60 bg-[#141418] transition-transform hover:scale-105 hover:border-[#f3d27a]"
                                  >
                                    {photoUrl ? (
                                      <img
                                        src={photoUrl}
                                        alt={fullName}
                                        className="h-full w-full object-cover"
                                      />
                                    ) : (
                                      <div className="flex h-full w-full items-center justify-center text-[#f3d27a]">
                                        <UserIcon className="h-5 w-5" />
                                      </div>
                                    )}
                                  </button>

                                  <div className="min-w-0 space-y-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-mono-tabular font-bold text-[#f3d27a]">
                                        {tx.orderId}
                                      </span>
                                      <span className="rounded border border-emerald-500/45 bg-emerald-950/40 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                                        PAYMENT VERIFIED · ₹{tx.amount}
                                      </span>
                                      <span className="rounded border border-amber-500/45 bg-amber-950/40 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                                        AWAITING TICKET APPROVAL
                                      </span>
                                    </div>
                                    <p className="text-sm font-semibold text-[#f3f1eb]">
                                      {fullName}{' '}
                                      <span className="text-xs font-normal text-[#a8a49c]">
                                        ({customerEmail} · {customerMobile})
                                      </span>
                                    </p>
                                    <p className="text-[#c9c5bc]">
                                      Draw: <strong className="text-white">{tx.drawName}</strong> ({tx.drawId}) ·{' '}
                                      <strong className="text-[#f3d27a]">
                                        {tx.quantity} Ticket{tx.quantity > 1 ? 's' : ''}
                                      </strong>
                                    </p>
                                    <p className="font-mono-tabular text-[11px] text-[#a8a49c]">
                                      UTR / Gateway Ref:{' '}
                                      <span className="text-emerald-300">
                                        {tx.utrNumber || tx.gatewayPaymentId || tx.gatewayOrderId || 'PayQ Verified'}
                                      </span>{' '}
                                      · Paid At:{' '}
                                      {tx.paymentConfirmedAtIso || tx.updatedAtIso || tx.createdAtIso}
                                    </p>
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-2 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => openUserDetailByUid(tx.userId, fullName)}
                                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-[11px] font-semibold text-[#f3f1eb] hover:border-[#d4af37]/50"
                                  >
                                    <Eye className="h-3.5 w-3.5" />
                                    <span>User &amp; Tickets</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleAdminIssueVerifiedOrderTickets(tx)}
                                    className="gold-cta-btn inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-bold disabled:opacity-50"
                                  >
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    <span>
                                      {isBusy ? 'Generating...' : 'Approve & Generate Ticket'}
                                    </span>
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* Approved & Tickets Generated Section */}
                  <div className="gold-border-surface rounded-2xl p-5 sm:p-6">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="font-display text-lg font-bold text-[#f3f1eb]">
                          2. Tickets Generated ({issuedPaidTxs.length})
                        </h2>
                        <p className="mt-0.5 text-xs text-[#a8a49c]">
                          Orders approved and issued move here automatically with their generated Ticket IDs.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setActiveModule('tickets')}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/30 px-3 py-1.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-950/50"
                      >
                        <Ticket className="h-3.5 w-3.5" />
                        <span>Open Full Ticket Ledger</span>
                      </button>
                    </div>
                    <div className="mt-4 space-y-3">
                      {issuedPaidTxs.length === 0 ? (
                        <div className="rounded-xl border border-white/10 bg-black/40 p-5 text-center text-xs text-[#8d8980]">
                          No generated tickets recorded yet.
                        </div>
                      ) : (
                        issuedPaidTxs.slice(0, 40).map((tx) => {
                          const userEntry = userMapByUid.get(tx.userId);
                          const photoUrl = userEntry?.pub.photoUrl;
                          const fullName = userEntry?.priv?.fullName || tx.displayName;
                          const linkedTickets = ticketsByOrderId.get(tx.orderId) || [];
                          const ticketIdsDisplay =
                            tx.issuedTicketIds && tx.issuedTicketIds.length > 0
                              ? tx.issuedTicketIds
                              : linkedTickets.map((t) => t.ticketNumber || t.ticketId);
                          return (
                            <div
                              key={tx.orderId}
                              className="flex flex-col justify-between gap-3 rounded-xl border border-emerald-500/30 bg-black/45 p-4 text-xs sm:flex-row sm:items-center"
                            >
                              <div className="flex min-w-0 items-center gap-3">
                                <button
                                  type="button"
                                  onClick={() => openUserDetailByUid(tx.userId, fullName)}
                                  title="Click user photo for full profile & ticket breakdown"
                                  className="h-10 w-10 shrink-0 overflow-hidden rounded-full border border-emerald-400/50 bg-[#141418] hover:ring-2 hover:ring-[#d4af37]"
                                >
                                  {photoUrl ? (
                                    <img
                                      src={photoUrl}
                                      alt={fullName}
                                      className="h-full w-full object-cover"
                                    />
                                  ) : (
                                    <div className="flex h-full w-full items-center justify-center text-emerald-300">
                                      <UserIcon className="h-4 w-4" />
                                    </div>
                                  )}
                                </button>
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono-tabular font-bold text-[#f3d27a]">
                                      {tx.orderId}
                                    </span>
                                    <span className="inline-flex items-center gap-1 rounded border border-emerald-500/45 bg-emerald-950/40 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                                      <CheckCircle2 className="h-3 w-3" />
                                      TICKETS GENERATED
                                    </span>
                                  </div>
                                  <p className="mt-0.5 truncate text-[#f3f1eb]">
                                    {fullName} · {tx.drawName} · {tx.quantity} Ticket
                                    {tx.quantity > 1 ? 's' : ''} · ₹{tx.amount}
                                  </p>
                                  <p className="font-mono-tabular text-[11px] text-emerald-300">
                                    Tickets:{' '}
                                    {ticketIdsDisplay.length > 0
                                      ? ticketIdsDisplay.join(', ')
                                      : 'Issued'}
                                  </p>
                                  <p className="font-mono-tabular text-[11px] text-[#8d8980]">
                                    UTR / Ref: {tx.utrNumber || tx.gatewayPaymentId || tx.gatewayOrderId || 'Verified'}
                                  </p>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => openUserDetailByUid(tx.userId, fullName)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-[11px] font-semibold text-[#f3f1eb] hover:border-[#d4af37]/50"
                                >
                                  <Eye className="h-3.5 w-3.5" />
                                  <span>User &amp; Tickets</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setTicketSearch(tx.orderId);
                                    setActiveModule('tickets');
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/45 bg-emerald-950/35 px-3 py-1.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-950/55"
                                >
                                  <Ticket className="h-3.5 w-3.5" />
                                  <span>View Ticket</span>
                                </button>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                </section>
              )}

              {/* B. USER MANAGEMENT + FULL USER DETAILS (IP, BANK, PERSONAL) */}
              {activeModule === 'users' && (
                <section className="gold-border-surface rounded-2xl p-4 sm:p-6">
                  <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                    <div>
                      <h2 className="font-display text-xl font-bold">
                        User Management · IP &amp; Bank Registry
                      </h2>
                      <p className="mt-0.5 text-xs text-[#a8a49c]">
                        Inspect complete user profiles, captured IP addresses, and added bank
                        details.
                      </p>
                    </div>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                      <select
                        value={userBankFilter}
                        onChange={(e) =>
                          setUserBankFilter(
                            e.target.value as 'ALL' | 'BANK_ADDED' | 'BANK_PENDING',
                          )
                        }
                        className="rounded-lg border border-white/15 bg-black/60 px-3 py-2 text-base text-[#f3f1eb] sm:text-xs"
                      >
                        <option value="ALL">All Users ({usersList.length})</option>
                        <option value="BANK_ADDED">
                          Bank Added (
                          {usersList.filter((u) => Boolean(u.priv?.bankAccountNumber)).length})
                        </option>
                        <option value="BANK_PENDING">
                          Bank Pending (
                          {usersList.filter((u) => !u.priv?.bankAccountNumber).length})
                        </option>
                      </select>
                      <div className="relative w-full sm:w-72">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#a8a49c]" />
                        <input
                          type="text"
                          value={userSearch}
                          onChange={(e) => setUserSearch(e.target.value)}
                          placeholder="Search name, email, IP, or bank A/C..."
                          className="w-full rounded-lg border border-white/15 bg-black/50 py-2 pl-8 pr-3 text-base text-[#f3f1eb] sm:text-xs"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Mobile User Cards */}
                  <div className="mt-5 space-y-3 md:hidden">
                    {filteredUsers.map(({ pub, priv }) => {
                      const activeIp = priv?.lastLoginIp || priv?.signupIp || priv?.bankUpdatedIp;
                      return (
                        <div
                          key={pub.uid}
                          className="rounded-xl border border-white/10 bg-black/45 p-4 text-xs"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex min-w-0 items-center gap-2.5">
                              <button
                                type="button"
                                onClick={() => setSelectedUserDetail({ pub, priv })}
                                title="Click user photo for full details & tickets"
                                className="h-10 w-10 shrink-0 overflow-hidden rounded-full border border-[#d4af37]/60 bg-[#141418] transition-all hover:scale-105 hover:ring-2 hover:ring-[#d4af37]"
                              >
                                {pub.photoUrl ? (
                                  <img
                                    src={pub.photoUrl}
                                    alt={pub.displayName}
                                    className="h-full w-full object-cover"
                                  />
                                ) : (
                                  <div className="flex h-full w-full items-center justify-center text-[#a8a49c]">
                                    <UserIcon className="h-4 w-4" />
                                  </div>
                                )}
                              </button>
                              <div className="min-w-0">
                                <p className="truncate font-semibold text-[#f3f1eb]">
                                  {priv?.fullName || pub.displayName}
                                </p>
                                <p className="truncate text-[11px] text-[#a8a49c]">
                                  {priv?.email || 'Private'}
                                </p>
                              </div>
                            </div>
                            <span className="shrink-0 rounded border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] font-semibold text-[#f3d27a]">
                              {pub.accountStatus}
                            </span>
                          </div>

                          <div className="mt-3 grid grid-cols-2 gap-2 rounded-lg border border-white/10 bg-black/50 p-2.5 text-[11px]">
                            <div>
                              <span className="text-[#8d8980]">IP Address</span>
                              <p className="font-mono-tabular mt-0.5 truncate text-[#f3f1eb]">
                                {activeIp || 'Not recorded'}
                              </p>
                            </div>
                            <div>
                              <span className="text-[#8d8980]">Bank Details</span>
                              <p className="mt-0.5 truncate text-[#f3d27a]">
                                {priv?.bankAccountNumber
                                  ? `${priv.bankName || 'Added'} · ${priv.bankAccountNumber}`
                                  : 'Not added'}
                              </p>
                            </div>
                          </div>

                          <div className="mt-3 flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => openGiftTicketModal(pub.uid)}
                              className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/35 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-950/55"
                            >
                              <Gift className="h-3.5 w-3.5" />
                              <span>Gift Ticket</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setSelectedUserDetail({ pub, priv })}
                              className="min-h-[38px] flex-1 rounded-lg border border-[#d4af37]/40 bg-[#d4af37]/10 px-3 py-1.5 text-xs font-semibold text-[#f3d27a]"
                            >
                              View Full Details
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const nextStatus =
                                  pub.accountStatus === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
                                setStatusMsg(null);
                                try {
                                  await adminUpdateUserStatus(
                                    pub.uid,
                                    nextStatus,
                                    pub.verifiedStatus,
                                    user.uid,
                                    user.email || '',
                                  );
                                  await loadAdminDatasets();
                                  setStatusMsg({
                                    type: 'ok',
                                    text: `Updated account status for ${pub.displayName} to ${nextStatus}.`,
                                  });
                                } catch (err) {
                                  setStatusMsg({
                                    type: 'err',
                                    text:
                                      err instanceof Error
                                        ? err.message
                                        : 'Failed to update user status.',
                                  });
                                }
                              }}
                              className="min-h-[38px] rounded-lg border border-white/15 px-3 py-1.5 text-xs text-[#d4d0c8]"
                            >
                              {pub.accountStatus === 'ACTIVE' ? 'Suspend' : 'Restore'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Desktop Users Table */}
                  <div className="mt-5 hidden overflow-x-auto md:block">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-white/10 text-[#a8a49c]">
                        <tr>
                          <th className="py-3 pr-4">Participant</th>
                          <th className="py-3 pr-4">Email / Mobile</th>
                          <th className="py-3 pr-4">User IP</th>
                          <th className="py-3 pr-4">Bank Account</th>
                          <th className="py-3 pr-4">Verification</th>
                          <th className="py-3 pr-4">Status</th>
                          <th className="py-3 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/10">
                        {filteredUsers.map(({ pub, priv }) => {
                          const activeIp =
                            priv?.lastLoginIp || priv?.signupIp || priv?.bankUpdatedIp;
                          return (
                            <tr key={pub.uid}>
                              <td className="py-3 pr-4">
                                <div className="flex items-center gap-2.5">
                                  <button
                                    type="button"
                                    onClick={() => setSelectedUserDetail({ pub, priv })}
                                    title="Click user photo for full details & tickets"
                                    className="h-9 w-9 shrink-0 overflow-hidden rounded-full border border-[#d4af37]/60 bg-[#141418] transition-all hover:scale-105 hover:ring-2 hover:ring-[#d4af37]"
                                  >
                                    {pub.photoUrl ? (
                                      <img
                                        src={pub.photoUrl}
                                        alt={pub.displayName}
                                        className="h-full w-full object-cover"
                                      />
                                    ) : (
                                      <div className="flex h-full w-full items-center justify-center text-[#a8a49c]">
                                        <UserIcon className="h-4 w-4" />
                                      </div>
                                    )}
                                  </button>
                                  <div>
                                    <p className="font-medium text-[#f3f1eb]">
                                      {priv?.fullName || pub.displayName}
                                    </p>
                                    <p className="font-mono-tabular text-[10px] text-[#8d8980]">
                                      {pub.uid.slice(0, 12)}...
                                    </p>
                                  </div>
                                </div>
                              </td>
                              <td className="py-3 pr-4 text-[#a8a49c]">
                                <p>{priv?.email || 'Private'}</p>
                                {priv?.mobileNumber && (
                                  <p className="text-[11px] text-[#8d8980]">{priv.mobileNumber}</p>
                                )}
                              </td>
                              <td className="py-3 pr-4">
                                <p className="font-mono-tabular text-[11px] text-[#f3f1eb]">
                                  {activeIp || 'Not recorded'}
                                </p>
                                {priv?.signupIp && priv.signupIp !== activeIp && (
                                  <p className="font-mono-tabular text-[10px] text-[#8d8980]">
                                    Signup: {priv.signupIp}
                                  </p>
                                )}
                              </td>
                              <td className="py-3 pr-4">
                                {priv?.bankAccountNumber ? (
                                  <div>
                                    <p className="font-medium text-[#f3d27a]">
                                      {priv.bankName || 'Bank Added'}
                                    </p>
                                    <p className="font-mono-tabular text-[11px] text-[#c9c5bc]">
                                      {priv.bankAccountNumber} · {priv.bankIfscCode}
                                    </p>
                                  </div>
                                ) : (
                                  <span className="text-[11px] text-[#8d8980]">Not Added</span>
                                )}
                              </td>
                              <td className="py-3 pr-4 text-[#f3d27a]">
                                {pub.verifiedStatus} · {pub.isAdultConfirmed ? '18+' : 'Age Pending'}
                              </td>
                              <td className="py-3 pr-4">{pub.accountStatus}</td>
                              <td className="py-3 text-right space-x-2 whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => openGiftTicketModal(pub.uid)}
                                  className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-950/35 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-950/55"
                                >
                                  <Gift className="h-3 w-3" />
                                  <span>Gift Ticket</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setSelectedUserDetail({ pub, priv })}
                                  className="rounded border border-[#d4af37]/40 bg-[#d4af37]/10 px-2.5 py-1 text-[11px] font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20"
                                >
                                  View Full Details
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const nextStatus =
                                      pub.accountStatus === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
                                    setStatusMsg(null);
                                    try {
                                      await adminUpdateUserStatus(
                                        pub.uid,
                                        nextStatus,
                                        pub.verifiedStatus,
                                        user.uid,
                                        user.email || '',
                                      );
                                      await loadAdminDatasets();
                                      setStatusMsg({
                                        type: 'ok',
                                        text: `Updated account status for ${pub.displayName} to ${nextStatus}.`,
                                      });
                                    } catch (err) {
                                      setStatusMsg({
                                        type: 'err',
                                        text:
                                          err instanceof Error
                                            ? err.message
                                            : 'Failed to update user status.',
                                      });
                                    }
                                  }}
                                  className="rounded border border-white/15 px-2.5 py-1 text-[11px] hover:border-[#d4af37]"
                                >
                                  {pub.accountStatus === 'ACTIVE' ? 'Suspend' : 'Restore'}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {/* C. FIREBASE EMAIL VERIFICATION */}
              {activeModule === 'verification' && (
                <section className="space-y-6">
                  <div className="gold-border-surface rounded-2xl p-6">
                    <h2 className="font-display text-xl font-bold">
                      Firebase Authentication Email Verification
                    </h2>
                    <p className="mt-2 text-xs leading-relaxed text-[#c9c5bc]">
                      Account verification and password recovery links are managed natively through
                      Firebase Authentication. Unverified Email/Password accounts are blocked by
                      Firestore rules (<code className="text-[#f3d27a]">email_verified == true</code>
                      ) from entering draws, generating tickets, or opening support requests.
                    </p>
                    <p className="mt-2 text-xs text-[#a8a49c]">
                      Official Support &amp; Firebase Project Sender Email:{' '}
                      <span className="font-semibold text-[#f3d27a]">{settings.contactEmail}</span>
                    </p>
                  </div>

                  <div className="gold-border-surface rounded-2xl p-6">
                    <h3 className="text-sm font-semibold">Participant Verification Registry</h3>
                    <div className="mt-4 overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-white/10 text-[#a8a49c]">
                          <tr>
                            <th className="py-2.5 pr-4">Participant</th>
                            <th className="py-2.5 pr-4">Email</th>
                            <th className="py-2.5 pr-4">Email Status</th>
                            <th className="py-2.5">18+ Confirmed</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/10">
                          {usersList.map(({ pub, priv }) => (
                            <tr key={pub.uid}>
                              <td className="py-2.5 pr-4 font-medium text-[#f3f1eb]">
                                {pub.displayName}
                              </td>
                              <td className="py-2.5 pr-4 text-[#a8a49c]">
                                {priv?.email || 'Private'}
                              </td>
                              <td className="py-2.5 pr-4">
                                <span
                                  className={
                                    pub.verifiedStatus === 'VERIFIED'
                                      ? 'text-emerald-400'
                                      : 'text-amber-400'
                                  }
                                >
                                  {pub.verifiedStatus}
                                </span>
                              </td>
                              <td className="py-2.5 text-[#c9c5bc]">
                                {pub.isAdultConfirmed ? 'Yes (18+)' : 'Pending'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </section>
              )}

              {/* D. DRAW MANAGEMENT (NAME, PRICE, TIMINGS, PRIZE REWARD, IMAGE UPLOAD) */}
              {activeModule === 'draws' && (
                <section className="space-y-6">
                  <div className="gold-border-surface rounded-2xl p-6">
                    <h2 className="font-display text-xl font-bold">
                      {editingExistingDraw
                        ? `Edit Draw: ${drawForm.drawId}`
                        : 'Announce / Create New Draw'}
                    </h2>
                    <form onSubmit={handleSaveDraw} className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <label className="block text-xs text-[#a8a49c]">Draw ID</label>
                        <input
                          type="text"
                          required
                          readOnly={editingExistingDraw}
                          value={drawForm.drawId}
                          onChange={(e) => setDrawForm({ ...drawForm, drawId: e.target.value })}
                          placeholder="BG-DRAW-2026-04"
                          className="font-mono-tabular mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[#a8a49c]">Draw Name</label>
                        <input
                          type="text"
                          required
                          value={drawForm.name}
                          onChange={(e) => setDrawForm({ ...drawForm, name: e.target.value })}
                          placeholder="e.g., Royal Gold Mega Draw"
                          className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                        />
                      </div>

                      <div>
                        <label className="block text-xs text-[#a8a49c]">
                          Ticket Price &amp; Currency
                        </label>
                        <div className="mt-1 flex gap-2">
                          <select
                            value={drawForm.currency || 'INR'}
                            onChange={(e) =>
                              setDrawForm({ ...drawForm, currency: e.target.value })
                            }
                            className="rounded-lg border border-white/15 bg-black/50 px-2.5 py-2 text-sm"
                          >
                            <option value="INR">INR (₹)</option>
                            <option value="USD">USD ($)</option>
                            <option value="EUR">EUR (€)</option>
                          </select>
                          <input
                            type="number"
                            min={0}
                            required
                            value={drawForm.ticketPrice ?? 199}
                            onChange={(e) =>
                              setDrawForm({ ...drawForm, ticketPrice: Number(e.target.value) })
                            }
                            className="font-mono-tabular w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs text-[#a8a49c]">Max Ticket Capacity</label>
                        <input
                          type="number"
                          min={3}
                          required
                          value={drawForm.maxEntries}
                          onChange={(e) =>
                            setDrawForm({ ...drawForm, maxEntries: Number(e.target.value) })
                          }
                          className="font-mono-tabular mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                        />
                      </div>

                      <div>
                        <label className="block text-xs text-[#a8a49c]">Closing Timing</label>
                        <input
                          type="datetime-local"
                          value={drawForm.closingTime || ''}
                          onChange={(e) =>
                            setDrawForm({ ...drawForm, closingTime: e.target.value })
                          }
                          className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[#a8a49c]">Final Result Timing</label>
                        <input
                          type="datetime-local"
                          value={drawForm.finalResultTime || ''}
                          onChange={(e) =>
                            setDrawForm({ ...drawForm, finalResultTime: e.target.value })
                          }
                          className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                        />
                      </div>

                      <div>
                        <label className="block text-xs text-[#a8a49c]">Start Date</label>
                        <input
                          type="date"
                          required
                          value={drawForm.startDate}
                          onChange={(e) => setDrawForm({ ...drawForm, startDate: e.target.value })}
                          className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[#a8a49c]">Draw Status</label>
                        <select
                          value={drawForm.status}
                          onChange={(e) =>
                            setDrawForm({
                              ...drawForm,
                              status: e.target.value as DemonstrationDraw['status'],
                            })
                          }
                          className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                        >
                          <option value="DRAFT">DRAFT</option>
                          <option value="UPCOMING">UPCOMING</option>
                          <option value="ACTIVE">ACTIVE</option>
                          <option value="FULL">FULL</option>
                          <option value="LOCKED">LOCKED</option>
                          <option value="RESULT_PENDING">RESULT_PENDING</option>
                          <option value="COMPLETED">COMPLETED</option>
                        </select>
                      </div>

                      <div className="sm:col-span-2">
                        <label className="block text-xs text-[#a8a49c]">
                          Winner Prize Title (What the Winner Receives)
                        </label>
                        <input
                          type="text"
                          required
                          value={drawForm.prizeTitle}
                          onChange={(e) => setDrawForm({ ...drawForm, prizeTitle: e.target.value })}
                          placeholder="e.g., 24K Gold Bullion Bar + ₹1,00,000 Cash Reward"
                          className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs text-[#a8a49c]">
                          Full Prize Breakdown &amp; Reward Details
                        </label>
                        <textarea
                          rows={2}
                          required
                          value={drawForm.prizeDescription}
                          onChange={(e) =>
                            setDrawForm({ ...drawForm, prizeDescription: e.target.value })
                          }
                          placeholder="Describe 1st, 2nd, and 3rd prize rewards clearly..."
                          className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                        />
                      </div>

                      <div className="sm:col-span-2 rounded-xl border border-[#d4af37]/30 bg-[#d4af37]/5 px-4 py-3 text-xs text-[#c9c5bc]">
                        Paid draws automatically route through the PayQ UPI API checkout (1–10 tickets per order, instant PayQ payment page, live status check &amp; HMAC webhook confirmation). Configure support &amp; payment metadata inside <strong>K. Site Settings</strong>.
                      </div>

                      {/* Draw Prize Image Upload or URL (16:9 Ratio) */}
                      <div className="sm:col-span-2 rounded-xl border border-white/10 bg-black/40 p-4">
                        <label className="block text-xs font-medium text-[#d4d0c8]">
                          Draw Prize Image (16:9 Aspect Ratio · Upload File or Paste URL)
                        </label>
                        <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-center">
                          <div className="aspect-video w-full shrink-0 overflow-hidden rounded-lg border border-[#d4af37]/40 bg-[#121216] sm:w-44">
                            <img
                              src={drawForm.prizeImageUrl || '/images/prizes/chronometer.jpg'}
                              alt="Prize preview"
                              className="h-full w-full object-cover"
                            />
                          </div>
                          <div className="flex-1 space-y-2">
                            <input
                              type="text"
                              value={drawForm.prizeImageUrl}
                              onChange={(e) =>
                                setDrawForm({ ...drawForm, prizeImageUrl: e.target.value })
                              }
                              placeholder="/images/prizes/chronometer.jpg or https://..."
                              className="w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs text-[#f3f1eb]"
                            />
                            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#d4af37]/45 bg-[#d4af37]/10 px-3 py-1.5 text-xs font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20">
                              <Camera className="h-3.5 w-3.5" />
                              <span>Upload 16:9 Prize Image from Device</span>
                              <input
                                type="file"
                                accept="image/*"
                                onChange={handleDrawImageUpload}
                                className="sr-only"
                              />
                            </label>
                          </div>
                        </div>
                      </div>

                      <div className="sm:col-span-2 flex items-center gap-3">
                        <button
                          type="submit"
                          disabled={busy}
                          className="gold-cta-btn inline-flex items-center gap-1.5 rounded-xl px-5 py-2.5 text-xs font-semibold"
                        >
                          <Plus className="h-4 w-4" />
                          <span>{editingExistingDraw ? 'Update Draw' : 'Create & Announce Draw'}</span>
                        </button>
                        {editingExistingDraw && (
                          <button
                            type="button"
                            onClick={() => setEditingExistingDraw(false)}
                            className="rounded-xl border border-white/15 px-4 py-2.5 text-xs"
                          >
                            Cancel Edit
                          </button>
                        )}
                      </div>
                    </form>
                  </div>

                  <div className="gold-border-surface rounded-2xl p-6">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold">
                          Existing Draws · Booking &amp; Ticket Limit Controls
                        </h3>
                        <p className="mt-0.5 text-xs text-[#a8a49c]">
                          Stop or open booking anytime, view real sold tickets, and increase ticket
                          limits directly from each draw card.
                        </p>
                      </div>
                    </div>

                    <div className="mt-4 space-y-4">
                      {draws.map((d) => {
                        const ds = overviewStats.drawSalesMap[d.drawId] || {
                          total: 0,
                          today: 0,
                          yesterday: 0,
                          revenue: 0,
                        };
                        const draftLimit = limitEdits[d.drawId] ?? String(d.maxEntries);

                        return (
                          <div
                            key={d.drawId}
                            className="rounded-xl border border-white/10 bg-black/45 p-4 space-y-3"
                          >
                            <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
                              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                                <div className="aspect-video w-full shrink-0 overflow-hidden rounded-lg border border-[#d4af37]/30 bg-[#121216] sm:w-36">
                                  <img
                                    src={d.prizeImageUrl}
                                    alt={d.prizeTitle}
                                    referrerPolicy="no-referrer"
                                    className="h-full w-full object-cover"
                                  />
                                </div>
                                <div>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono-tabular text-xs text-[#f3d27a]">
                                      {d.drawId}
                                    </span>
                                    <span className="font-mono-tabular rounded border border-[#d4af37]/40 bg-[#d4af37]/10 px-2 py-0.5 text-[11px] font-bold text-[#f3d27a]">
                                      {formatTicketPrice(d.ticketPrice, d.currency)}
                                    </span>
                                    <span
                                      className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                                        d.status === 'ACTIVE'
                                          ? 'border border-emerald-500/40 bg-emerald-950/40 text-emerald-300'
                                          : 'border border-amber-500/40 bg-amber-950/40 text-amber-200'
                                      }`}
                                    >
                                      {d.status === 'ACTIVE' ? 'BOOKING OPEN' : d.status}
                                    </span>
                                  </div>
                                  <p className="mt-1 font-semibold text-[#f3f1eb]">{d.name}</p>
                                  <p className="text-xs text-[#e6c25a]">{d.prizeTitle}</p>
                                  <p className="font-mono-tabular mt-1 text-xs text-[#c9c5bc]">
                                    Real Sold:{' '}
                                    <strong className="text-emerald-300">{ds.total}</strong> (Today:{' '}
                                    {ds.today} · Yesterday: {ds.yesterday}) · Max Limit:{' '}
                                    <strong className="text-[#f3d27a]">
                                      {d.maxEntries.toLocaleString('en-IN')}
                                    </strong>
                                  </p>
                                  <p className="mt-0.5 text-[11px] text-[#8d8980]">
                                    Closing: {formatDrawTiming(d.closingTime)} · Result:{' '}
                                    {formatDrawTiming(d.finalResultTime)}
                                  </p>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleQuickToggleBooking(d)}
                                  className={`min-h-[38px] rounded-lg border px-3.5 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                                    d.status === 'ACTIVE'
                                      ? 'border-red-500/45 bg-red-950/40 text-red-200 hover:bg-red-950/60'
                                      : 'border-emerald-500/45 bg-emerald-950/40 text-emerald-200 hover:bg-emerald-950/60'
                                  }`}
                                >
                                  {d.status === 'ACTIVE' ? 'Stop Booking' : 'Open Booking'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDrawForm({ ...d });
                                    setEditingExistingDraw(true);
                                  }}
                                  className="min-h-[38px] rounded-lg border border-white/15 px-3 py-1.5 text-xs hover:border-[#d4af37]"
                                >
                                  Edit Full
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    setStatusMsg(null);
                                    try {
                                      await deleteDemonstrationDraw(
                                        d.drawId,
                                        user.uid,
                                        user.email || '',
                                      );
                                      await refreshPlatformData();
                                      setStatusMsg({
                                        type: 'ok',
                                        text: `Deleted draw ${d.drawId}.`,
                                      });
                                    } catch (err) {
                                      setStatusMsg({
                                        type: 'err',
                                        text:
                                          err instanceof Error
                                            ? err.message
                                            : 'Failed to delete draw.',
                                      });
                                    }
                                  }}
                                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-red-500/40 text-red-300 hover:bg-red-950/40"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>

                            {/* Inline Ticket Limit Increase & Custom Limit Bar */}
                            <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-white/10 pt-3">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="mr-1 text-[11px] font-medium text-[#a8a49c]">
                                  Quick Increase Limit:
                                </span>
                                {[50, 100, 500, 1000].map((inc) => (
                                  <button
                                    key={inc}
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      handleQuickUpdateDrawLimit(d, d.maxEntries + inc)
                                    }
                                    className="font-mono-tabular rounded-md border border-[#d4af37]/35 bg-[#d4af37]/10 px-2.5 py-1 text-[11px] font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20 disabled:opacity-50"
                                  >
                                    +{inc}
                                  </button>
                                ))}
                              </div>

                              <div className="flex items-center gap-2">
                                <input
                                  type="number"
                                  min={Math.max(3, d.currentEntries)}
                                  value={draftLimit}
                                  onChange={(e) =>
                                    setLimitEdits((prev) => ({
                                      ...prev,
                                      [d.drawId]: e.target.value,
                                    }))
                                  }
                                  aria-label={`Set ticket limit for ${d.name}`}
                                  className="font-mono-tabular w-28 rounded-lg border border-white/15 bg-black/60 px-2.5 py-1.5 text-xs text-[#f3f1eb]"
                                />
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    handleQuickUpdateDrawLimit(d, Number(draftLimit))
                                  }
                                  className="rounded-lg border border-[#d4af37]/50 bg-[#d4af37]/15 px-3 py-1.5 text-xs font-semibold text-[#f3d27a] hover:bg-[#d4af37]/25 disabled:opacity-50"
                                >
                                  Set Limit
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </section>
              )}

              {/* E. TICKET MANAGEMENT */}
              {activeModule === 'tickets' && (
                <section className="gold-border-surface rounded-2xl p-6">
                  <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                    <div>
                      <h2 className="font-display text-xl font-bold">
                        Ticket Ledger &amp; Authenticity Verification
                      </h2>
                      <p className="mt-0.5 text-xs text-[#a8a49c]">
                        Search by Ticket ID/Number, User ID/Email, or Payment/Order ID, inspect full
                        transaction links, and verify cryptographic signatures.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => openGiftTicketModal()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-950/40 px-3.5 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-950/60"
                      >
                        <Gift className="h-3.5 w-3.5" />
                        <span>Gift Free Ticket to User</span>
                      </button>
                      <input
                        type="text"
                        value={ticketSearch}
                        onChange={(e) => setTicketSearch(e.target.value)}
                        placeholder="Ticket No/ID, User ID/Email, Payment/Order ID..."
                        className="min-w-[240px] rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs"
                      />
                      <select
                        value={ticketDrawFilter}
                        onChange={(e) => setTicketDrawFilter(e.target.value)}
                        className="rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs"
                      >
                        <option value="ALL">All Draws</option>
                        {draws.map((d) => (
                          <option key={d.drawId} value={d.drawId}>
                            {d.drawId}
                          </option>
                        ))}
                      </select>
                      <select
                        value={ticketPaymentFilter}
                        onChange={(e) =>
                          setTicketPaymentFilter(
                            e.target.value as 'ALL' | 'PAID' | 'FREE' | 'ADMIN_GIFT',
                          )
                        }
                        className="rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs"
                      >
                        <option value="ALL">All Payment Types</option>
                        <option value="PAID">Paid (Gateway Verified)</option>
                        <option value="FREE">Free Draw Entry</option>
                        <option value="ADMIN_GIFT">Admin Gift</option>
                      </select>
                    </div>
                  </div>

                  <div className="mt-5 overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-white/10 text-[#a8a49c]">
                        <tr>
                          <th className="py-2.5 pr-4">Ticket Number / ID</th>
                          <th className="py-2.5 pr-4">Participant</th>
                          <th className="py-2.5 pr-4">Draw &amp; Order / Payment</th>
                          <th className="py-2.5 pr-4">Type</th>
                          <th className="py-2.5 pr-4">Status / Result</th>
                          <th className="py-2.5 text-right">Authenticity</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/10">
                        {filteredTickets.map((t) => {
                          const isGift = t.paymentMethod === 'ADMIN_GIFT';
                          const verifyState = ticketVerificationMap[t.ticketId];
                          return (
                            <tr key={t.ticketId}>
                              <td className="font-mono-tabular py-2.5 pr-4">
                                <p className="font-bold text-[#f3d27a]">
                                  {t.ticketNumber || t.ticketId}
                                </p>
                                {t.ticketNumber && t.ticketNumber !== t.ticketId && (
                                  <p className="text-[10px] text-[#8d8980]">{t.ticketId}</p>
                                )}
                              </td>
                              <td className="py-2.5 pr-4">
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => openUserDetailByUid(t.userId, t.displayName)}
                                    title="Click user photo for full profile & tickets"
                                    className="h-7 w-7 shrink-0 overflow-hidden rounded-full border border-[#d4af37]/50 bg-[#141418] hover:ring-2 hover:ring-[#d4af37]"
                                  >
                                    {userMapByUid.get(t.userId)?.pub.photoUrl ? (
                                      <img
                                        src={userMapByUid.get(t.userId)!.pub.photoUrl}
                                        alt={t.displayName}
                                        className="h-full w-full object-cover"
                                      />
                                    ) : (
                                      <div className="flex h-full w-full items-center justify-center text-[#a8a49c]">
                                        <UserIcon className="h-3.5 w-3.5" />
                                      </div>
                                    )}
                                  </button>
                                  <div className="min-w-0">
                                    <p className="font-medium text-[#f3f1eb]">{t.displayName}</p>
                                    <p className="font-mono-tabular text-[10px] text-[#8d8980]">
                                      {t.userEmail || t.userId}
                                    </p>
                                  </div>
                                </div>
                              </td>
                              <td className="py-2.5 pr-4">
                                <p className="font-mono-tabular text-[#c9c5bc]">{t.drawId}</p>
                                {(t.orderId || t.paymentOrderId || t.paymentId || t.utrNumber) && (
                                  <p className="font-mono-tabular text-[10px] text-emerald-300/80">
                                    {t.orderId || t.paymentOrderId || ''}
                                    {t.utrNumber || t.paymentId
                                      ? ` · ${t.utrNumber || t.paymentId}`
                                      : ''}
                                  </p>
                                )}
                              </td>
                              <td className="py-2.5 pr-4">
                                {isGift ? (
                                  <span className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-950/40 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">
                                    <Gift className="h-3 w-3" />
                                    ADMIN GIFT
                                  </span>
                                ) : (
                                  <span className="rounded border border-white/15 bg-black/45 px-2 py-0.5 text-[10px] text-[#c9c5bc]">
                                    {t.paymentStatus === 'FREE' ? 'FREE' : 'PAID'}
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 pr-4">
                                <span className="text-[#c9c5bc]">{t.ticketStatus}</span> ·{' '}
                                <span className="text-[#e6c25a]">{t.resultStatus}</span>
                              </td>
                              <td className="py-2.5 text-right whitespace-nowrap">
                                <div className="inline-flex flex-col items-end gap-1">
                                  <button
                                    type="button"
                                    disabled={verifyState?.checking}
                                    onClick={() => void handleAdminVerifyTicket(t)}
                                    className="rounded-lg border border-[#d4af37]/40 bg-[#d4af37]/10 px-2.5 py-1 text-[11px] font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20 disabled:opacity-50"
                                  >
                                    {verifyState?.checking ? 'Verifying...' : 'Verify'}
                                  </button>
                                  {verifyState?.summary && (
                                    <span
                                      className={`text-[10px] font-semibold ${
                                        verifyState.authentic
                                          ? 'text-emerald-300'
                                          : 'text-red-300'
                                      }`}
                                    >
                                      {verifyState.summary}
                                    </span>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {/* F. WINNER MANAGEMENT & HOMEPAGE SHOWCASE */}
              {activeModule === 'winners' && (
                <section className="space-y-6">
                  {/* Option 1: CSPRNG Auto-Publish 3 Winners */}
                  <div className="gold-border-surface rounded-2xl p-6">
                    <h2 className="font-display text-xl font-bold">
                      Automated Server-Side Winner Selection
                    </h2>
                    <p className="mt-1 text-xs text-[#a8a49c]">
                      Selects 1st, 2nd &amp; 3rd winners via Node CSPRNG and records SHA-256 audit
                      hashes.
                    </p>
                    <div className="mt-4 space-y-3">
                      {draws.map((d) => (
                        <div
                          key={d.drawId}
                          className="flex flex-col justify-between gap-3 rounded-xl border border-white/10 bg-black/45 p-4 sm:flex-row sm:items-center"
                        >
                          <div>
                            <p className="font-mono-tabular text-xs text-[#f3d27a]">{d.drawId}</p>
                            <p className="font-semibold">{d.name}</p>
                            <p className="text-xs text-[#a8a49c]">
                              Prize: {d.prizeTitle} · Status: {d.status}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handlePublishWinners(d)}
                            className="gold-cta-btn inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold"
                          >
                            <Award className="h-4 w-4" />
                            <span>Run Audit &amp; Publish 3 Winners</span>
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Option 2: Direct Custom Winner Announcement */}
                  <div className="gold-border-surface rounded-2xl p-6">
                    <h2 className="font-display text-xl font-bold">
                      Announce Specific Winner Manually
                    </h2>
                    <p className="mt-1 text-xs text-[#a8a49c]">
                      Directly announce or update a 1st, 2nd, or 3rd position winner and choose
                      whether to feature them on the Homepage Winner Board.
                    </p>
                    <form
                      onSubmit={handleSaveCustomWinner}
                      className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2"
                    >
                      <div>
                        <label className="block text-xs text-[#a8a49c]">Select Draw</label>
                        <select
                          value={customWinnerDrawId || draws[0]?.drawId || ''}
                          onChange={(e) => setCustomWinnerDrawId(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                        >
                          {draws.map((d) => (
                            <option key={d.drawId} value={d.drawId}>
                              {d.name} ({d.drawId})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-[#a8a49c]">Rank Position</label>
                        <select
                          value={customWinnerPosition}
                          onChange={(e) =>
                            setCustomWinnerPosition(Number(e.target.value) as 1 | 2 | 3)
                          }
                          className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                        >
                          <option value={1}>1st Prize Winner</option>
                          <option value={2}>2nd Prize Winner</option>
                          <option value={3}>3rd Prize Winner</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-[#a8a49c]">Winner Display Name</label>
                        <input
                          type="text"
                          required
                          value={customWinnerName}
                          onChange={(e) => setCustomWinnerName(e.target.value)}
                          placeholder="e.g., Aarav Sharma"
                          className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[#a8a49c]">Winning Ticket ID</label>
                        <input
                          type="text"
                          required
                          value={customWinnerTicketId}
                          onChange={(e) => setCustomWinnerTicketId(e.target.value)}
                          placeholder="e.g., BG-DEMO-014901"
                          className="font-mono-tabular mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[#a8a49c]">
                          Winner Prize Reward Label
                        </label>
                        <input
                          type="text"
                          value={customWinnerPrize}
                          onChange={(e) => setCustomWinnerPrize(e.target.value)}
                          placeholder="e.g., Gold Chronometer / ₹50,000"
                          className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                        />
                      </div>
                      <div className="flex items-end">
                        <label className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs text-[#f3f1eb]">
                          <input
                            type="checkbox"
                            checked={customWinnerHomepage}
                            onChange={(e) => setCustomWinnerHomepage(e.target.checked)}
                            className="h-4 w-4 accent-[#d4af37]"
                          />
                          <span>Show on Homepage Winner Board</span>
                        </label>
                      </div>
                      <div className="sm:col-span-2">
                        <button
                          type="submit"
                          disabled={busy}
                          className="gold-cta-btn inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-semibold"
                        >
                          <Trophy className="h-4 w-4" />
                          <span>Publish Winner</span>
                        </button>
                      </div>
                    </form>
                  </div>

                  {/* Published Winners & Homepage Showcase Control */}
                  <div className="gold-border-surface rounded-2xl p-6">
                    <h3 className="text-sm font-semibold">
                      Published Winners (Choose Who Appears on Homepage)
                    </h3>
                    <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
                      {winners.map((w) => {
                        const shown = w.showOnHomepage !== false;
                        return (
                          <div
                            key={w.winnerId}
                            className="rounded-xl border border-[#d4af37]/30 bg-black/45 p-4 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-[#e6c25a]">
                                {w.position === 1
                                  ? '1st Prize'
                                  : w.position === 2
                                    ? '2nd Prize'
                                    : '3rd Prize'}
                              </span>
                              <span className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-950/50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                                <BadgeCheck className="h-3 w-3" />
                                VERIFIED
                              </span>
                            </div>
                            <p className="mt-2 text-sm font-bold text-[#f3f1eb]">{w.displayName}</p>
                            <p className="font-mono-tabular text-[#f3d27a]">{w.ticketId}</p>
                            <p className="mt-1 text-[#a8a49c]">{w.drawName}</p>
                            {w.prizeTitle && (
                              <p className="mt-0.5 text-[#c9c5bc]">Prize: {w.prizeTitle}</p>
                            )}

                            <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/10 pt-3">
                              <button
                                type="button"
                                onClick={async () => {
                                  setStatusMsg(null);
                                  try {
                                    await adminToggleWinnerHomepage(
                                      w,
                                      !shown,
                                      user.uid,
                                      user.email || '',
                                    );
                                    await refreshPlatformData();
                                  } catch (err) {
                                    setStatusMsg({
                                      type: 'err',
                                      text:
                                        err instanceof Error
                                          ? err.message
                                          : 'Failed to update winner visibility.',
                                    });
                                  }
                                }}
                                className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                                  shown
                                    ? 'border-[#d4af37]/50 bg-[#d4af37]/15 text-[#f3d27a]'
                                    : 'border-white/15 bg-white/5 text-[#8d8980]'
                                }`}
                              >
                                <Globe className="h-3 w-3" />
                                <span>{shown ? 'On Homepage' : 'Hidden'}</span>
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  setStatusMsg(null);
                                  try {
                                    await adminDeleteWinner(
                                      w.winnerId,
                                      user.uid,
                                      user.email || '',
                                    );
                                    await refreshPlatformData();
                                    setStatusMsg({
                                      type: 'ok',
                                      text: `Removed winner record ${w.winnerId}.`,
                                    });
                                  } catch (err) {
                                    setStatusMsg({
                                      type: 'err',
                                      text:
                                        err instanceof Error
                                          ? err.message
                                          : 'Failed to delete winner record.',
                                    });
                                  }
                                }}
                                aria-label={`Delete ${w.winnerId}`}
                                className="flex h-9 w-9 items-center justify-center rounded-lg border border-red-500/40 text-red-300 hover:bg-red-950/40"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </section>
              )}

              {/* G. PRIZE CONTENT MANAGEMENT */}
              {activeModule === 'prizes' && (
                <section className="gold-border-surface rounded-2xl p-6">
                  <h2 className="font-display text-xl font-bold">
                    Symbolic Prize Showcase Management
                  </h2>
                  <p className="mt-1 text-xs text-[#a8a49c]">
                    Update symbolic prize titles, images, and descriptions displayed on draw cards.
                  </p>
                  <div className="mt-5 grid grid-cols-1 gap-5 md:grid-cols-3">
                    {draws.map((d) => (
                      <div key={d.drawId} className="rounded-xl border border-white/10 bg-black/45 p-4">
                        <div className="aspect-video w-full overflow-hidden rounded-lg bg-[#121216]">
                          <img
                            src={d.prizeImageUrl}
                            alt={d.prizeTitle}
                            className="h-full w-full object-cover"
                          />
                        </div>
                        <p className="mt-3 text-sm font-semibold text-[#f3f1eb]">{d.prizeTitle}</p>
                        <p className="mt-1 text-xs text-[#a8a49c]">{d.prizeDescription}</p>
                        <button
                          type="button"
                          onClick={() => {
                            setDrawForm(d);
                            setEditingExistingDraw(true);
                            setActiveModule('draws');
                          }}
                          className="mt-3 text-xs font-semibold text-[#f3d27a] hover:underline"
                        >
                          Edit Prize Details →
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* H. WEBSITE CMS */}
              {activeModule === 'cms' && (
                <section className="gold-border-surface rounded-2xl p-6">
                  <h2 className="font-display text-xl font-bold">Dynamic Website CMS</h2>
                  <p className="mt-1 text-xs text-[#a8a49c]">
                    Changes published here update the live public homepage, FAQs, About narrative,
                    and visuals immediately.
                  </p>
                  <form onSubmit={handleSaveCms} className="mt-5 space-y-4">
                    <div>
                      <label className="block text-xs text-[#a8a49c]">Hero Headline</label>
                      <input
                        type="text"
                        required
                        value={cmsDraft.heroHeadline}
                        onChange={(e) => setCmsDraft({ ...cmsDraft, heroHeadline: e.target.value })}
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">Hero Subheadline</label>
                      <textarea
                        rows={3}
                        required
                        value={cmsDraft.heroSubheadline}
                        onChange={(e) =>
                          setCmsDraft({ ...cmsDraft, heroSubheadline: e.target.value })
                        }
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2 text-sm"
                      />
                    </div>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <label className="block text-xs text-[#a8a49c]">Website Logo URL or Upload</label>
                        <input
                          type="text"
                          value={cmsDraft.logoUrl}
                          onChange={(e) => setCmsDraft({ ...cmsDraft, logoUrl: e.target.value })}
                          className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2 text-xs"
                        />
                        <label className="mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#d4af37]/40 bg-[#d4af37]/10 px-3 py-1 text-[11px] font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20">
                          <Camera className="h-3.5 w-3.5" />
                          <span>Upload Logo Image</span>
                          <input
                            type="file"
                            accept="image/*"
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              if (!file) return;
                              try {
                                const compressed = await compressImageFile(file, 320, 0.8, 120000);
                                setCmsDraft({ ...cmsDraft, logoUrl: compressed });
                              } catch (err) {
                                setStatusMsg({
                                  type: 'err',
                                  text: err instanceof Error ? err.message : 'Unable to upload logo.',
                                });
                              }
                            }}
                            className="sr-only"
                          />
                        </label>
                      </div>
                      <div>
                        <label className="block text-xs text-[#a8a49c]">
                          Coal Background Image URL or Upload
                        </label>
                        <input
                          type="text"
                          value={cmsDraft.backgroundImageUrl}
                          onChange={(e) =>
                            setCmsDraft({ ...cmsDraft, backgroundImageUrl: e.target.value })
                          }
                          className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2 text-xs"
                        />
                        <label className="mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#d4af37]/40 bg-[#d4af37]/10 px-3 py-1 text-[11px] font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20">
                          <Camera className="h-3.5 w-3.5" />
                          <span>Upload Background Image</span>
                          <input
                            type="file"
                            accept="image/*"
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              if (!file) return;
                              try {
                                const compressed = await compressImageFile(file, 960, 0.75, 175000);
                                setCmsDraft({ ...cmsDraft, backgroundImageUrl: compressed });
                              } catch (err) {
                                setStatusMsg({
                                  type: 'err',
                                  text: err instanceof Error ? err.message : 'Unable to upload background.',
                                });
                              }
                            }}
                            className="sr-only"
                          />
                        </label>
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">About Section Title</label>
                      <input
                        type="text"
                        value={cmsDraft.aboutTitle}
                        onChange={(e) => setCmsDraft({ ...cmsDraft, aboutTitle: e.target.value })}
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">About Experiment Narrative</label>
                      <textarea
                        rows={4}
                        value={cmsDraft.aboutBody}
                        onChange={(e) => setCmsDraft({ ...cmsDraft, aboutBody: e.target.value })}
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">Footer Legal Notice</label>
                      <input
                        type="text"
                        value={cmsDraft.footerNote}
                        onChange={(e) => setCmsDraft({ ...cmsDraft, footerNote: e.target.value })}
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2 text-xs"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy}
                      className="gold-cta-btn rounded-xl px-6 py-2.5 text-xs font-semibold"
                    >
                      Publish CMS Changes
                    </button>
                  </form>
                </section>
              )}

              {/* I. NOTIFICATION & SUPPORT MANAGEMENT */}
              {activeModule === 'notifications' && (
                <section className="space-y-6">
                  <div className="gold-border-surface rounded-2xl p-6">
                    <h2 className="font-display text-xl font-bold">
                      Broadcast In-App Notification
                    </h2>
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setStatusMsg(null);
                        try {
                          await adminBroadcastNotification(
                            notifTarget,
                            notifTitle,
                            notifMessage,
                            'ADMIN',
                            user.uid,
                            user.email || '',
                          );
                          setNotifTitle('');
                          setNotifMessage('');
                          setStatusMsg({ type: 'ok', text: 'Notification dispatched.' });
                        } catch (err) {
                          setStatusMsg({
                            type: 'err',
                            text:
                              err instanceof Error
                                ? err.message
                                : 'Failed to send notification.',
                          });
                        }
                      }}
                      className="mt-4 space-y-3"
                    >
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <input
                          type="text"
                          value={notifTarget}
                          onChange={(e) => setNotifTarget(e.target.value)}
                          placeholder="Target User UID or ALL"
                          className="rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base sm:text-xs"
                        />
                        <input
                          type="text"
                          required
                          value={notifTitle}
                          onChange={(e) => setNotifTitle(e.target.value)}
                          placeholder="Notification Title"
                          className="rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base sm:text-xs"
                        />
                      </div>
                      <textarea
                        rows={3}
                        required
                        value={notifMessage}
                        onChange={(e) => setNotifMessage(e.target.value)}
                        placeholder="Announcement message..."
                        className="w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base sm:text-xs"
                      />
                      <button
                        type="submit"
                        className="gold-cta-btn min-h-[44px] rounded-xl px-5 py-2.5 text-xs font-semibold"
                      >
                        Send Notification
                      </button>
                    </form>
                  </div>

                  <div className="gold-border-surface rounded-2xl p-6">
                    <h3 className="text-sm font-semibold">User Support Requests</h3>
                    <div className="mt-4 space-y-3">
                      {supportList.map((s) => (
                        <div
                          key={s.requestId}
                          className="rounded-xl border border-white/10 bg-black/45 p-4 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold">
                              {s.subject} ({s.email})
                            </span>
                            <span className="text-[#e6c25a]">{s.status}</span>
                          </div>
                          <p className="mt-1 text-[#c9c5bc]">{s.message}</p>
                          <button
                            type="button"
                            onClick={async () => {
                              setStatusMsg(null);
                              try {
                                await adminResolveSupportRequest(
                                  s.requestId,
                                  'RESOLVED',
                                  'Reviewed and resolved by BLACK GOLD Operations.',
                                  user.uid,
                                  user.email || '',
                                );
                                await loadAdminDatasets();
                                setStatusMsg({
                                  type: 'ok',
                                  text: 'Support request marked resolved.',
                                });
                              } catch (err) {
                                setStatusMsg({
                                  type: 'err',
                                  text:
                                    err instanceof Error
                                      ? err.message
                                      : 'Failed to resolve support request.',
                                });
                              }
                            }}
                            className="mt-2 py-1 text-xs font-semibold text-[#f3d27a] hover:underline"
                          >
                            Mark Resolved
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                </section>
              )}

              {/* J. SECURITY MANAGEMENT */}
              {activeModule === 'security' && (
                <section className="space-y-6">
                  {/* Admin Gmail & Password Reset */}
                  <div className="gold-border-surface rounded-2xl p-6 space-y-5">
                    <div>
                      <h2 className="font-display text-xl font-bold">
                        Admin Gmail &amp; Password Reset
                      </h2>
                      <p className="mt-1 text-xs text-[#a8a49c]">
                        Current Admin Gmail:{' '}
                        <span className="font-semibold text-[#f3d27a]">{user.email}</span>. Update
                        your login password, send a password reset email, or request an Admin Gmail
                        change.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                      {/* Update / Reset Password */}
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          setCredBusy(true);
                          setStatusMsg(null);
                          try {
                            await updateCurrentUserPassword(adminNewPassword);
                            setAdminNewPassword('');
                            setStatusMsg({
                              type: 'ok',
                              text: 'Admin password updated successfully in Firebase Authentication.',
                            });
                          } catch (err) {
                            setStatusMsg({
                              type: 'err',
                              text: formatFirebaseAuthError(err),
                            });
                          } finally {
                            setCredBusy(false);
                          }
                        }}
                        className="rounded-xl border border-white/10 bg-black/45 p-4 space-y-3"
                      >
                        <p className="text-xs font-semibold text-[#f3f1eb]">
                          Set New Admin Password
                        </p>
                        <div className="relative">
                          <input
                            type={showNewAdminPw ? 'text' : 'password'}
                            required
                            minLength={6}
                            value={adminNewPassword}
                            onChange={(e) => setAdminNewPassword(e.target.value)}
                            placeholder="New password (min 6 chars)"
                            className="w-full rounded-lg border border-white/15 bg-black/50 py-2 pl-3 pr-9 text-xs text-[#f3f1eb]"
                          />
                          <button
                            type="button"
                            onClick={() => setShowNewAdminPw((p) => !p)}
                            aria-label={showNewAdminPw ? 'Hide password' : 'Show password'}
                            className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-[#a8a49c] hover:text-[#f3d27a]"
                          >
                            {showNewAdminPw ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="submit"
                            disabled={credBusy}
                            className="gold-cta-btn rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-60"
                          >
                            {credBusy ? 'Updating...' : 'Update Password'}
                          </button>
                          <button
                            type="button"
                            disabled={credBusy}
                            onClick={async () => {
                              if (!user.email) return;
                              setCredBusy(true);
                              setStatusMsg(null);
                              try {
                                await handleForgotPassword(user.email);
                                setStatusMsg({
                                  type: 'ok',
                                  text: `Password reset email sent to ${user.email}.`,
                                });
                              } catch (err) {
                                setStatusMsg({
                                  type: 'err',
                                  text: formatFirebaseAuthError(err),
                                });
                              } finally {
                                setCredBusy(false);
                              }
                            }}
                            className="rounded-lg border border-[#d4af37]/40 px-3 py-2 text-xs font-semibold text-[#f3d27a] hover:bg-[#d4af37]/10"
                          >
                            Send Reset Email
                          </button>
                        </div>
                      </form>

                      {/* Change Admin Gmail */}
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          setCredBusy(true);
                          setStatusMsg(null);
                          try {
                            await requestEmailChange(adminNewEmail);
                            setStatusMsg({
                              type: 'ok',
                              text: `Verification link sent to ${adminNewEmail.trim()}. Remember to also grant its UID SUPER_ADMIN below so you retain admin access.`,
                            });
                            setAdminNewEmail('');
                          } catch (err) {
                            setStatusMsg({
                              type: 'err',
                              text: formatFirebaseAuthError(err),
                            });
                          } finally {
                            setCredBusy(false);
                          }
                        }}
                        className="rounded-xl border border-white/10 bg-black/45 p-4 space-y-3"
                      >
                        <p className="text-xs font-semibold text-[#f3f1eb]">
                          Change Current Admin Gmail
                        </p>
                        <input
                          type="email"
                          required
                          value={adminNewEmail}
                          onChange={(e) => setAdminNewEmail(e.target.value)}
                          placeholder="new-admin@gmail.com"
                          className="w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs text-[#f3f1eb]"
                        />
                        <button
                          type="submit"
                          disabled={credBusy}
                          className="gold-cta-btn rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-60"
                        >
                          {credBusy ? 'Sending...' : 'Verify & Update Admin Gmail'}
                        </button>
                      </form>
                    </div>
                  </div>

                  <div className="gold-border-surface rounded-2xl p-6">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="font-display text-xl font-bold">
                          Cloud Admin Passcode (Persisted in Firestore)
                        </h2>
                        <p className="mt-1 text-xs text-[#a8a49c]">
                          Your admin panel passcode is hashed and stored securely in Cloud
                          Firestore, so it remains saved even if the server restarts.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setResetPasscodeMode((p) => !p);
                          setCurrentPasscodeInput('');
                        }}
                        className="rounded-lg border border-[#d4af37]/40 bg-[#d4af37]/10 px-3 py-1.5 text-xs font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20"
                      >
                        {resetPasscodeMode
                          ? 'Use Current Passcode Instead'
                          : 'Forgot Current Passcode? Reset'}
                      </button>
                    </div>
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setPasscodeUpdateBusy(true);
                        setStatusMsg(null);
                        try {
                          const token = await user.getIdToken();
                          const res = await fetch('/api/admin/passcode', {
                            method: 'POST',
                            headers: {
                              'Content-Type': 'application/json',
                              Authorization: `Bearer ${token}`,
                            },
                            body: JSON.stringify({
                              action: resetPasscodeMode ? 'reset' : 'update',
                              currentPasscode: currentPasscodeInput,
                              passcode: newPasscodeInput,
                            }),
                          });
                          const data = await res.json();
                          if (!res.ok) {
                            throw new Error(data.error || 'Failed to update cloud passcode.');
                          }
                          setCurrentPasscodeInput('');
                          setNewPasscodeInput('');
                          setResetPasscodeMode(false);
                          setPasscodeStatus({ loaded: true, configured: true, mode: 'cloud' });
                          setStatusMsg({
                            type: 'ok',
                            text: 'Admin passcode saved in Cloud Firestore.',
                          });
                        } catch (err) {
                          setStatusMsg({
                            type: 'err',
                            text:
                              err instanceof Error
                                ? err.message
                                : 'Unable to update cloud passcode.',
                          });
                        } finally {
                          setPasscodeUpdateBusy(false);
                        }
                      }}
                      className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3"
                    >
                      {!resetPasscodeMode && (
                        <input
                          type="password"
                          required
                          value={currentPasscodeInput}
                          onChange={(e) => setCurrentPasscodeInput(e.target.value)}
                          placeholder="Current Admin Passcode"
                          className="rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs"
                        />
                      )}
                      <input
                        type="password"
                        required
                        minLength={4}
                        value={newPasscodeInput}
                        onChange={(e) => setNewPasscodeInput(e.target.value)}
                        placeholder="New Passcode (min 4 chars)"
                        className="rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs"
                      />
                      <button
                        type="submit"
                        disabled={passcodeUpdateBusy}
                        className="gold-cta-btn rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-60"
                      >
                        {passcodeUpdateBusy
                          ? 'Saving...'
                          : resetPasscodeMode
                            ? 'Reset Cloud Passcode'
                            : 'Update Cloud Passcode'}
                      </button>
                    </form>
                  </div>

                  <div className="gold-border-surface rounded-2xl p-6">
                    <h2 className="font-display text-xl font-bold">
                      Grant Admin Access by Email / UID
                    </h2>
                    <p className="mt-1 text-xs text-[#a8a49c]">
                      Select any registered user email to auto-fill their UID and assign Admin
                      privileges.
                    </p>
                    {usersList.length > 0 && (
                      <div className="mt-3">
                        <select
                          value=""
                          onChange={(e) => {
                            const matched = usersList.find((u) => u.pub.uid === e.target.value);
                            if (matched) {
                              setNewAdminUid(matched.pub.uid);
                              setNewAdminEmail(matched.priv?.email || '');
                            }
                          }}
                          className="w-full rounded-lg border border-white/15 bg-black/60 px-3 py-2 text-xs text-[#f3f1eb]"
                        >
                          <option value="">Quick-fill from registered users...</option>
                          {usersList.map(({ pub, priv }) => (
                            <option key={pub.uid} value={pub.uid}>
                              {priv?.email || pub.displayName} ({pub.uid.slice(0, 10)}...)
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setStatusMsg(null);
                        try {
                          await adminSaveAdminRole(
                            {
                              uid: newAdminUid.trim(),
                              email: newAdminEmail.trim(),
                              role: newAdminRole,
                              permissions: ['READ', 'WRITE', 'AUDIT'],
                            },
                            user.uid,
                            user.email || '',
                          );
                          setNewAdminUid('');
                          setNewAdminEmail('');
                          await loadAdminDatasets();
                          setStatusMsg({
                            type: 'ok',
                            text: 'Assigned admin role successfully.',
                          });
                        } catch (err) {
                          setStatusMsg({
                            type: 'err',
                            text:
                              err instanceof Error
                                ? err.message
                                : 'Failed to assign admin role.',
                          });
                        }
                      }}
                      className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-4"
                    >
                      <input
                        type="text"
                        required
                        value={newAdminUid}
                        onChange={(e) => setNewAdminUid(e.target.value)}
                        placeholder="Firebase UID"
                        className="rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs"
                      />
                      <input
                        type="email"
                        required
                        value={newAdminEmail}
                        onChange={(e) => setNewAdminEmail(e.target.value)}
                        placeholder="Admin Email"
                        className="rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs"
                      />
                      <select
                        value={newAdminRole}
                        onChange={(e) => setNewAdminRole(e.target.value as AdminUserRecord['role'])}
                        className="rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs"
                      >
                        <option value="MODERATOR">MODERATOR</option>
                        <option value="CMS_EDITOR">CMS_EDITOR</option>
                        <option value="AUDITOR">AUDITOR</option>
                        <option value="SUPER_ADMIN">SUPER_ADMIN</option>
                      </select>
                      <button
                        type="submit"
                        className="gold-cta-btn rounded-xl px-4 py-2 text-xs font-semibold"
                      >
                        Assign Role
                      </button>
                    </form>

                    <div className="mt-4 space-y-2 text-xs">
                      {adminsList.map((a) => (
                        <div
                          key={a.uid}
                          className="flex items-center justify-between rounded-lg border border-white/10 bg-black/40 px-3 py-2"
                        >
                          <span>
                            {a.email} ({a.uid})
                          </span>
                          <span className="text-[#f3d27a]">{a.role}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="gold-border-surface rounded-2xl p-6">
                    <h3 className="text-sm font-semibold">Security & Audit Logs</h3>
                    <div className="mt-4 max-h-80 overflow-y-auto space-y-2 text-xs">
                      {logs.map((l) => (
                        <div
                          key={l.logId}
                          className="rounded-lg border border-white/10 bg-black/40 p-3"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-[#f3d27a]">{l.action}</span>
                            <span className="text-[#8d8980]">{l.actorEmail}</span>
                          </div>
                          <p className="mt-1 text-[#c9c5bc]">{l.details}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                </section>
              )}

              {/* K. WEBSITE SETTINGS */}
              {activeModule === 'settings' && (
                <section className="gold-border-surface rounded-2xl p-6">
                  <h2 className="font-display text-xl font-bold">
                    Website Brand, SEO & Contact Settings
                  </h2>
                  <form onSubmit={handleSaveCms} className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs text-[#a8a49c]">Website Name</label>
                      <input
                        type="text"
                        required
                        value={cmsDraft.siteName}
                        onChange={(e) => setCmsDraft({ ...cmsDraft, siteName: e.target.value })}
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">Tagline</label>
                      <input
                        type="text"
                        required
                        value={cmsDraft.tagline}
                        onChange={(e) => setCmsDraft({ ...cmsDraft, tagline: e.target.value })}
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">SEO Title</label>
                      <input
                        type="text"
                        value={cmsDraft.seoTitle}
                        onChange={(e) => setCmsDraft({ ...cmsDraft, seoTitle: e.target.value })}
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">Contact Email</label>
                      <input
                        type="email"
                        value={cmsDraft.contactEmail}
                        onChange={(e) => setCmsDraft({ ...cmsDraft, contactEmail: e.target.value })}
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a8a49c]">Address / Lab Location</label>
                      <input
                        type="text"
                        value={cmsDraft.contactAddress}
                        onChange={(e) =>
                          setCmsDraft({ ...cmsDraft, contactAddress: e.target.value })
                        }
                        className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="flex items-center gap-1.5 text-xs font-medium text-[#f3d27a]">
                        <Wallet className="h-3.5 w-3.5" />
                        <span>Merchant UPI VPA (Direct UPI QR &amp; Deep-Link Checkout)</span>
                      </label>
                      <input
                        type="text"
                        value={cmsDraft.merchantUpiVpa || ''}
                        onChange={(e) =>
                          setCmsDraft({ ...cmsDraft, merchantUpiVpa: e.target.value })
                        }
                        placeholder="merchant@okicici or business@ybl"
                        className="mt-1 w-full rounded-lg border border-[#d4af37]/35 bg-black/50 px-3 py-2 text-sm text-[#f3f1eb]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#f3d27a]">
                        Merchant Payee Name (Shown in UPI App)
                      </label>
                      <input
                        type="text"
                        value={cmsDraft.merchantPayeeName || ''}
                        onChange={(e) =>
                          setCmsDraft({ ...cmsDraft, merchantPayeeName: e.target.value })
                        }
                        placeholder="BLACK GOLD"
                        className="mt-1 w-full rounded-lg border border-[#d4af37]/35 bg-black/50 px-3 py-2 text-sm text-[#f3f1eb]"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <button
                        type="submit"
                        disabled={busy}
                        className="gold-cta-btn rounded-xl px-6 py-2.5 text-xs font-semibold"
                      >
                        Save Website Settings
                      </button>
                    </div>
                  </form>
                </section>
              )}

              {/* L. DATABASE MANAGEMENT */}
              {activeModule === 'database' && (
                <section className="gold-border-surface rounded-2xl p-6 space-y-5">
                  <h2 className="font-display text-xl font-bold">
                    Database Monitoring & Backup
                  </h2>
                  <p className="text-xs text-[#a8a49c]">
                    Export complete JSON snapshots of your Firestore collections, inspect data
                    retention readiness, or re-seed baseline demonstration records.
                  </p>
                  <div className="flex flex-wrap gap-3">
                    <button
                      type="button"
                      onClick={handleExportBackup}
                      className="gold-cta-btn inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-semibold"
                    >
                      <Download className="h-4 w-4" />
                      <span>Download JSON Backup</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleSeedDatabase}
                      className="inline-flex items-center gap-2 rounded-xl border border-[#d4af37]/40 bg-[#d4af37]/10 px-5 py-2.5 text-xs font-semibold text-[#f3d27a]"
                    >
                      <Database className="h-4 w-4" />
                      <span>Re-Seed Baseline Demonstration Data</span>
                    </button>
                  </div>
                </section>
              )}

              {/* M. SYSTEM HEALTH & MONITORING */}
              {activeModule === 'monitoring' && (
                <section className="space-y-6">
                  <div className="gold-border-surface rounded-2xl p-6">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="font-display text-xl font-bold text-[#f3f1eb]">
                          Live System Health &amp; Telemetry Monitor
                        </h2>
                        <p className="mt-1 text-xs text-[#a8a49c]">
                          Real-time server compute, database latency, circuit states, auth metrics,
                          and security feed.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setLiveMonitorPolling((prev) => !prev)}
                          className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors ${
                            liveMonitorPolling
                              ? 'border-emerald-500/45 bg-emerald-950/40 text-emerald-300'
                              : 'border-white/15 bg-black/45 text-[#c9c5bc] hover:text-white'
                          }`}
                        >
                          {liveMonitorPolling ? 'Auto-Refresh: ON (15s)' : 'Auto-Refresh: OFF'}
                        </button>
                        <button
                          type="button"
                          disabled={monitoringBusy}
                          onClick={() => loadMonitoringSnapshot()}
                          className="gold-cta-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-60"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${monitoringBusy ? 'animate-spin' : ''}`}
                          />
                          <span>Refresh Metrics</span>
                        </button>
                      </div>
                    </div>

                    {!monitoringData ? (
                      <div className="mt-5 rounded-xl border border-white/10 bg-black/45 p-8 text-center text-xs text-[#a8a49c]">
                        {monitoringBusy
                          ? 'Collecting live instance telemetry...'
                          : 'Click Refresh Metrics to inspect server telemetry.'}
                      </div>
                    ) : (
                      <div className="mt-6 space-y-6">
                        {/* Primary Metric Tiles */}
                        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                          <div className="rounded-xl border border-white/10 bg-black/45 p-4">
                            <p className="text-[11px] text-[#a8a49c]">Active Users (5m)</p>
                            <p className="font-mono-tabular mt-1 text-2xl font-bold text-[#f3d27a]">
                              {monitoringData.activeUsers5m}
                            </p>
                            <p className="mt-1 text-[11px] text-[#8d8980]">
                              Concurrent Req: {monitoringData.concurrentRequests}
                            </p>
                          </div>
                          <div className="rounded-xl border border-white/10 bg-black/45 p-4">
                            <p className="text-[11px] text-[#a8a49c]">API Avg / P95 / P99</p>
                            <p className="font-mono-tabular mt-1 text-lg font-bold text-[#f3f1eb]">
                              {monitoringData.latency.avgMs} / {monitoringData.latency.p95Ms} /{' '}
                              {monitoringData.latency.p99Ms} ms
                            </p>
                            <p className="mt-1 text-[11px] text-[#8d8980]">
                              Req: {monitoringData.totalRequests} · Err:{' '}
                              {monitoringData.errorRatePercent}%
                            </p>
                          </div>
                          <div className="rounded-xl border border-white/10 bg-black/45 p-4">
                            <p className="text-[11px] text-[#a8a49c]">CPU &amp; Memory</p>
                            <p className="font-mono-tabular mt-1 text-xl font-bold text-[#f3f1eb]">
                              {monitoringData.system.cpuPercent}% CPU · {monitoringData.system.rssMb} MB
                            </p>
                            <p className="mt-1 text-[11px] text-[#8d8980]">
                              Heap {monitoringData.system.heapUsedMb}/
                              {monitoringData.system.heapTotalMb} MB · Cores{' '}
                              {monitoringData.system.cpuCores}
                            </p>
                          </div>
                          <div className="rounded-xl border border-white/10 bg-black/45 p-4">
                            <p className="text-[11px] text-[#a8a49c]">Database Latency</p>
                            <p
                              className={`font-mono-tabular mt-1 text-xl font-bold ${
                                monitoringData.database.reachable
                                  ? 'text-emerald-400'
                                  : 'text-red-400'
                              }`}
                            >
                              {monitoringData.database.reachable
                                ? `${monitoringData.database.latencyMs} ms`
                                : 'UNREACHABLE'}
                            </p>
                            <p className="mt-1 text-[11px] text-[#8d8980]">
                              Cache: {monitoringData.system.redisMode}
                            </p>
                          </div>
                        </div>

                        {/* Auth Activity + Circuits */}
                        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                          <div className="rounded-xl border border-white/10 bg-black/45 p-4 text-xs">
                            <p className="font-semibold text-[#f3d27a]">Authentication Activity</p>
                            <div className="mt-2.5 space-y-1.5 text-[#c9c5bc]">
                              <div className="flex justify-between">
                                <span>Concurrent Login Checks</span>
                                <span className="font-mono-tabular font-semibold text-white">
                                  {monitoringData.concurrentLogins}
                                </span>
                              </div>
                              <div className="flex justify-between">
                                <span>Successful Logins</span>
                                <span className="font-mono-tabular font-semibold text-emerald-300">
                                  {monitoringData.auth.successfulLogins}
                                </span>
                              </div>
                              <div className="flex justify-between">
                                <span>Failed Password Attempts</span>
                                <span className="font-mono-tabular font-semibold text-red-300">
                                  {monitoringData.auth.failedLogins}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="rounded-xl border border-white/10 bg-black/45 p-4 text-xs">
                            <p className="font-semibold text-[#f3d27a]">Service Circuit Breakers</p>
                            <div className="mt-2.5 space-y-1.5 text-[#c9c5bc]">
                              {Object.entries(monitoringData.circuits).map(([name, c]) => (
                                <div key={name} className="flex justify-between">
                                  <span className="uppercase">{name}</span>
                                  <span
                                    className={`font-mono-tabular font-semibold ${
                                      c.state === 'CLOSED'
                                        ? 'text-emerald-300'
                                        : c.state === 'HALF_OPEN'
                                          ? 'text-amber-300'
                                          : 'text-red-300'
                                    }`}
                                  >
                                    {c.state} (fails: {c.failures})
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        </div>

                        {/* Security Alerts & Error Logs */}
                        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                          <div className="rounded-xl border border-white/10 bg-black/45 p-4">
                            <h3 className="text-xs font-semibold text-[#f3d27a]">
                              Security Alerts ({monitoringData.securityAlerts.length})
                            </h3>
                            <div className="mt-3 max-h-60 space-y-2 overflow-y-auto text-[11px]">
                              {monitoringData.securityAlerts.length === 0 ? (
                                <p className="text-[#8d8980]">No security alerts recorded.</p>
                              ) : (
                                monitoringData.securityAlerts.map((a) => (
                                  <div
                                    key={a.id}
                                    className="rounded-lg border border-red-500/25 bg-red-950/20 p-2.5"
                                  >
                                    <div className="flex justify-between text-red-200">
                                      <span className="font-semibold">{a.category}</span>
                                      <span className="font-mono-tabular">{a.ip}</span>
                                    </div>
                                    <p className="mt-1 text-[#d4d0c8]">{a.summary}</p>
                                  </div>
                                ))
                              )}
                            </div>
                          </div>

                          <div className="rounded-xl border border-white/10 bg-black/45 p-4">
                            <h3 className="text-xs font-semibold text-[#f3d27a]">
                              Runtime Error Logs ({monitoringData.errorLogs.length})
                            </h3>
                            <div className="mt-3 max-h-60 space-y-2 overflow-y-auto text-[11px]">
                              {monitoringData.errorLogs.length === 0 ? (
                                <p className="text-[#8d8980]">
                                  No runtime errors recorded on this instance yet.
                                </p>
                              ) : (
                                monitoringData.errorLogs.map((e) => (
                                  <div
                                    key={e.id}
                                    className="rounded-lg border border-amber-500/25 bg-amber-950/20 p-2.5"
                                  >
                                    <div className="flex items-center justify-between text-amber-200">
                                      <span className="inline-flex items-center gap-1 font-semibold">
                                        <ServerCrash className="h-3 w-3" />
                                        {e.route}
                                      </span>
                                      <span>{e.severity}</span>
                                    </div>
                                    <p className="mt-1 text-[#d4d0c8]">{e.message}</p>
                                  </div>
                                ))
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Payment Gateway Health & Webhook Audit */}
                        {monitoringData.paymentGateway && (
                          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                            <div className="rounded-xl border border-[#d4af37]/25 bg-black/45 p-4 text-xs">
                              <div className="flex items-center justify-between">
                                <p className="font-semibold text-[#f3d27a]">
                                  Payment Gateway &amp; Credentials Health
                                </p>
                                <span
                                  className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                                    monitoringData.paymentGateway.configured
                                      ? 'border border-emerald-500/40 bg-emerald-950/40 text-emerald-300'
                                      : 'border border-amber-500/40 bg-amber-950/40 text-amber-200'
                                  }`}
                                >
                                  {monitoringData.paymentGateway.configured
                                    ? 'READY'
                                    : 'KEYS MISSING'}
                                </span>
                              </div>
                              <div className="mt-3 space-y-1.5 text-[#c9c5bc]">
                                <div className="flex justify-between">
                                  <span>Mode</span>
                                  <span className="font-mono-tabular font-semibold text-white">
                                    {monitoringData.paymentGateway.mode}
                                  </span>
                                </div>
                                <div className="flex justify-between">
                                  <span>API Token Fingerprint</span>
                                  <span className="font-mono-tabular text-emerald-300">
                                    {monitoringData.paymentGateway.apiTokenFingerprint || 'NOT SET'}
                                  </span>
                                </div>
                                <div className="flex justify-between">
                                  <span>Webhook Secret Fingerprint</span>
                                  <span className="font-mono-tabular text-emerald-300">
                                    {monitoringData.paymentGateway.webhookSecretFingerprint || 'NOT SET'}
                                  </span>
                                </div>
                                <div className="flex justify-between">
                                  <span>Merchant UPI VPA</span>
                                  <span className="font-mono-tabular text-[#f3d27a]">
                                    {monitoringData.paymentGateway.upiConfigured
                                      ? monitoringData.paymentGateway.maskedVpa
                                      : 'Not Configured'}
                                  </span>
                                </div>
                                {monitoringData.payments && (
                                  <div className="mt-2 grid grid-cols-3 gap-2 border-t border-white/10 pt-2 text-[11px]">
                                    <div>
                                      Orders: <strong>{monitoringData.payments.ordersCreated}</strong>
                                    </div>
                                    <div>
                                      UTRs: <strong>{monitoringData.payments.utrSubmitted}</strong>
                                    </div>
                                    <div className="text-emerald-300">
                                      Confirmed:{' '}
                                      <strong>{monitoringData.payments.paymentsConfirmed}</strong>
                                    </div>
                                    <div className="text-red-300">
                                      Failed: <strong>{monitoringData.payments.paymentsFailed}</strong>
                                    </div>
                                    <div>
                                      Refunds:{' '}
                                      <strong>{monitoringData.payments.refundsProcessed}</strong>
                                    </div>
                                    <div>
                                      Hooks OK/Rej:{' '}
                                      <strong>
                                        {monitoringData.payments.webhookVerified}/
                                        {monitoringData.payments.webhookRejected}
                                      </strong>
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="rounded-xl border border-white/10 bg-black/45 p-4">
                              <h3 className="text-xs font-semibold text-[#f3d27a]">
                                Recent Webhook Signatures (
                                {monitoringData.recentWebhookEvents?.length ?? 0})
                              </h3>
                              <div className="mt-3 max-h-60 space-y-2 overflow-y-auto text-[11px]">
                                {!monitoringData.recentWebhookEvents ||
                                monitoringData.recentWebhookEvents.length === 0 ? (
                                  <p className="text-[#8d8980]">
                                    No incoming payment webhooks processed on this instance yet.
                                  </p>
                                ) : (
                                  monitoringData.recentWebhookEvents.map((ev) => (
                                    <div
                                      key={ev.id}
                                      className={`rounded-lg border p-2 ${
                                        ev.verified
                                          ? 'border-emerald-500/25 bg-emerald-950/20'
                                          : 'border-red-500/25 bg-red-950/20'
                                      }`}
                                    >
                                      <div className="flex justify-between font-semibold">
                                        <span className={ev.verified ? 'text-emerald-300' : 'text-red-300'}>
                                          {ev.eventType} · {ev.orderId}
                                        </span>
                                        <span className="text-[#8d8980]">
                                          {ev.verified ? 'HMAC OK' : 'REJECTED'}
                                        </span>
                                      </div>
                                      <p className="mt-0.5 text-[#c9c5bc]">{ev.reason}</p>
                                    </div>
                                  ))
                                )}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </section>
              )}

              {/* N. PAYMENTS & REFUNDS */}
              {activeModule === 'payments' && (
                <section className="space-y-6">
                  <div className="gold-border-surface rounded-2xl p-6">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="font-display text-xl font-bold text-[#f3f1eb]">
                          Payment Orders, Bank UTR Matching &amp; Refunds
                        </h2>
                        <p className="mt-1 text-xs text-[#a8a49c]">
                          Verify pending/escalated UPI orders, match 12-digit UTRs from bank SMS/CSV,
                          issue pending paid tickets, or process refunds.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={bulkRecoverBusy || unissuedPaymentCandidates.length === 0}
                          onClick={() => void handleAdminBulkIssueAllPaid()}
                          className="gold-cta-btn inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                        >
                          <Ticket className="h-3.5 w-3.5" />
                          <span>
                            {bulkRecoverBusy
                              ? bulkRecoverProgress || 'Generating...'
                              : `Verify & Generate All Paid Tickets (${unissuedPaymentCandidates.length})`}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => loadAdminDatasets()}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-black/40 px-4 py-2 text-xs font-semibold text-[#f3f1eb] hover:border-[#d4af37]/60 disabled:opacity-50"
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                          <span>Refresh Orders</span>
                        </button>
                      </div>
                    </div>

                    {/* Quick Counters */}
                    <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <div className="rounded-xl border border-white/10 bg-black/45 p-3">
                        <p className="text-[11px] text-[#a8a49c]">Total Orders</p>
                        <p className="font-mono-tabular mt-1 text-xl font-bold text-[#f3f1eb]">
                          {paymentTxs.length}
                        </p>
                      </div>
                      <div className="rounded-xl border border-amber-500/30 bg-amber-950/20 p-3">
                        <p className="text-[11px] text-amber-200">Needs Verification</p>
                        <p className="font-mono-tabular mt-1 text-xl font-bold text-amber-300">
                          {
                            paymentTxs.filter(
                              (t) =>
                                t.status === 'PAYMENT_PROCESSING' ||
                                Boolean(t.escalatedToAdmin) ||
                                (t.status === 'PAYMENT_SUCCESSFUL' && !t.ticketsIssued),
                            ).length
                          }
                        </p>
                      </div>
                      <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3">
                        <p className="text-[11px] text-emerald-200">Paid &amp; Issued</p>
                        <p className="font-mono-tabular mt-1 text-xl font-bold text-emerald-300">
                          {
                            paymentTxs.filter(
                              (t) => t.status === 'PAYMENT_SUCCESSFUL' && t.ticketsIssued,
                            ).length
                          }
                        </p>
                      </div>
                      <div className="rounded-xl border border-sky-500/30 bg-sky-950/20 p-3">
                        <p className="text-[11px] text-sky-200">Refunds</p>
                        <p className="font-mono-tabular mt-1 text-xl font-bold text-sky-300">
                          {paymentTxs.filter((t) => t.status.startsWith('REFUND_')).length}
                        </p>
                      </div>
                    </div>

                    {/* Live PayQ Gateway & Webhook Configuration Status */}
                    {monitoringData?.paymentGateway && (
                      <div
                        className={`mt-5 rounded-xl border p-4 text-xs ${
                          monitoringData.paymentGateway.apiTokenConfigured
                            ? 'border-emerald-500/30 bg-emerald-950/15'
                            : 'border-amber-500/45 bg-amber-950/25'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-semibold text-[#f3f1eb]">
                            Live Server Gateway &amp; Webhook Status ({monitoringData.paymentGateway.mode})
                          </p>
                          <span
                            className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                              monitoringData.paymentGateway.apiTokenConfigured &&
                              monitoringData.paymentGateway.webhookSecretConfigured
                                ? 'border border-emerald-500/40 bg-emerald-950/40 text-emerald-300'
                                : 'border border-amber-500/45 bg-amber-950/40 text-amber-200'
                            }`}
                          >
                            {monitoringData.paymentGateway.apiTokenConfigured &&
                            monitoringData.paymentGateway.webhookSecretConfigured
                              ? 'API & WEBHOOK READY'
                              : monitoringData.paymentGateway.apiTokenConfigured
                                ? 'API READY · WEBHOOK SECRET MISSING'
                                : 'SERVER SECRETS MISSING ON THIS HOST'}
                          </span>
                        </div>
                        <div className="mt-2 grid grid-cols-1 gap-2 text-[11px] text-[#c9c5bc] sm:grid-cols-2">
                          <div>
                            <span className="text-[#8d8980]">PAYMENT_API_TOKEN:</span>{' '}
                            <span className="font-mono-tabular font-semibold text-white">
                              {monitoringData.paymentGateway.apiTokenConfigured
                                ? `Configured (${monitoringData.paymentGateway.apiTokenFingerprint})`
                                : 'Not Set on This Host'}
                            </span>
                          </div>
                          <div>
                            <span className="text-[#8d8980]">PAYMENT_WEBHOOK_SECRET:</span>{' '}
                            <span className="font-mono-tabular font-semibold text-white">
                              {monitoringData.paymentGateway.webhookSecretConfigured
                                ? `Configured (${monitoringData.paymentGateway.webhookSecretFingerprint})`
                                : 'Not Set on This Host'}
                            </span>
                          </div>
                        </div>
                        <p className="mt-2 break-all text-[11px] text-[#a8a49c]">
                          PayQ Webhook URL:{' '}
                          <span className="font-mono text-[#f3d27a]">
                            {clientOrigin
                              ? `${clientOrigin}/api/payments/webhook`
                              : '/api/payments/webhook'}
                          </span>
                        </p>
                        {!monitoringData.paymentGateway.apiTokenConfigured && (
                          <p className="mt-2 text-[11px] text-amber-200">
                            AI Studio Share preview links do not inherit Dev Secrets. To enable
                            payments on a public live URL, publish to Cloud Run and add{' '}
                            <span className="font-mono font-semibold">PAYMENT_API_TOKEN</span> and{' '}
                            <span className="font-mono font-semibold">PAYMENT_WEBHOOK_SECRET</span>{' '}
                            in your deployment Environment Variables / Secrets.
                          </p>
                        )}
                      </div>
                    )}

                    {/* Quick Verified Payment Ticket Recovery */}
                    <form
                      onSubmit={handleAdminRecoverByReference}
                      className="mt-5 rounded-xl border border-emerald-500/30 bg-emerald-950/15 p-4"
                    >
                      <label className="block text-xs font-semibold text-emerald-300">
                        Recover Verified Payment &amp; Complete Pending Ticket Issuance
                      </label>
                      <p className="mt-0.5 text-[11px] text-[#a8a49c]">
                        Enter a verified Transaction Reference / UTR (e.g., 636187521986) or Order
                        ID to idempotently complete ticket generation without re-charging the
                        customer.
                      </p>
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        <input
                          type="text"
                          value={recoverRefInput}
                          onChange={(e) => setRecoverRefInput(e.target.value)}
                          placeholder="Transaction Reference (e.g., 636187521986) or Order ID (ORD_...)"
                          className="min-w-[240px] flex-1 rounded-lg border border-white/15 bg-black/60 px-3 py-2 font-mono text-xs text-[#f3f1eb]"
                        />
                        <button
                          type="submit"
                          disabled={recoverRefBusy}
                          className="gold-cta-btn rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-50"
                        >
                          {recoverRefBusy ? 'Recovering...' : 'Recover & Issue Ticket'}
                        </button>
                      </div>
                    </form>

                    {/* Bank SMS / Statement UTR Matcher */}
                    <div className="mt-5 rounded-xl border border-[#d4af37]/30 bg-black/50 p-4">
                      <label className="block text-xs font-semibold text-[#f3d27a]">
                        Bank SMS / Statement Quick UTR Matcher
                      </label>
                      <p className="mt-0.5 text-[11px] text-[#a8a49c]">
                        Paste UPI credit SMS or bank CSV lines containing 12-digit UTRs. Matched
                        processing/pending orders appear below for 1-click approval &amp; ticket
                        issuance.
                      </p>
                      <textarea
                        rows={3}
                        value={bankSmsText}
                        onChange={(e) => setBankSmsText(e.target.value)}
                        placeholder="e.g., Credited Rs 597.00 via UPI Ref 436182901234 from user@okaxis..."
                        className="mt-2 w-full rounded-lg border border-white/15 bg-black/60 px-3 py-2 font-mono text-xs text-[#f3f1eb]"
                      />
                      {parsedBankEntries.length > 0 && (
                        <div className="mt-3 space-y-2">
                          {parsedBankEntries.map((entry) => {
                            const matchedOrder = paymentTxs.find(
                              (t) => normalizeUtrNumber(t.utrNumber) === entry.utr,
                            );
                            const amtMatchOrders =
                              !matchedOrder && entry.amount !== null
                                ? paymentTxs.filter(
                                    (t) =>
                                      (t.status === 'PAYMENT_PENDING' ||
                                        t.status === 'PAYMENT_PROCESSING') &&
                                      Math.abs(t.amount - entry.amount!) < 0.01,
                                  )
                                : [];

                            return (
                              <div
                                key={entry.utr}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/45 px-3 py-2 text-xs"
                              >
                                <div>
                                  <span className="font-mono-tabular font-bold text-[#f3d27a]">
                                    UTR {entry.utr}
                                  </span>
                                  {entry.amount !== null && (
                                    <span className="ml-2 font-mono-tabular text-emerald-300">
                                      ₹{entry.amount.toFixed(2)}
                                    </span>
                                  )}
                                  <p className="text-[11px] text-[#8d8980]">{entry.rawLine}</p>
                                </div>
                                {matchedOrder ? (
                                  matchedOrder.status === 'PAYMENT_SUCCESSFUL' &&
                                  matchedOrder.ticketsIssued ? (
                                    <span className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-950/40 px-2.5 py-1 text-[11px] text-emerald-300">
                                      <CheckCircle2 className="h-3.5 w-3.5" />
                                      Already Issued ({matchedOrder.orderId})
                                    </span>
                                  ) : matchedOrder.status === 'PAYMENT_SUCCESSFUL' ? (
                                    <button
                                      type="button"
                                      disabled={txBusyId === matchedOrder.orderId}
                                      onClick={() => handleAdminIssueVerifiedOrderTickets(matchedOrder)}
                                      className="gold-cta-btn rounded-lg px-3 py-1.5 text-[11px] font-semibold disabled:opacity-50"
                                    >
                                      Retry Ticket Generation ({matchedOrder.orderId})
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={txBusyId === matchedOrder.orderId}
                                      onClick={() => handleAdminApproveOrder(matchedOrder, entry.utr)}
                                      className="gold-cta-btn rounded-lg px-3 py-1.5 text-[11px] font-semibold disabled:opacity-50"
                                    >
                                      Approve &amp; Issue ({matchedOrder.orderId})
                                    </button>
                                  )
                                ) : amtMatchOrders.length === 1 ? (
                                  <button
                                    type="button"
                                    disabled={txBusyId === amtMatchOrders[0].orderId}
                                    onClick={() =>
                                      handleAdminApproveOrder(amtMatchOrders[0], entry.utr)
                                    }
                                    className="rounded-lg border border-[#d4af37]/50 bg-[#d4af37]/15 px-3 py-1.5 text-[11px] font-semibold text-[#f3d27a]"
                                  >
                                    Match ₹{amtMatchOrders[0].amount} → {amtMatchOrders[0].orderId}
                                  </button>
                                ) : (
                                  <span className="text-[11px] text-[#8d8980]">
                                    {amtMatchOrders.length > 1
                                      ? `${amtMatchOrders.length} open orders share this amount`
                                      : 'No matching UTR in orders'}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Filters & Search */}
                    <div className="mt-5 flex flex-wrap items-center gap-3">
                      <div className="relative flex-1 min-w-[220px]">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8d8980]" />
                        <input
                          type="text"
                          value={txSearch}
                          onChange={(e) => setTxSearch(e.target.value)}
                          placeholder="Search order ID, UTR, participant, or draw..."
                          className="w-full rounded-lg border border-white/15 bg-black/50 py-2 pl-9 pr-3 text-xs text-[#f3f1eb]"
                        />
                      </div>
                      <select
                        value={txStatusFilter}
                        onChange={(e) =>
                          setTxStatusFilter(e.target.value as typeof txStatusFilter)
                        }
                        className="rounded-lg border border-white/15 bg-black/60 px-3 py-2 text-xs text-[#f3f1eb]"
                      >
                        <option value="ALL">All Statuses</option>
                        <option value="NEEDS_ACTION">Needs Admin Action / Escalated</option>
                        <option value="TICKET_RETRY">Ticket Generation Failures / Retry</option>
                        <option value="PAYMENT_PROCESSING">UTR Submitted (Processing)</option>
                        <option value="PAYMENT_PENDING">Awaiting Payment</option>
                        <option value="PAYMENT_SUCCESSFUL">Confirmed Paid</option>
                        <option value="PAYMENT_CANCELLED">Customer Cancelled</option>
                        <option value="PAYMENT_FAILED">Failed / Rejected</option>
                        <option value="REFUNDED">Refunds</option>
                      </select>
                    </div>

                    {/* Orders List */}
                    <div className="mt-4 space-y-3">
                      {filteredPaymentTxs.length === 0 ? (
                        <div className="rounded-xl border border-white/10 bg-black/40 p-6 text-center text-xs text-[#8d8980]">
                          No payment orders match the active filters.
                        </div>
                      ) : (
                        filteredPaymentTxs.map((tx) => {
                          const isBusy = txBusyId === tx.orderId;
                          return (
                            <div
                              key={tx.orderId}
                              className="rounded-xl border border-white/10 bg-black/45 p-4 text-xs"
                            >
                              <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
                                <div className="space-y-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono-tabular font-bold text-[#f3d27a]">
                                      {tx.orderId}
                                    </span>
                                    <span
                                      className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                                        tx.status === 'PAYMENT_SUCCESSFUL'
                                          ? 'border border-emerald-500/40 bg-emerald-950/40 text-emerald-300'
                                          : tx.status === 'PAYMENT_PROCESSING'
                                            ? 'border border-amber-500/40 bg-amber-950/40 text-amber-200'
                                            : tx.status === 'PAYMENT_FAILED'
                                              ? 'border border-red-500/40 bg-red-950/40 text-red-300'
                                              : tx.status === 'PAYMENT_CANCELLED'
                                                ? 'border border-zinc-500/40 bg-zinc-900 text-zinc-200'
                                                : tx.status.startsWith('REFUND_')
                                                  ? 'border border-sky-500/40 bg-sky-950/40 text-sky-300'
                                                  : 'border border-white/15 bg-white/5 text-[#c9c5bc]'
                                      }`}
                                    >
                                      {tx.status}
                                    </span>
                                    {tx.escalatedToAdmin && (
                                      <span className="inline-flex items-center gap-1 rounded border border-red-500/45 bg-red-950/40 px-2 py-0.5 text-[10px] font-bold text-red-200">
                                        <AlertTriangle className="h-3 w-3" />
                                        ESCALATED
                                      </span>
                                    )}
                                    {tx.ticketsIssued ? (
                                      <span className="rounded border border-emerald-500/35 bg-emerald-950/30 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                                        {tx.issuedTicketIds?.length || tx.quantity} Ticket(s) Issued
                                      </span>
                                    ) : (
                                      tx.status === 'PAYMENT_SUCCESSFUL' && (
                                        <span className="rounded border border-amber-500/45 bg-amber-950/40 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                                          {tx.ticketGenerationStatus === 'FAILED_RETRY'
                                            ? 'TICKET GENERATION FAILED · RETRY QUEUE'
                                            : 'PENDING TICKET ISSUANCE'}
                                        </span>
                                      )
                                    )}
                                  </div>
                                  <div className="flex items-center gap-2 text-[#f3f1eb]">
                                    <button
                                      type="button"
                                      onClick={() => openUserDetailByUid(tx.userId, tx.displayName)}
                                      title="Click user photo for full profile & tickets"
                                      className="h-7 w-7 shrink-0 overflow-hidden rounded-full border border-[#d4af37]/50 bg-[#141418] hover:ring-2 hover:ring-[#d4af37]"
                                    >
                                      {userMapByUid.get(tx.userId)?.pub.photoUrl ? (
                                        <img
                                          src={userMapByUid.get(tx.userId)!.pub.photoUrl}
                                          alt={tx.displayName}
                                          className="h-full w-full object-cover"
                                        />
                                      ) : (
                                        <div className="flex h-full w-full items-center justify-center text-[#a8a49c]">
                                          <UserIcon className="h-3.5 w-3.5" />
                                        </div>
                                      )}
                                    </button>
                                    <span>
                                      <strong>{tx.displayName}</strong> · {tx.drawName} ·{' '}
                                      <span className="font-mono-tabular text-[#f3d27a]">
                                        {tx.quantity} ticket{tx.quantity > 1 ? 's' : ''} · ₹{tx.amount}
                                      </span>
                                    </span>
                                  </div>
                                  <p className="font-mono-tabular text-[11px] text-[#a8a49c]">
                                    UTR: {tx.utrNumber || '—'} · Gateway Ref:{' '}
                                    {tx.gatewayPaymentId || tx.gatewayOrderId || '—'} · Mode:{' '}
                                    {tx.gatewayMode || 'DIRECT_UPI'}
                                  </p>
                                  {tx.issuedTicketIds && tx.issuedTicketIds.length > 0 && (
                                    <p className="font-mono-tabular text-[11px] text-emerald-300">
                                      Tickets: {tx.issuedTicketIds.join(', ')}
                                    </p>
                                  )}
                                  {tx.ticketErrorReason && (
                                    <p className="text-[11px] text-amber-300">
                                      Ticket Failure: {tx.ticketErrorReason}
                                    </p>
                                  )}
                                  {tx.failureReason && (
                                    <p className="text-[11px] text-red-300">
                                      Reason: {tx.failureReason}
                                    </p>
                                  )}
                                  {tx.refundId && (
                                    <p className="text-[11px] text-sky-300">
                                      Refund {tx.refundId}: ₹{tx.refundAmount} ({tx.refundStatus})
                                      {tx.refundUtr ? ` · Refund UTR ${tx.refundUtr}` : ''}
                                    </p>
                                  )}
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleAdminReconcileOrder(tx)}
                                    className="rounded-lg border border-white/15 px-3 py-1.5 text-[11px] text-[#c9c5bc] hover:border-[#d4af37] disabled:opacity-50"
                                  >
                                    Sync
                                  </button>

                                  {(tx.status === 'PAYMENT_PENDING' ||
                                    tx.status === 'PAYMENT_PROCESSING') && (
                                    <>
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => handleAdminApproveOrder(tx)}
                                        className="gold-cta-btn rounded-lg px-3 py-1.5 text-[11px] font-semibold disabled:opacity-50"
                                      >
                                        Approve &amp; Issue
                                      </button>
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => handleAdminRejectOrder(tx)}
                                        className="rounded-lg border border-red-500/40 bg-red-950/35 px-3 py-1.5 text-[11px] font-semibold text-red-200 disabled:opacity-50"
                                      >
                                        Reject
                                      </button>
                                    </>
                                  )}

                                  {!tx.ticketsIssued &&
                                    (tx.status === 'PAYMENT_SUCCESSFUL' ||
                                      (tx.status === 'PAYMENT_FAILED' &&
                                        (tx.failureReason || '')
                                          .toLowerCase()
                                          .includes('expired'))) && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => handleAdminIssueVerifiedOrderTickets(tx)}
                                        className="gold-cta-btn rounded-lg px-3 py-1.5 text-[11px] font-semibold disabled:opacity-50"
                                      >
                                        {tx.status === 'PAYMENT_SUCCESSFUL'
                                          ? 'Retry Ticket Generation'
                                          : 'Verify PayQ & Issue'}
                                      </button>
                                    )}

                                  {(tx.status === 'PAYMENT_SUCCESSFUL' ||
                                    tx.status === 'REFUND_INITIATED') && (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => {
                                        setRefundTargetTx(tx);
                                        setRefundAmountInput(String(tx.amount));
                                        setRefundReasonInput(
                                          tx.ticketsIssued
                                            ? 'Customer refund / draw adjustment'
                                            : 'Unable to issue ticket slots (draw full/closed)',
                                        );
                                        setRefundUtrInput('');
                                      }}
                                      className="inline-flex items-center gap-1 rounded-lg border border-sky-500/45 bg-sky-950/35 px-3 py-1.5 text-[11px] font-semibold text-sky-200 disabled:opacity-50"
                                    >
                                      <RotateCcw className="h-3 w-3" />
                                      <span>Refund</span>
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                </section>
              )}
            </div>
          </div>
        )}
      </main>

      {/* Shared Full User Details Modal (Accessible from any Admin section) */}
      {selectedUserDetail && (() => {
        const userTickets = ticketsList.filter(
          (t) => t.userId === selectedUserDetail.pub.uid,
        );
        const drawGroupMap = new Map<
          string,
          { drawId: string; drawName: string; tickets: TicketRecord[] }
        >();
        let totalTicketSpend = 0;
        for (const t of userTickets) {
          totalTicketSpend += Number(t.ticketPrice ?? t.amount ?? 0);
          const existingGroup = drawGroupMap.get(t.drawId);
          if (existingGroup) {
            existingGroup.tickets.push(t);
          } else {
            drawGroupMap.set(t.drawId, {
              drawId: t.drawId,
              drawName: t.drawName,
              tickets: [t],
            });
          }
        }
        const drawGroups = Array.from(drawGroupMap.values());

        return (
          <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/80 p-2.5 backdrop-blur-md sm:items-center sm:p-4">
            <div className="gold-border-surface relative my-auto max-h-[92dvh] w-full max-w-2xl overflow-y-auto overscroll-contain rounded-2xl p-5 shadow-2xl sm:p-6">
              <button
                type="button"
                onClick={() => setSelectedUserDetail(null)}
                aria-label="Close user details"
                className="absolute right-3.5 top-3.5 flex h-10 w-10 items-center justify-center rounded-lg text-[#a8a49c] hover:bg-white/5 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>

              <div className="flex items-center gap-4 border-b border-white/10 pb-4">
                <div className="h-16 w-16 shrink-0 overflow-hidden rounded-full border-2 border-[#d4af37]/70 bg-[#141418]">
                  {selectedUserDetail.pub.photoUrl ? (
                    <img
                      src={selectedUserDetail.pub.photoUrl}
                      alt={selectedUserDetail.pub.displayName}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-[#a8a49c]">
                      <UserIcon className="h-7 w-7" />
                    </div>
                  )}
                </div>
                <div>
                  <h3 className="font-display text-xl font-bold text-[#f3f1eb]">
                    {selectedUserDetail.priv?.fullName || selectedUserDetail.pub.displayName}
                  </h3>
                  <p className="text-xs text-[#f3d27a]">
                    Display: {selectedUserDetail.pub.displayName} · Role:{' '}
                    {selectedUserDetail.pub.role}
                  </p>
                  <p className="font-mono-tabular text-[11px] text-[#8d8980]">
                    UID: {selectedUserDetail.pub.uid}
                  </p>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                <div className="rounded-lg border border-white/10 bg-black/45 p-3">
                  <p className="text-[#8d8980]">Email Address</p>
                  <p className="mt-0.5 break-all font-medium text-[#f3f1eb]">
                    {selectedUserDetail.priv?.email || 'Not stored'}
                  </p>
                </div>
                <div className="rounded-lg border border-white/10 bg-black/45 p-3">
                  <p className="text-[#8d8980]">Mobile Number</p>
                  <p className="mt-0.5 font-medium text-[#f3f1eb]">
                    {selectedUserDetail.priv?.mobileNumber || 'Not provided'}
                  </p>
                </div>
                <div className="rounded-lg border border-white/10 bg-black/45 p-3">
                  <p className="text-[#8d8980]">Date of Birth &amp; 18+ Status</p>
                  <p className="mt-0.5 font-medium text-[#f3f1eb]">
                    {selectedUserDetail.priv?.dateOfBirth || 'Pending'} (
                    {selectedUserDetail.pub.isAdultConfirmed ? '18+ Confirmed' : 'Unconfirmed'})
                  </p>
                </div>
                <div className="rounded-lg border border-white/10 bg-black/45 p-3">
                  <p className="text-[#8d8980]">Location (State / City)</p>
                  <p className="mt-0.5 font-medium text-[#f3f1eb]">
                    {[selectedUserDetail.priv?.city, selectedUserDetail.priv?.state]
                      .filter(Boolean)
                      .join(', ') || 'Not provided'}
                  </p>
                </div>
                <div className="rounded-lg border border-white/10 bg-black/45 p-3">
                  <p className="text-[#8d8980]">Verification Status</p>
                  <p className="mt-0.5 font-semibold text-emerald-300">
                    {selectedUserDetail.pub.verifiedStatus}
                  </p>
                </div>
                <div className="rounded-lg border border-white/10 bg-black/45 p-3">
                  <p className="text-[#8d8980]">Account Status</p>
                  <p className="mt-0.5 font-semibold text-[#f3d27a]">
                    {selectedUserDetail.pub.accountStatus}
                  </p>
                </div>
                <div className="rounded-lg border border-white/10 bg-black/45 p-3 sm:col-span-2">
                  <p className="text-[#8d8980]">Terms &amp; Conditions</p>
                  <p className="mt-0.5 font-semibold text-[#f3f1eb]">
                    {selectedUserDetail.priv?.termsAccepted ? 'Accepted & Confirmed' : 'Pending'}
                  </p>
                </div>
              </div>

              {/* Network & IP Details */}
              <div className="mt-4 rounded-xl border border-white/15 bg-black/50 p-4">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[#e6c25a]">
                  Network &amp; IP Address Details
                </h4>
                <div className="mt-3 grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
                  <div>
                    <span className="text-[#8d8980]">Last Login / Active IP: </span>
                    <span className="font-mono-tabular font-semibold text-[#f3d27a]">
                      {selectedUserDetail.priv?.lastLoginIp || 'Not recorded'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#8d8980]">Signup IP: </span>
                    <span className="font-mono-tabular font-medium text-[#f3f1eb]">
                      {selectedUserDetail.priv?.signupIp || 'Not recorded'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#8d8980]">Bank Update IP: </span>
                    <span className="font-mono-tabular font-medium text-[#f3f1eb]">
                      {selectedUserDetail.priv?.bankUpdatedIp || 'Not updated'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#8d8980]">Two-Factor Auth: </span>
                    <span className="font-medium text-[#f3f1eb]">
                      {selectedUserDetail.priv?.twoFactorEnabled ? 'Enabled' : 'Standard'}
                    </span>
                  </div>
                </div>
              </div>

              <div className="mt-4 rounded-xl border border-[#d4af37]/30 bg-black/50 p-4">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[#e6c25a]">
                  Bank Account Details
                </h4>
                <div className="mt-3 grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
                  <div>
                    <span className="text-[#8d8980]">Holder Name: </span>
                    <span className="font-medium text-[#f3f1eb]">
                      {selectedUserDetail.priv?.bankHolderName || 'Not provided'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#8d8980]">CIF Number: </span>
                    <span className="font-mono-tabular font-medium text-[#f3f1eb]">
                      {selectedUserDetail.priv?.bankCifNumber || 'Not provided'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#8d8980]">Account Number: </span>
                    <span className="font-mono-tabular font-medium text-[#f3d27a]">
                      {selectedUserDetail.priv?.bankAccountNumber || 'Not provided'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#8d8980]">IFSC Code: </span>
                    <span className="font-mono-tabular font-medium text-[#f3f1eb]">
                      {selectedUserDetail.priv?.bankIfscCode || 'Not provided'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#8d8980]">Bank Name: </span>
                    <span className="font-medium text-[#f3f1eb]">
                      {selectedUserDetail.priv?.bankName || 'Not provided'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#8d8980]">Branch: </span>
                    <span className="font-medium text-[#f3f1eb]">
                      {selectedUserDetail.priv?.bankBranch || 'Not provided'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Ticket Summary + Draw-by-Draw Ticket Numbers */}
              <div className="mt-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-[#e6c25a]">
                    Tickets &amp; Draw Holdings
                  </h4>
                  <span className="font-mono-tabular text-[11px] text-[#c9c5bc]">
                    {userTickets.length} Ticket{userTickets.length === 1 ? '' : 's'} across{' '}
                    {drawGroups.length} Draw{drawGroups.length === 1 ? '' : 's'}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2.5 text-center text-xs">
                  <div className="rounded-lg border border-white/10 bg-black/50 p-2.5">
                    <p className="text-[10px] text-[#8d8980]">Total Tickets</p>
                    <p className="font-mono-tabular mt-0.5 text-lg font-bold text-[#f3d27a]">
                      {userTickets.length}
                    </p>
                  </div>
                  <div className="rounded-lg border border-white/10 bg-black/50 p-2.5">
                    <p className="text-[10px] text-[#8d8980]">Draws Joined</p>
                    <p className="font-mono-tabular mt-0.5 text-lg font-bold text-[#f3f1eb]">
                      {drawGroups.length}
                    </p>
                  </div>
                  <div className="rounded-lg border border-white/10 bg-black/50 p-2.5">
                    <p className="text-[10px] text-[#8d8980]">Total Value</p>
                    <p className="font-mono-tabular mt-0.5 text-lg font-bold text-emerald-300">
                      ₹{totalTicketSpend.toLocaleString('en-IN')}
                    </p>
                  </div>
                </div>

                {drawGroups.length === 0 ? (
                  <p className="rounded-lg border border-white/10 bg-black/40 p-4 text-center text-xs text-[#a8a49c]">
                    No approved tickets issued for this user yet.
                  </p>
                ) : (
                  <>
                    <div className="space-y-2.5">
                      {drawGroups.map((g) => (
                        <div
                          key={g.drawId}
                          className="rounded-xl border border-[#d4af37]/30 bg-black/50 p-3.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <p className="font-semibold text-[#f3f1eb]">{g.drawName}</p>
                              <p className="font-mono-tabular text-[10px] text-[#8d8980]">
                                {g.drawId}
                              </p>
                            </div>
                            <span className="font-mono-tabular rounded border border-[#d4af37]/45 bg-[#d4af37]/15 px-2.5 py-0.5 text-[11px] font-bold text-[#f3d27a]">
                              {g.tickets.length} Ticket{g.tickets.length > 1 ? 's' : ''}
                            </span>
                          </div>
                          <div className="mt-2.5 flex flex-wrap gap-1.5">
                            {g.tickets.map((t) => (
                              <span
                                key={t.ticketId}
                                className="font-mono-tabular rounded-md border border-emerald-500/35 bg-emerald-950/35 px-2 py-1 text-[11px] font-semibold text-emerald-200"
                              >
                                {t.ticketNumber || t.ticketId}
                              </span>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="max-h-48 space-y-2 overflow-y-auto pt-1">
                      {userTickets.map((t) => (
                        <div
                          key={t.ticketId}
                          className="flex items-center justify-between rounded-lg border border-white/10 bg-black/50 px-3 py-2 text-xs"
                        >
                          <div>
                            <p className="font-mono-tabular font-semibold text-[#f3d27a]">
                              {t.ticketNumber || t.ticketId}
                            </p>
                            <p className="text-[#c9c5bc]">
                              {t.drawName}
                              {t.utrNumber || t.orderId ? ` · Ref: ${t.utrNumber || t.orderId}` : ''}
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="font-mono-tabular text-emerald-300">
                              {formatTicketPrice(t.ticketPrice, t.currency)}
                            </p>
                            <p className="text-[11px] text-[#8d8980]">
                              {t.ticketStatus} · {t.resultStatus}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Gift Free Ticket Modal */}
      {giftModalOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/80 p-3 backdrop-blur-md sm:items-center sm:p-4">
          <div className="gold-border-surface relative my-auto max-h-[92dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-2xl p-5 shadow-2xl sm:p-6">
            <button
              type="button"
              disabled={giftBusy}
              onClick={() => setGiftModalOpen(false)}
              aria-label="Close gift ticket modal"
              className="absolute right-3.5 top-3.5 flex h-10 w-10 items-center justify-center rounded-lg text-[#a8a49c] hover:bg-white/5 hover:text-white disabled:opacity-40"
            >
              <X className="h-5 w-5" />
            </button>

            <div className="flex items-center gap-3 pr-9">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/45 bg-emerald-950/50">
                <Gift className="h-5 w-5 text-emerald-300" />
              </div>
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                  Admin Complimentary Issue
                </p>
                <h3 className="font-display text-lg font-bold text-[#f3f1eb]">
                  Gift Free Ticket to User
                </h3>
              </div>
            </div>

            {(() => {
              const q = giftUserSearch.trim().toLowerCase();
              const candidateUsers = usersList.filter((u) => {
                if (!q) return true;
                return (
                  u.pub.displayName.toLowerCase().includes(q) ||
                  u.pub.uid.toLowerCase().includes(q) ||
                  (u.priv?.fullName || '').toLowerCase().includes(q) ||
                  (u.priv?.email || '').toLowerCase().includes(q)
                );
              });
              const selectedUser = usersList.find((u) => u.pub.uid === giftTargetUid);
              const selectedDraw = draws.find((d) => d.drawId === giftDrawId);
              const userTicketsInDraw = ticketsList.filter(
                (t) => t.userId === giftTargetUid && t.drawId === giftDrawId,
              ).length;
              const userCapRemaining = Math.max(0, 10 - userTicketsInDraw);
              const drawCapRemaining = selectedDraw
                ? Math.max(0, selectedDraw.maxEntries - selectedDraw.currentEntries)
                : 0;
              const maxCanGift =
                selectedDraw && selectedDraw.status !== 'COMPLETED' ? userCapRemaining : 0;

              return (
                <form onSubmit={handleGiftFreeTicketSubmit} className="mt-5 space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-[#c9c5bc]">
                      Search &amp; Select User
                    </label>
                    <input
                      type="text"
                      value={giftUserSearch}
                      onChange={(e) => {
                        const nextSearch = e.target.value;
                        setGiftUserSearch(nextSearch);
                        const nextQ = nextSearch.trim().toLowerCase();
                        const nextMatches = usersList.filter((u) => {
                          if (!nextQ) return true;
                          return (
                            u.pub.displayName.toLowerCase().includes(nextQ) ||
                            u.pub.uid.toLowerCase().includes(nextQ) ||
                            (u.priv?.fullName || '').toLowerCase().includes(nextQ) ||
                            (u.priv?.email || '').toLowerCase().includes(nextQ)
                          );
                        });
                        if (
                          nextMatches.length > 0 &&
                          !nextMatches.some((u) => u.pub.uid === giftTargetUid)
                        ) {
                          setGiftTargetUid(nextMatches[0].pub.uid);
                        }
                      }}
                      placeholder="Filter by name, email, or UID..."
                      className="mt-1.5 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs text-[#f3f1eb]"
                    />
                    <select
                      value={giftTargetUid}
                      onChange={(e) => setGiftTargetUid(e.target.value)}
                      className="mt-2 w-full rounded-lg border border-white/15 bg-black/60 px-3 py-2.5 text-xs text-[#f3f1eb]"
                      required
                    >
                      {candidateUsers.length === 0 ? (
                        <option value="">No matching users found</option>
                      ) : (
                        candidateUsers.map((u) => (
                          <option key={u.pub.uid} value={u.pub.uid}>
                            {u.priv?.fullName || u.pub.displayName} ({u.priv?.email || u.pub.uid})
                          </option>
                        ))
                      )}
                    </select>
                    {selectedUser && (
                      <p className="mt-1 text-[11px] text-[#a8a49c]">
                        Recipient:{' '}
                        <span className="text-[#f3d27a]">
                          {selectedUser.priv?.fullName || selectedUser.pub.displayName}
                        </span>{' '}
                        · Status: {selectedUser.pub.verifiedStatus}
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-[#c9c5bc]">
                      Select Draw (Any Open / Upcoming / Draft / Locked Draw)
                    </label>
                    <select
                      value={giftDrawId}
                      onChange={(e) => setGiftDrawId(e.target.value)}
                      className="mt-1.5 w-full rounded-lg border border-white/15 bg-black/60 px-3 py-2.5 text-xs text-[#f3f1eb]"
                      required
                    >
                      {draws.map((d) => (
                        <option key={d.drawId} value={d.drawId}>
                          {d.name} ({d.status} · {d.currentEntries}/{d.maxEntries} sold)
                        </option>
                      ))}
                    </select>
                    {selectedDraw && (
                      <p className="mt-1 text-[11px] text-[#a8a49c]">
                        User holds{' '}
                        <span className="font-mono-tabular font-semibold text-[#f3d27a]">
                          {userTicketsInDraw} / 10
                        </span>{' '}
                        tickets in this draw · Draw slots left:{' '}
                        <span className="font-mono-tabular font-semibold text-emerald-300">
                          {drawCapRemaining}
                        </span>
                      </p>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-medium text-[#c9c5bc]">
                        Free Ticket Quantity (1–10)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={Math.max(1, maxCanGift || 10)}
                        value={giftQuantity}
                        onChange={(e) =>
                          setGiftQuantity(Math.max(1, Math.min(10, Number(e.target.value) || 1)))
                        }
                        className="mt-1.5 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm text-[#f3f1eb]"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#c9c5bc]">
                        Gift Price
                      </label>
                      <div className="mt-1.5 flex h-[38px] items-center rounded-lg border border-emerald-500/35 bg-emerald-950/30 px-3 text-xs font-semibold text-emerald-200">
                        ₹0 · FREE (Admin Gift)
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-[#c9c5bc]">
                      Optional Gift Note / Reason
                    </label>
                    <input
                      type="text"
                      value={giftNote}
                      onChange={(e) => setGiftNote(e.target.value)}
                      maxLength={200}
                      placeholder="e.g., VIP Giveaway, Loyalty Reward, Support Compensation"
                      className="mt-1.5 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs text-[#f3f1eb]"
                    />
                  </div>

                  {selectedDraw && selectedDraw.status === 'COMPLETED' && (
                    <div className="rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs text-red-200">
                      This draw is <strong>COMPLETED</strong> and winners are already finalized.
                      Select any Draft, Upcoming, Active, Locked, or Result Pending draw.
                    </div>
                  )}

                  {selectedDraw &&
                    selectedDraw.status !== 'COMPLETED' &&
                    selectedDraw.status !== 'ACTIVE' && (
                      <div className="rounded-lg border border-emerald-500/35 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200">
                        Gifting into <strong>{selectedDraw.status}</strong> draw is enabled — tickets
                        will immediately appear in the recipient&apos;s My Tickets section.
                      </div>
                    )}

                  {selectedDraw && selectedDraw.status !== 'COMPLETED' && userCapRemaining <= 0 && (
                    <div className="rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs text-red-200">
                      This user already holds the maximum 10 tickets in this draw.
                    </div>
                  )}

                  <div className="flex flex-wrap justify-end gap-2 pt-2">
                    <button
                      type="button"
                      disabled={giftBusy}
                      onClick={() => setGiftModalOpen(false)}
                      className="rounded-xl border border-white/15 px-4 py-2 text-xs text-[#c9c5bc] hover:text-white"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={
                        giftBusy ||
                        !giftTargetUid ||
                        !giftDrawId ||
                        maxCanGift <= 0 ||
                        giftQuantity > maxCanGift
                      }
                      className="gold-cta-btn inline-flex items-center gap-1.5 rounded-xl px-5 py-2 text-xs font-semibold disabled:opacity-50"
                    >
                      <Gift className="h-3.5 w-3.5" />
                      <span>
                        {giftBusy
                          ? 'Gifting Ticket(s)...'
                          : `Gift ${giftQuantity} Free Ticket${giftQuantity > 1 ? 's' : ''}`}
                      </span>
                    </button>
                  </div>
                </form>
              );
            })()}
          </div>
        </div>
      )}

      {/* Refund Order Modal */}
      {refundTargetTx && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-md">
          <div className="gold-border-surface relative w-full max-w-md rounded-2xl p-6 shadow-2xl">
            <button
              type="button"
              disabled={refundBusy}
              onClick={() => setRefundTargetTx(null)}
              aria-label="Close refund modal"
              className="absolute right-3.5 top-3.5 flex h-9 w-9 items-center justify-center rounded-lg text-[#a8a49c] hover:bg-white/5 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
            <h3 className="font-display text-lg font-bold text-[#f3f1eb]">
              Process Refund · {refundTargetTx.orderId}
            </h3>
            <p className="mt-1 text-xs text-[#a8a49c]">
              Participant: {refundTargetTx.displayName} · Paid ₹{refundTargetTx.amount} (
              {refundTargetTx.quantity} ticket{refundTargetTx.quantity > 1 ? 's' : ''})
            </p>
            <form onSubmit={handleAdminSubmitRefund} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs text-[#c9c5bc]">
                  Refund Amount ({refundTargetTx.currency})
                </label>
                <input
                  type="number"
                  step="0.01"
                  min={1}
                  max={refundTargetTx.amount}
                  required
                  value={refundAmountInput}
                  onChange={(e) => setRefundAmountInput(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-sm text-[#f3f1eb]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#c9c5bc]">Refund Reason</label>
                <input
                  type="text"
                  required
                  maxLength={200}
                  value={refundReasonInput}
                  onChange={(e) => setRefundReasonInput(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs text-[#f3f1eb]"
                />
              </div>
              <div>
                <label className="block text-xs text-[#c9c5bc]">
                  Manual Bank / UPI Refund UTR (Optional if settling directly)
                </label>
                <input
                  type="text"
                  maxLength={64}
                  value={refundUtrInput}
                  onChange={(e) => setRefundUtrInput(e.target.value)}
                  placeholder="Enter bank refund UTR to mark REFUND_COMPLETED"
                  className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs text-[#f3f1eb]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={refundBusy}
                  onClick={() => setRefundTargetTx(null)}
                  className="rounded-xl border border-white/15 px-4 py-2 text-xs text-[#c9c5bc]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={refundBusy}
                  className="gold-cta-btn rounded-xl px-5 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  {refundBusy ? 'Processing...' : 'Submit Refund'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <SiteFooter />
    </>
  );
}
