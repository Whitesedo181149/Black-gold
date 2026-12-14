'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Award,
  BadgeCheck,
  Bell,
  Camera,
  Database,
  Download,
  Eye,
  EyeOff,
  FileEdit,
  Globe,
  Image as ImageIcon,
  KeyRound,
  LayoutDashboard,
  Lock,
  MailCheck,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Ticket,
  Trash2,
  Trophy,
  User as UserIcon,
  Users,
  X,
} from 'lucide-react';
import { usePlatform } from '@/components/PlatformProvider';
import { SiteHeader } from '@/components/SiteHeader';
import { SiteFooter } from '@/components/SiteFooter';
import { AuthModal } from '@/components/AuthModal';
import {
  adminBroadcastNotification,
  adminDeleteWinner,
  adminFetchAllTickets,
  adminFetchAllUsers,
  adminFetchDrawTickets,
  adminFetchLogsAndSupport,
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
import { formatFirebaseAuthError } from '@/lib/firebase';
import type {
  AdminLog,
  AdminUserRecord,
  DemonstrationDraw,
  DemonstrationWinner,
  SupportRequest,
  TicketRecord,
  UserPrivateProfile,
  UserPublic,
  WebsiteSettings,
} from '@/lib/types';

type AdminModule =
  | 'overview'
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
  | 'database';

const ADMIN_NAV: Array<{
  id: AdminModule;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'overview', label: 'A. Overview', icon: LayoutDashboard },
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
];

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

  // Admin datasets
  const [usersList, setUsersList] = useState<
    Array<{ pub: UserPublic; priv?: UserPrivateProfile }>
  >([]);
  const [ticketsList, setTicketsList] = useState<TicketRecord[]>([]);
  const [logs, setLogs] = useState<AdminLog[]>([]);
  const [supportList, setSupportList] = useState<SupportRequest[]>([]);
  const [adminsList, setAdminsList] = useState<AdminUserRecord[]>([]);
  const [selectedUserDetail, setSelectedUserDetail] = useState<{
    pub: UserPublic;
    priv?: UserPrivateProfile;
  } | null>(null);

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Search/Filters
  const [userSearch, setUserSearch] = useState('');
  const [ticketSearch, setTicketSearch] = useState('');
  const [ticketDrawFilter, setTicketDrawFilter] = useState('ALL');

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

  // Admin role draft
  const [newAdminUid, setNewAdminUid] = useState('');
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminRole, setNewAdminRole] = useState<AdminUserRecord['role']>('MODERATOR');

  useEffect(() => {
    fetch('/api/admin/passcode')
      .then((r) => r.json())
      .then((d) =>
        setPasscodeStatus({
          loaded: true,
          configured: Boolean(d.configured),
          mode: d.mode || 'unclaimed',
        }),
      )
      .catch(() => setPasscodeStatus({ loaded: true, configured: false, mode: 'unclaimed' }));
  }, []);

  const loadAdminDatasets = useCallback(async () => {
    if (!user || !isAdmin) return;
    setBusy(true);
    try {
      const [u, t, extra] = await Promise.all([
        adminFetchAllUsers(),
        adminFetchAllTickets(),
        adminFetchLogsAndSupport(),
      ]);
      setUsersList(u);
      setTicketsList(t);
      setLogs(extra.logs);
      setSupportList(extra.supportRequests);
      setAdminsList(extra.admins);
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
    ])
      .then(([u, t, extra]) => {
        if (cancelled) return;
        setUsersList(u);
        setTicketsList(t);
        setLogs(extra.logs);
        setSupportList(extra.supportRequests);
        setAdminsList(extra.admins);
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

  const handlePasscodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setPasscodeError('');
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/admin/passcode', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: passcodeStatus.configured ? 'verify' : 'claim',
          passcode: passcodeInput,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Passcode verification failed.');
      }
      setPasscodeStatus((prev) => ({ ...prev, configured: true, mode: data.mode || prev.mode }));
      setPasscodeUnlocked(true);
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
        text: 'Website CMS & Settings published live to public site.',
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
    setAdminLoginBusy(true);
    setAdminLoginErr('');
    setAdminLoginInfo('');
    try {
      const signedIn = await handleEmailSignIn(adminLoginEmail, adminLoginPassword);
      if (!signedIn.emailVerified) {
        setAdminLoginErr(
          `Your admin email (${signedIn.email}) is not verified yet. Check your inbox and verify first.`,
        );
      }
    } catch (err) {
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
      const compressed = await compressImageFile(file, 640, 0.8, 175000);
      setDrawForm((prev) => ({ ...prev, prizeImageUrl: compressed }));
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to compress prize image.',
      });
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

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return usersList;
    return usersList.filter(
      ({ pub, priv }) =>
        pub.displayName.toLowerCase().includes(q) ||
        pub.uid.toLowerCase().includes(q) ||
        (priv?.email || '').toLowerCase().includes(q),
    );
  }, [usersList, userSearch]);

  const filteredTickets = useMemo(() => {
    const q = ticketSearch.trim().toLowerCase();
    return ticketsList.filter((t) => {
      if (ticketDrawFilter !== 'ALL' && t.drawId !== ticketDrawFilter) return false;
      if (!q) return true;
      return (
        t.ticketId.toLowerCase().includes(q) ||
        t.userId.toLowerCase().includes(q) ||
        t.drawId.toLowerCase().includes(q)
      );
    });
  }, [ticketsList, ticketSearch, ticketDrawFilter]);

  const overviewStats = useMemo(() => {
    const verifiedCount = usersList.filter((u) => u.pub.verifiedStatus === 'VERIFIED').length;
    const activeUsersCount = usersList.filter((u) => u.pub.accountStatus === 'ACTIVE').length;
    const activeDraws = draws.filter((d) => d.status === 'ACTIVE').length;
    const completedDraws = draws.filter((d) => d.status === 'COMPLETED').length;
    return {
      totalUsers: usersList.length,
      verifiedCount,
      activeUsersCount,
      totalTickets: ticketsList.length,
      activeDraws,
      completedDraws,
    };
  }, [usersList, ticketsList, draws]);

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
          <div className="gold-border-surface mx-auto max-w-md rounded-2xl p-8">
            <div className="text-center">
              <Lock className="mx-auto h-10 w-10 text-[#d4af37]" />
              <h1 className="font-display mt-4 text-2xl font-bold text-[#f3f1eb]">
                Super Admin Login
              </h1>
              <p className="mt-2 text-xs text-[#a8a49c]">
                Enter your authorized Administrator Gmail and Password to access the BLACK GOLD
                Admin Panel.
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
                  placeholder="admin@gmail.com"
                  className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-sm text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none"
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
                      if (!adminLoginEmail.trim()) {
                        setAdminLoginErr('Enter your admin email first to send a password reset link.');
                        return;
                      }
                      try {
                        await handleForgotPassword(adminLoginEmail);
                        setAdminLoginErr('');
                        setAdminLoginInfo(`Password reset link sent to ${adminLoginEmail.trim()}.`);
                      } catch (err) {
                        setAdminLoginErr(formatFirebaseAuthError(err));
                      }
                    }}
                    className="text-xs font-medium text-[#f3d27a] hover:underline"
                  >
                    Forgot Password?
                  </button>
                </div>
                <div className="relative mt-1">
                  <input
                    type={showAdminPw ? 'text' : 'password'}
                    required
                    value={adminLoginPassword}
                    onChange={(e) => setAdminLoginPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-lg border border-white/15 bg-black/50 py-2.5 pl-3.5 pr-10 text-sm text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAdminPw((p) => !p)}
                    aria-label={showAdminPw ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-[#a8a49c] hover:text-[#f3d27a]"
                  >
                    {showAdminPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <button
                type="submit"
                disabled={adminLoginBusy}
                className="gold-cta-btn w-full rounded-xl px-5 py-3 text-sm font-semibold disabled:opacity-60"
              >
                {adminLoginBusy ? 'Signing In...' : 'Sign In to Admin Panel'}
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
              className="w-full rounded-xl border border-[#d4af37]/40 bg-black/40 px-5 py-2.5 text-xs font-semibold text-[#f3f1eb] hover:border-[#d4af37] hover:text-[#f3d27a]"
            >
              Sign In with Authorized Google Account
            </button>
          </div>
        ) : !isAdmin ? (
          <div className="gold-border-surface mx-auto max-w-lg rounded-2xl p-8 text-center">
            <ShieldAlert className="mx-auto h-10 w-10 text-red-400" />
            <h1 className="font-display mt-4 text-2xl font-bold text-[#f3f1eb]">
              Restricted Access
            </h1>
            <p className="mt-2 text-xs text-[#a8a49c]">
              Your account ({user.email}) does not hold Super Admin or Moderator privileges.
            </p>
          </div>
        ) : !passcodeUnlocked ? (
          <div className="gold-border-surface mx-auto max-w-md rounded-2xl p-8">
            <div className="flex items-center gap-3">
              <KeyRound className="h-6 w-6 text-[#d4af37]" />
              <div>
                <h1 className="font-display text-xl font-bold text-[#f3f1eb]">
                  {passcodeStatus.configured
                    ? 'Admin Two-Factor Passcode'
                    : 'First-Run Admin Setup'}
                </h1>
                <p className="text-xs text-[#a8a49c]">
                  {passcodeStatus.configured
                    ? 'Enter your Super Admin passcode to unlock administrative controls.'
                    : 'Set your initial Super Admin passcode (hashed on the server) to lock this panel.'}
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
                    passcodeStatus.configured
                      ? 'Enter admin passcode'
                      : 'Create admin passcode (min 4 chars)'
                  }
                  className="w-full rounded-lg border border-white/15 bg-black/50 py-2.5 pl-4 pr-10 text-sm text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPasscode((p) => !p)}
                  aria-label={showPasscode ? 'Hide passcode' : 'Show passcode'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-[#a8a49c] hover:text-[#f3d27a]"
                >
                  {showPasscode ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <button
                type="submit"
                className="gold-cta-btn w-full rounded-xl px-5 py-2.5 text-sm font-semibold"
              >
                {passcodeStatus.configured ? 'Unlock Super Admin Panel' : 'Claim & Unlock'}
              </button>
            </form>
          </div>
        ) : (
          <div className="flex flex-col gap-6 lg:flex-row">
            {/* Admin Sidebar */}
            <aside className="gold-border-surface w-full shrink-0 rounded-2xl p-4 lg:w-64 lg:self-start">
              <div className="border-b border-white/10 pb-3">
                <p className="font-display text-sm font-bold text-[#f3d27a]">SUPER ADMIN PANEL</p>
                <p className="truncate text-xs text-[#a8a49c]">{user.email}</p>
              </div>

              <nav className="mt-3 grid grid-cols-2 gap-1 sm:grid-cols-3 lg:grid-cols-1">
                {ADMIN_NAV.map((item) => {
                  const Icon = item.icon;
                  const active = activeModule === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveModule(item.id)}
                      className={`flex items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium transition-colors ${
                        active
                          ? 'border border-[#d4af37]/40 bg-[#d4af37]/15 text-[#f3d27a]'
                          : 'text-[#c9c5bc] hover:bg-white/5 hover:text-white'
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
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

                  <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
                    <div className="gold-border-surface rounded-xl p-5">
                      <p className="text-xs text-[#a8a49c]">Total Registered Users</p>
                      <p className="font-mono-tabular mt-1.5 text-2xl font-bold">
                        {overviewStats.totalUsers}
                      </p>
                    </div>
                    <div className="gold-border-surface rounded-xl p-5">
                      <p className="text-xs text-[#a8a49c]">Verified Users</p>
                      <p className="font-mono-tabular mt-1.5 text-2xl font-bold text-[#f3d27a]">
                        {overviewStats.verifiedCount}
                      </p>
                    </div>
                    <div className="gold-border-surface rounded-xl p-5">
                      <p className="text-xs text-[#a8a49c]">Active Accounts</p>
                      <p className="font-mono-tabular mt-1.5 text-2xl font-bold">
                        {overviewStats.activeUsersCount}
                      </p>
                    </div>
                    <div className="gold-border-surface rounded-xl p-5">
                      <p className="text-xs text-[#a8a49c]">Total Simulated Tickets</p>
                      <p className="font-mono-tabular mt-1.5 text-2xl font-bold">
                        {overviewStats.totalTickets}
                      </p>
                    </div>
                    <div className="gold-border-surface rounded-xl p-5">
                      <p className="text-xs text-[#a8a49c]">Active Demonstration Draws</p>
                      <p className="font-mono-tabular mt-1.5 text-2xl font-bold text-[#f3d27a]">
                        {overviewStats.activeDraws}
                      </p>
                    </div>
                    <div className="gold-border-surface rounded-xl p-5">
                      <p className="text-xs text-[#a8a49c]">Completed Demonstrations</p>
                      <p className="font-mono-tabular mt-1.5 text-2xl font-bold">
                        {overviewStats.completedDraws}
                      </p>
                    </div>
                  </div>
                </section>
              )}

              {/* B. USER MANAGEMENT + FULL USER DETAILS MODAL */}
              {activeModule === 'users' && (
                <section className="gold-border-surface rounded-2xl p-6">
                  <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                    <h2 className="font-display text-xl font-bold">User Management</h2>
                    <div className="relative w-full sm:w-72">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#a8a49c]" />
                      <input
                        type="text"
                        value={userSearch}
                        onChange={(e) => setUserSearch(e.target.value)}
                        placeholder="Search user name, UID, or email..."
                        className="w-full rounded-lg border border-white/15 bg-black/50 py-2 pl-8 pr-3 text-xs text-[#f3f1eb]"
                      />
                    </div>
                  </div>

                  <div className="mt-5 overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-white/10 text-[#a8a49c]">
                        <tr>
                          <th className="py-3 pr-4">Participant</th>
                          <th className="py-3 pr-4">Email / Mobile</th>
                          <th className="py-3 pr-4">Verification</th>
                          <th className="py-3 pr-4">Status</th>
                          <th className="py-3 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/10">
                        {filteredUsers.map(({ pub, priv }) => (
                          <tr key={pub.uid}>
                            <td className="py-3 pr-4">
                              <div className="flex items-center gap-2.5">
                                <div className="h-8 w-8 shrink-0 overflow-hidden rounded-full border border-[#d4af37]/50 bg-[#141418]">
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
                                </div>
                                <div>
                                  <p className="font-medium text-[#f3f1eb]">{pub.displayName}</p>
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
                            <td className="py-3 pr-4 text-[#f3d27a]">
                              {pub.verifiedStatus} · {pub.isAdultConfirmed ? '18+' : 'Age Pending'}
                            </td>
                            <td className="py-3 pr-4">{pub.accountStatus}</td>
                            <td className="py-3 text-right space-x-2 whitespace-nowrap">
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
                                  await adminUpdateUserStatus(
                                    pub.uid,
                                    nextStatus,
                                    pub.verifiedStatus,
                                    user.uid,
                                    user.email || '',
                                  );
                                  await loadAdminDatasets();
                                }}
                                className="rounded border border-white/15 px-2.5 py-1 text-[11px] hover:border-[#d4af37]"
                              >
                                {pub.accountStatus === 'ACTIVE' ? 'Suspend' : 'Restore'}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Full User Details Modal */}
                  {selectedUserDetail && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/80 p-4 backdrop-blur-md">
                      <div className="gold-border-surface relative my-auto w-full max-w-2xl rounded-2xl p-6 shadow-2xl">
                        <button
                          type="button"
                          onClick={() => setSelectedUserDetail(null)}
                          aria-label="Close user details"
                          className="absolute right-4 top-4 rounded-lg p-2 text-[#a8a49c] hover:bg-white/5 hover:text-white"
                        >
                          <X className="h-5 w-5" />
                        </button>

                        <div className="flex items-center gap-4 border-b border-white/10 pb-4">
                          <div className="h-16 w-16 shrink-0 overflow-hidden rounded-full border border-[#d4af37]/60 bg-[#141418]">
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
                              {selectedUserDetail.priv?.fullName ||
                                selectedUserDetail.pub.displayName}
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
                            <p className="mt-0.5 font-medium text-[#f3f1eb]">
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
                              {selectedUserDetail.pub.isAdultConfirmed
                                ? '18+ Confirmed'
                                : 'Unconfirmed'}
                              )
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
                              {selectedUserDetail.priv?.termsAccepted
                                ? 'Accepted & Confirmed'
                                : 'Pending'}
                            </p>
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

                        <div className="mt-5">
                          <h4 className="text-xs font-semibold uppercase tracking-wider text-[#e6c25a]">
                            User Purchased Tickets
                          </h4>
                          <div className="mt-2 max-h-48 overflow-y-auto space-y-2">
                            {ticketsList.filter(
                              (t) => t.userId === selectedUserDetail.pub.uid,
                            ).length === 0 ? (
                              <p className="text-xs text-[#a8a49c]">
                                No tickets purchased by this user yet.
                              </p>
                            ) : (
                              ticketsList
                                .filter((t) => t.userId === selectedUserDetail.pub.uid)
                                .map((t) => (
                                  <div
                                    key={t.ticketId}
                                    className="flex items-center justify-between rounded-lg border border-white/10 bg-black/50 px-3 py-2 text-xs"
                                  >
                                    <div>
                                      <p className="font-mono-tabular font-semibold text-[#f3d27a]">
                                        {t.ticketId}
                                      </p>
                                      <p className="text-[#c9c5bc]">{t.drawName}</p>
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
                                ))
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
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

                      {/* Draw Prize Image Upload or URL */}
                      <div className="sm:col-span-2 rounded-xl border border-white/10 bg-black/40 p-4">
                        <label className="block text-xs font-medium text-[#d4d0c8]">
                          Draw Prize Image (Upload File or Paste URL)
                        </label>
                        <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-center">
                          <img
                            src={drawForm.prizeImageUrl || '/images/prizes/chronometer.jpg'}
                            alt="Prize preview"
                            className="h-20 w-28 shrink-0 rounded-lg border border-[#d4af37]/40 object-cover"
                          />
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
                              <span>Upload Prize Image from Device</span>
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
                    <h3 className="text-sm font-semibold">Existing Draws</h3>
                    <div className="mt-4 space-y-3">
                      {draws.map((d) => (
                        <div
                          key={d.drawId}
                          className="flex flex-col justify-between gap-3 rounded-xl border border-white/10 bg-black/45 p-4 sm:flex-row sm:items-center"
                        >
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono-tabular text-xs text-[#f3d27a]">
                                {d.drawId}
                              </span>
                              <span className="font-mono-tabular rounded border border-[#d4af37]/40 bg-[#d4af37]/10 px-2 py-0.5 text-[11px] font-bold text-[#f3d27a]">
                                {formatTicketPrice(d.ticketPrice, d.currency)}
                              </span>
                            </div>
                            <p className="mt-1 font-semibold text-[#f3f1eb]">{d.name}</p>
                            <p className="text-xs text-[#e6c25a]">{d.prizeTitle}</p>
                            <p className="font-mono-tabular mt-1 text-xs text-[#a8a49c]">
                              {d.currentEntries.toLocaleString('en-US')} /{' '}
                              {d.maxEntries.toLocaleString('en-US')} · {d.status} · Closing:{' '}
                              {formatDrawTiming(d.closingTime)} · Result:{' '}
                              {formatDrawTiming(d.finalResultTime)}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setDrawForm(d);
                                setEditingExistingDraw(true);
                              }}
                              className="rounded-lg border border-white/15 px-3 py-1.5 text-xs hover:border-[#d4af37]"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await saveDemonstrationDraw(
                                  {
                                    ...d,
                                    status: d.status === 'ACTIVE' ? 'LOCKED' : 'ACTIVE',
                                    ...(d.status === 'ACTIVE'
                                      ? { countdownEndsAtMs: Date.now() + 2 * 60 * 60 * 1000 }
                                      : {}),
                                  },
                                  user.uid,
                                  user.email || '',
                                  false,
                                );
                                await refreshPlatformData();
                              }}
                              className="rounded-lg border border-[#d4af37]/40 px-3 py-1.5 text-xs text-[#f3d27a]"
                            >
                              {d.status === 'ACTIVE' ? 'Lock & Start 2h' : 'Activate'}
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await deleteDemonstrationDraw(d.drawId, user.uid, user.email || '');
                                await refreshPlatformData();
                              }}
                              className="rounded-lg border border-red-500/40 p-1.5 text-red-300 hover:bg-red-950/40"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </section>
              )}

              {/* E. TICKET MANAGEMENT */}
              {activeModule === 'tickets' && (
                <section className="gold-border-surface rounded-2xl p-6">
                  <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                    <h2 className="font-display text-xl font-bold">Simulated Ticket Ledger</h2>
                    <div className="flex flex-wrap gap-2">
                      <input
                        type="text"
                        value={ticketSearch}
                        onChange={(e) => setTicketSearch(e.target.value)}
                        placeholder="Search Ticket or User ID..."
                        className="rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs"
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
                    </div>
                  </div>

                  <div className="mt-5 overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-white/10 text-[#a8a49c]">
                        <tr>
                          <th className="py-2.5 pr-4">Ticket ID</th>
                          <th className="py-2.5 pr-4">Participant</th>
                          <th className="py-2.5 pr-4">Draw ID</th>
                          <th className="py-2.5 pr-4">Status</th>
                          <th className="py-2.5">Result</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/10">
                        {filteredTickets.map((t) => (
                          <tr key={t.ticketId}>
                            <td className="font-mono-tabular py-2.5 pr-4 text-[#f3d27a]">
                              {t.ticketId}
                            </td>
                            <td className="py-2.5 pr-4">{t.displayName}</td>
                            <td className="font-mono-tabular py-2.5 pr-4">{t.drawId}</td>
                            <td className="py-2.5 pr-4">{t.ticketStatus}</td>
                            <td className="py-2.5 text-[#e6c25a]">{t.resultStatus}</td>
                          </tr>
                        ))}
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
                                  await adminToggleWinnerHomepage(
                                    w.winnerId,
                                    !shown,
                                    user.uid,
                                    user.email || '',
                                  );
                                  await refreshPlatformData();
                                }}
                                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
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
                                  await adminDeleteWinner(
                                    w.winnerId,
                                    user.uid,
                                    user.email || '',
                                  );
                                  await refreshPlatformData();
                                }}
                                aria-label={`Delete ${w.winnerId}`}
                                className="rounded-lg border border-red-500/40 p-1 text-red-300 hover:bg-red-950/40"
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
                        <img
                          src={d.prizeImageUrl}
                          alt={d.prizeTitle}
                          className="aspect-[4/3] w-full rounded-lg object-cover"
                        />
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
                        <label className="block text-xs text-[#a8a49c]">Website Logo URL</label>
                        <input
                          type="text"
                          value={cmsDraft.logoUrl}
                          onChange={(e) => setCmsDraft({ ...cmsDraft, logoUrl: e.target.value })}
                          className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2 text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[#a8a49c]">
                          Coal Background Image URL
                        </label>
                        <input
                          type="text"
                          value={cmsDraft.backgroundImageUrl}
                          onChange={(e) =>
                            setCmsDraft({ ...cmsDraft, backgroundImageUrl: e.target.value })
                          }
                          className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2 text-xs"
                        />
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
                      }}
                      className="mt-4 space-y-3"
                    >
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <input
                          type="text"
                          value={notifTarget}
                          onChange={(e) => setNotifTarget(e.target.value)}
                          placeholder="Target User UID or ALL"
                          className="rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs"
                        />
                        <input
                          type="text"
                          required
                          value={notifTitle}
                          onChange={(e) => setNotifTitle(e.target.value)}
                          placeholder="Notification Title"
                          className="rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs"
                        />
                      </div>
                      <textarea
                        rows={3}
                        required
                        value={notifMessage}
                        onChange={(e) => setNotifMessage(e.target.value)}
                        placeholder="Announcement message..."
                        className="w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-xs"
                      />
                      <button
                        type="submit"
                        className="gold-cta-btn rounded-xl px-5 py-2.5 text-xs font-semibold"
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
                          <div className="flex items-center justify-between">
                            <span className="font-semibold">
                              {s.subject} ({s.email})
                            </span>
                            <span className="text-[#e6c25a]">{s.status}</span>
                          </div>
                          <p className="mt-1 text-[#c9c5bc]">{s.message}</p>
                          <button
                            type="button"
                            onClick={async () => {
                              await adminResolveSupportRequest(
                                s.requestId,
                                'RESOLVED',
                                'Reviewed and resolved by BLACK GOLD Operations.',
                                user.uid,
                                user.email || '',
                              );
                              await loadAdminDatasets();
                            }}
                            className="mt-2 text-xs font-semibold text-[#f3d27a] hover:underline"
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
                  <div className="gold-border-surface rounded-2xl p-6">
                    <h2 className="font-display text-xl font-bold">Admin Roles & Permissions</h2>
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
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
                      <label className="block text-xs text-[#a8a49c]">Contact Phone</label>
                      <input
                        type="text"
                        value={cmsDraft.contactPhone}
                        onChange={(e) => setCmsDraft({ ...cmsDraft, contactPhone: e.target.value })}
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
            </div>
          </div>
        )}
      </main>

      <SiteFooter />
    </>
  );
}
