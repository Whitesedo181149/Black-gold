'use client';

import React, {
  Component,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  auth,
  loginWithEmailPassword,
  logOut,
  registerWithEmailPassword,
  reloadAuthUser,
  resendVerificationEmail,
  sendPasswordReset,
  signInWithGoogle,
} from '@/lib/firebase';
import {
  checkIsAdminUser,
  ensureUserDocuments,
  fetchDemonstrationDraws,
  fetchDemonstrationWinners,
  fetchWebsiteSettings,
  registerOrTouchUserSession,
} from '@/lib/firestore-service';
import {
  DEFAULT_WEBSITE_SETTINGS,
  PREVIEW_DRAWS,
  PREVIEW_WINNERS,
} from '@/lib/default-cms';
import type {
  DemonstrationDraw,
  DemonstrationWinner,
  UserPrivateProfile,
  UserPublic,
  WebsiteSettings,
} from '@/lib/types';

export type AuthModalMode = 'signin' | 'register' | 'verify' | 'forgot';

function getOrCreateBrowserSessionId(): string {
  if (typeof window === 'undefined') return 'ssr-session';
  try {
    const existing = window.localStorage.getItem('bg_device_session_id');
    if (existing && /^[a-zA-Z0-9_-]{8,128}$/.test(existing)) {
      return existing;
    }
    const generated = `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem('bg_device_session_id', generated);
    return generated;
  } catch {
    return `sess-${Date.now().toString(36)}`;
  }
}

function getFriendlyDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Web Browser';
  const ua = navigator.userAgent || '';
  const os = /Android/i.test(ua)
    ? 'Android'
    : /iPhone|iPad/i.test(ua)
      ? 'iOS'
      : /Windows/i.test(ua)
        ? 'Windows'
        : /Mac OS/i.test(ua)
          ? 'macOS'
          : /Linux/i.test(ua)
            ? 'Linux'
            : 'Device';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Chrome\//i.test(ua)
      ? 'Chrome'
      : /Firefox\//i.test(ua)
        ? 'Firefox'
        : /Safari\//i.test(ua)
          ? 'Safari'
          : 'Browser';
  return `${os} · ${browser}`;
}

interface PlatformContextValue {
  user: User | null;
  authReady: boolean;
  isOnline: boolean;
  currentSessionId: string;
  sessionRevokedNotice: boolean;
  isEmailVerified: boolean;
  publicUser: UserPublic | null;
  privateProfile: UserPrivateProfile | null;
  isAdmin: boolean;
  settings: WebsiteSettings;
  draws: DemonstrationDraw[];
  winners: DemonstrationWinner[];
  serverOffsetMs: number;
  authModalOpen: boolean;
  authModalMode: AuthModalMode;
  openAuthModal: (mode?: AuthModalMode) => void;
  closeAuthModal: () => void;
  handleGoogleSignIn: () => Promise<User | null>;
  handleEmailSignIn: (email: string, password: string) => Promise<User>;
  handleEmailRegister: (fullName: string, email: string, password: string) => Promise<User>;
  handleResendVerification: () => Promise<void>;
  handleCheckEmailVerification: () => Promise<boolean>;
  handleForgotPassword: (email: string) => Promise<void>;
  handleSignOut: () => Promise<void>;
  refreshPlatformData: () => Promise<void>;
  refreshUserData: () => Promise<void>;
}

const PlatformContext = createContext<PlatformContextValue | null>(null);

class PlatformErrorBoundary extends Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error.message || 'Unexpected application error' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#08080a] p-6 text-[#f3f1eb]">
          <div className="gold-border-surface max-w-lg rounded-xl p-8 text-center">
            <h2 className="font-display text-2xl font-semibold text-[#e6c25a]">
              Session Recovery Required
            </h2>
            <p className="mt-3 text-sm text-[#a8a49c]">
              We encountered a data or permission interruption while loading your workspace.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="gold-cta-btn mt-6 rounded-lg px-5 py-2.5 text-sm font-semibold"
            >
              Reload Platform
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function PlatformProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [currentSessionId, setCurrentSessionId] = useState('ssr-session');
  const [sessionRevokedNotice, setSessionRevokedNotice] = useState(false);
  const [isEmailVerified, setIsEmailVerified] = useState(false);
  const [publicUser, setPublicUser] = useState<UserPublic | null>(null);
  const [privateProfile, setPrivateProfile] = useState<UserPrivateProfile | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [settings, setSettings] = useState<WebsiteSettings>(DEFAULT_WEBSITE_SETTINGS);
  const [draws, setDraws] = useState<DemonstrationDraw[]>(PREVIEW_DRAWS);
  const [winners, setWinners] = useState<DemonstrationWinner[]>(PREVIEW_WINNERS);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<AuthModalMode>('signin');

  const authMutexRef = useRef<Promise<unknown> | null>(null);

  const refreshPlatformData = useCallback(async () => {
    try {
      const [cms, fetchedDraws, fetchedWinners] = await Promise.all([
        fetchWebsiteSettings(),
        fetchDemonstrationDraws(),
        fetchDemonstrationWinners(),
      ]);
      setSettings(cms);
      setDraws(fetchedDraws);
      setWinners(fetchedWinners);
    } catch (error) {
      console.error('Failed to refresh public platform data:', error);
    }
  }, []);

  const syncUser = useCallback(
    async (firebaseUser: User | null) => {
      if (!firebaseUser) {
        setIsEmailVerified(false);
        setPublicUser(null);
        setPrivateProfile(null);
        setIsAdmin(false);
        return;
      }
      try {
        const verified = Boolean(firebaseUser.emailVerified);
        setIsEmailVerified(verified);

        const email = firebaseUser.email || '';
        const displayName = firebaseUser.displayName || email.split('@')[0] || 'Participant';
        const activeSessionId =
          currentSessionId === 'ssr-session' ? getOrCreateBrowserSessionId() : currentSessionId;
        const [docs, adminFlag, sessionRec] = await Promise.all([
          ensureUserDocuments(
            firebaseUser.uid,
            email,
            displayName,
            verified,
            firebaseUser.photoURL ?? undefined,
          ),
          verified ? checkIsAdminUser(firebaseUser.uid, email) : Promise.resolve(false),
          registerOrTouchUserSession(
            firebaseUser.uid,
            activeSessionId,
            getFriendlyDeviceLabel(),
            typeof navigator !== 'undefined' ? navigator.userAgent : '',
          ),
        ]);

        if (sessionRec?.revoked) {
          setSessionRevokedNotice(true);
          await logOut();
          return;
        }

        setSessionRevokedNotice(false);
        setPublicUser(docs.publicUser);
        setPrivateProfile(docs.privateProfile);
        setIsAdmin(adminFlag);
      } catch (error) {
        console.error('Failed to synchronize user documents:', error);
      }
    },
    [currentSessionId],
  );

  const refreshUserData = useCallback(async () => {
    if (auth.currentUser) {
      const refreshed = await reloadAuthUser(auth.currentUser);
      setUser(refreshed);
      await syncUser(refreshed);
    }
  }, [syncUser]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncBrowserTimer = setTimeout(() => {
      if (typeof navigator !== 'undefined') {
        setIsOnline(navigator.onLine);
      }
      const sid = getOrCreateBrowserSessionId();
      if (sid !== 'ssr-session') {
        setCurrentSessionId(sid);
      }
    }, 0);
    const onOnline = () => {
      setIsOnline(true);
      if (auth.currentUser) {
        auth.currentUser.getIdToken(true).catch(() => {});
      }
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      clearTimeout(syncBrowserTimer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Periodic background token renewal every 40 minutes to prevent silent expiration
  useEffect(() => {
    if (!user) return;
    const interval = setInterval(() => {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        user.getIdToken(true).catch(() => {});
      }
    }, 40 * 60 * 1000);
    return () => clearInterval(interval);
  }, [user]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetchWebsiteSettings(),
      fetchDemonstrationDraws(),
      fetchDemonstrationWinners(),
    ])
      .then(([cms, fetchedDraws, fetchedWinners]) => {
        if (cancelled) return;
        setSettings(cms);
        setDraws(fetchedDraws);
        setWinners(fetchedWinners);
      })
      .catch((error) => {
        console.error('Failed to refresh public platform data:', error);
      });

    fetch('/api/time')
      .then((res) => res.json())
      .then((data: { serverNowMs?: number }) => {
        if (!cancelled && typeof data.serverNowMs === 'number') {
          setServerOffsetMs(data.serverNowMs - Date.now());
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      await syncUser(firebaseUser);
      setAuthReady(true);
    });
    return unsubscribe;
  }, [syncUser]);

  const handleGoogleSignIn = useCallback(async () => {
    if (authMutexRef.current) {
      return authMutexRef.current as Promise<User | null>;
    }
    const task = (async () => {
      const cred = await signInWithGoogle();
      if (cred.user) {
        setUser(cred.user);
        await syncUser(cred.user);
        return cred.user;
      }
      return null;
    })();
    authMutexRef.current = task;
    try {
      return await task;
    } finally {
      authMutexRef.current = null;
    }
  }, [syncUser]);

  const handleEmailSignIn = useCallback(
    async (email: string, password: string) => {
      if (authMutexRef.current) {
        return authMutexRef.current as Promise<User>;
      }
      const task = (async () => {
        const signedInUser = await loginWithEmailPassword(email, password);
        setUser(signedInUser);
        await syncUser(signedInUser);
        return signedInUser;
      })();
      authMutexRef.current = task;
      try {
        return await task;
      } finally {
        authMutexRef.current = null;
      }
    },
    [syncUser],
  );

  const handleEmailRegister = useCallback(
    async (fullName: string, email: string, password: string) => {
      if (authMutexRef.current) {
        return authMutexRef.current as Promise<User>;
      }
      const task = (async () => {
        const createdUser = await registerWithEmailPassword(fullName, email, password);
        setUser(createdUser);
        await syncUser(createdUser);
        return createdUser;
      })();
      authMutexRef.current = task;
      try {
        return await task;
      } finally {
        authMutexRef.current = null;
      }
    },
    [syncUser],
  );

  const handleResendVerification = useCallback(async () => {
    await resendVerificationEmail(auth.currentUser);
    if (auth.currentUser?.emailVerified) {
      setUser(auth.currentUser);
      await syncUser(auth.currentUser);
    }
  }, [syncUser]);

  const handleCheckEmailVerification = useCallback(async () => {
    const refreshed = await reloadAuthUser(auth.currentUser);
    if (refreshed) {
      setUser(refreshed);
      await syncUser(refreshed);
      return Boolean(refreshed.emailVerified);
    }
    return false;
  }, [syncUser]);

  const handleForgotPassword = useCallback(async (email: string) => {
    await sendPasswordReset(email);
  }, []);

  const handleSignOut = useCallback(async () => {
    await logOut();
    setIsEmailVerified(false);
    setPublicUser(null);
    setPrivateProfile(null);
    setIsAdmin(false);
  }, []);

  const openAuthModal = useCallback((mode: AuthModalMode = 'signin') => {
    setAuthModalMode(mode);
    setAuthModalOpen(true);
  }, []);

  const closeAuthModal = useCallback(() => {
    setAuthModalOpen(false);
  }, []);

  const value = useMemo<PlatformContextValue>(
    () => ({
      user,
      authReady,
      isOnline,
      currentSessionId,
      sessionRevokedNotice,
      isEmailVerified,
      publicUser,
      privateProfile,
      isAdmin,
      settings,
      draws,
      winners,
      serverOffsetMs,
      authModalOpen,
      authModalMode,
      openAuthModal,
      closeAuthModal,
      handleGoogleSignIn,
      handleEmailSignIn,
      handleEmailRegister,
      handleResendVerification,
      handleCheckEmailVerification,
      handleForgotPassword,
      handleSignOut,
      refreshPlatformData,
      refreshUserData,
    }),
    [
      user,
      authReady,
      isOnline,
      currentSessionId,
      sessionRevokedNotice,
      isEmailVerified,
      publicUser,
      privateProfile,
      isAdmin,
      settings,
      draws,
      winners,
      serverOffsetMs,
      authModalOpen,
      authModalMode,
      openAuthModal,
      closeAuthModal,
      handleGoogleSignIn,
      handleEmailSignIn,
      handleEmailRegister,
      handleResendVerification,
      handleCheckEmailVerification,
      handleForgotPassword,
      handleSignOut,
      refreshPlatformData,
      refreshUserData,
    ],
  );

  return (
    <PlatformErrorBoundary>
      <PlatformContext.Provider value={value}>{children}</PlatformContext.Provider>
    </PlatformErrorBoundary>
  );
}

export function usePlatform() {
  const ctx = useContext(PlatformContext);
  if (!ctx) {
    throw new Error('usePlatform must be used within PlatformProvider');
  }
  return ctx;
}
