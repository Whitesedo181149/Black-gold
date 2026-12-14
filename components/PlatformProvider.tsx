'use client';

import React, {
  Component,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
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

interface PlatformContextValue {
  user: User | null;
  authReady: boolean;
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

  const syncUser = useCallback(async (firebaseUser: User | null) => {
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
      const [docs, adminFlag] = await Promise.all([
        ensureUserDocuments(
          firebaseUser.uid,
          email,
          displayName,
          verified,
          firebaseUser.photoURL ?? undefined,
        ),
        verified ? checkIsAdminUser(firebaseUser.uid, email) : Promise.resolve(false),
      ]);
      setPublicUser(docs.publicUser);
      setPrivateProfile(docs.privateProfile);
      setIsAdmin(adminFlag);
    } catch (error) {
      console.error('Failed to synchronize user documents:', error);
    }
  }, []);

  const refreshUserData = useCallback(async () => {
    if (auth.currentUser) {
      const refreshed = await reloadAuthUser(auth.currentUser);
      setUser(refreshed);
      await syncUser(refreshed);
    }
  }, [syncUser]);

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
    const cred = await signInWithGoogle();
    if (cred.user) {
      setUser(cred.user);
      await syncUser(cred.user);
      return cred.user;
    }
    return null;
  }, [syncUser]);

  const handleEmailSignIn = useCallback(
    async (email: string, password: string) => {
      const signedInUser = await loginWithEmailPassword(email, password);
      setUser(signedInUser);
      await syncUser(signedInUser);
      return signedInUser;
    },
    [syncUser],
  );

  const handleEmailRegister = useCallback(
    async (fullName: string, email: string, password: string) => {
      const createdUser = await registerWithEmailPassword(fullName, email, password);
      setUser(createdUser);
      await syncUser(createdUser);
      return createdUser;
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
