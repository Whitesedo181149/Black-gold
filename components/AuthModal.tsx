'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Landmark,
  MailCheck,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  UserCheck,
  WifiOff,
  X,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { usePlatform } from './PlatformProvider';
import {
  calculateAgeFromDob,
  ensureUserDocuments,
  updateUserBankDetails,
  updateUserProfileDetails,
} from '@/lib/firestore-service';
import { compressImageFile } from '@/lib/image-compress';
import { formatFirebaseAuthError } from '@/lib/firebase';
import { DEFAULT_LOGO_URL } from '@/lib/default-cms';
import { INDIAN_STATES_AND_UTS } from '@/lib/india-states';

type ModalScreen =
  | 'signin'
  | 'register'
  | 'forgot'
  | 'verify'
  | 'verified_success'
  | 'profile'
  | 'bank'
  | 'loading';

const BANK_SKIP_EVENT = 'bg-bank-skip-change';

function hasSkippedBankSetup(uid?: string | null): boolean {
  if (!uid || typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(`bg_bank_skipped_${uid}`) === '1';
  } catch {
    return false;
  }
}

function markBankSetupSkipped(uid?: string | null): void {
  if (!uid || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`bg_bank_skipped_${uid}`, '1');
    window.dispatchEvent(new Event(BANK_SKIP_EVENT));
  } catch {
    // ignore storage failures
  }
}

function clearBankSetupSkipped(uid?: string | null): void {
  if (!uid || typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(`bg_bank_skipped_${uid}`);
    window.dispatchEvent(new Event(BANK_SKIP_EVENT));
  } catch {
    // ignore storage failures
  }
}

export function AuthModal() {
  const { authModalOpen } = usePlatform();
  if (!authModalOpen) return null;
  return <AuthModalContent />;
}

function readTransientSessionValue(key: string): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.sessionStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function writeTransientSessionValue(key: string, val: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (val) {
      window.sessionStorage.setItem(key, val);
    } else {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // ignore storage errors
  }
}

function formatResilientAuthError(err: unknown): string {
  if (err && typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'TimeoutError') {
    return 'Authentication request timed out. Check your internet connection and click retry safely — no duplicate account or session was created.';
  }
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
  if (code === 'auth/network-request-failed') {
    return 'Internet connection lost during authentication. Reconnect to the internet and try again safely.';
  }
  return formatFirebaseAuthError(err);
}

function AuthModalContent() {
  const {
    user,
    isOnline,
    isEmailVerified,
    publicUser,
    privateProfile,
    settings,
    authModalOpen,
    authModalMode,
    closeAuthModal,
    handleGoogleSignIn,
    handleEmailSignIn,
    handleEmailRegister,
    handleResendVerification,
    handleCheckEmailVerification,
    handleForgotPassword,
    handleSignOut,
    refreshUserData,
  } = usePlatform();

  const [screenOverride, setScreenOverride] = useState<ModalScreen | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const inFlightSubmitRef = useRef(false);

  // Sign-In / Registration / Reset fields (survive browser refresh safely via sessionStorage)
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginLockout, setLoginLockout] = useState<{
    locked: boolean;
    attempts: number;
    remainingAttempts: number;
    lockedUntilMs: number;
  } | null>(null);
  const [nowMs, setNowMs] = useState(0);
  const [regFullName, setRegFullName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirmPassword, setRegConfirmPassword] = useState('');
  const [resetEmail, setResetEmail] = useState('');
  const [cooldownLeft, setCooldownLeft] = useState(0);
  const [showLoginPw, setShowLoginPw] = useState(false);
  const [showRegPw, setShowRegPw] = useState(false);
  const [showRegConfirmPw, setShowRegConfirmPw] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);

  // 18+ Profile completion overrides
  const [profileEdits, setProfileEdits] = useState<{
    fullName?: string;
    displayName?: string;
    mobileNumber?: string;
    dateOfBirth?: string;
    stateName?: string;
    city?: string;
    photoUrl?: string;
    termsAccepted?: boolean;
  }>({});

  // Bank Details completion overrides
  const [bankEdits, setBankEdits] = useState<{
    bankHolderName?: string;
    bankCifNumber?: string;
    bankAccountNumber?: string;
    bankIfscCode?: string;
    bankName?: string;
    bankBranch?: string;
  }>({});

  const derivedScreen: ModalScreen = !user
    ? authModalMode === 'register'
      ? 'register'
      : authModalMode === 'forgot'
        ? 'forgot'
        : 'signin'
    : !isEmailVerified
      ? 'verify'
      : !publicUser
        ? 'loading'
        : !publicUser.isAdultConfirmed
          ? 'profile'
          : 'signin';

  const screen = screenOverride ?? derivedScreen;

  const fullName = profileEdits.fullName ?? privateProfile?.fullName ?? user?.displayName ?? '';
  const displayName = profileEdits.displayName ?? publicUser?.displayName ?? '';
  const mobileNumber = profileEdits.mobileNumber ?? privateProfile?.mobileNumber ?? '';
  const dateOfBirth = profileEdits.dateOfBirth ?? privateProfile?.dateOfBirth ?? '';
  const stateName = profileEdits.stateName ?? privateProfile?.state ?? '';
  const city = profileEdits.city ?? privateProfile?.city ?? '';
  const photoUrl = profileEdits.photoUrl ?? publicUser?.photoUrl ?? user?.photoURL ?? '';
  const profileTermsAccepted =
    profileEdits.termsAccepted ?? (Boolean(privateProfile?.termsAccepted) || acceptedTerms);

  const bankHolderName =
    bankEdits.bankHolderName ?? privateProfile?.bankHolderName ?? fullName ?? '';
  const bankCifNumber = bankEdits.bankCifNumber ?? privateProfile?.bankCifNumber ?? '';
  const bankAccountNumber =
    bankEdits.bankAccountNumber ?? privateProfile?.bankAccountNumber ?? '';
  const bankIfscCode = bankEdits.bankIfscCode ?? privateProfile?.bankIfscCode ?? '';
  const bankName = bankEdits.bankName ?? privateProfile?.bankName ?? '';
  const bankBranch = bankEdits.bankBranch ?? privateProfile?.bankBranch ?? '';

  useEffect(() => {
    const syncTimer = setTimeout(() => {
      setNowMs(Date.now());
      const savedLoginEmail = readTransientSessionValue('bg_auth_login_email');
      if (savedLoginEmail) setLoginEmail((prev) => prev || savedLoginEmail);
      const savedRegName = readTransientSessionValue('bg_auth_reg_name');
      if (savedRegName) setRegFullName((prev) => prev || savedRegName);
      const savedRegEmail = readTransientSessionValue('bg_auth_reg_email');
      if (savedRegEmail) setRegEmail((prev) => prev || savedRegEmail);
    }, 0);
    return () => clearTimeout(syncTimer);
  }, []);

  useEffect(() => {
    if (cooldownLeft <= 0) return;
    const id = setInterval(() => {
      setCooldownLeft((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(id);
  }, [cooldownLeft]);

  const activeLockRemainingMs =
    loginLockout?.locked && loginLockout.lockedUntilMs > nowMs
      ? loginLockout.lockedUntilMs - nowMs
      : 0;
  const isLoginLockedNow = activeLockRemainingMs > 0;

  useEffect(() => {
    if (!loginLockout?.locked) return;
    const id = setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (current >= loginLockout.lockedUntilMs) {
        setLoginLockout(null);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [loginLockout]);

  useEffect(() => {
    if (!authModalOpen || user) return;
    const normalized = loginEmail.trim().toLowerCase();
    const timer = setTimeout(() => {
      const url = normalized
        ? `/api/auth/login-attempt?scope=user&email=${encodeURIComponent(normalized)}`
        : '/api/auth/login-attempt?scope=user';
      fetch(url, { cache: 'no-store' })
        .then((r) => r.json())
        .then((d: { locked?: boolean; attempts?: number; remainingAttempts?: number; lockedUntilMs?: number }) => {
          if (d.locked && typeof d.lockedUntilMs === 'number' && d.lockedUntilMs > Date.now()) {
            setNowMs(Date.now());
            setLoginLockout({
              locked: true,
              attempts: d.attempts ?? 5,
              remainingAttempts: 0,
              lockedUntilMs: d.lockedUntilMs,
            });
          } else if (typeof d.attempts === 'number' && d.attempts > 0) {
            setLoginLockout({
              locked: false,
              attempts: d.attempts,
              remainingAttempts: d.remainingAttempts ?? Math.max(0, 5 - d.attempts),
              lockedUntilMs: 0,
            });
          } else {
            setLoginLockout(null);
          }
        })
        .catch(() => {});
    }, 250);
    return () => clearTimeout(timer);
  }, [authModalOpen, user, loginEmail]);

  const formatCountdown = (ms: number) => {
    const totalSec = Math.max(1, Math.ceil(ms / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return mins > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${secs}s`;
  };

  useEffect(() => {
    // If an already-verified returning user opens or completes sign-in, close cleanly without re-asking details
    if (
      user &&
      isEmailVerified &&
      publicUser?.isAdultConfirmed &&
      screenOverride !== 'bank' &&
      screenOverride !== 'verified_success'
    ) {
      closeAuthModal();
    }
  }, [
    user,
    isEmailVerified,
    publicUser?.isAdultConfirmed,
    screenOverride,
    closeAuthModal,
  ]);

  const handleClose = () => {
    setError('');
    setInfo('');
    setScreenOverride(null);
    closeAuthModal();
  };

  const switchScreen = (next: ModalScreen) => {
    setError('');
    setInfo('');
    setScreenOverride(next);
  };

  const onGoogleClick = async () => {
    if (inFlightSubmitRef.current) return;
    if (!isOnline) {
      setError('You appear to be offline. Reconnect to the internet and try again safely.');
      return;
    }
    inFlightSubmitRef.current = true;
    setBusy(true);
    setError('');
    setInfo('');
    try {
      const signedIn = await handleGoogleSignIn();
      if (signedIn?.emailVerified) {
        const docs = await ensureUserDocuments(
          signedIn.uid,
          signedIn.email || '',
          signedIn.displayName || 'Participant',
          true,
          signedIn.photoURL ?? undefined,
        );
        if (!docs.publicUser.isAdultConfirmed) {
          setScreenOverride('profile');
        } else {
          handleClose();
        }
      } else if (signedIn) {
        setScreenOverride('verify');
      }
    } catch (err) {
      setError(formatResilientAuthError(err));
    } finally {
      inFlightSubmitRef.current = false;
      setBusy(false);
    }
  };

  const onEmailLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlightSubmitRef.current) return;
    if (!isOnline) {
      setError('Internet connection is offline. Reconnect first — your login form stays preserved safely.');
      return;
    }
    inFlightSubmitRef.current = true;
    const emailNormalized = loginEmail.trim().toLowerCase();
    writeTransientSessionValue('bg_auth_login_email', loginEmail.trim());
    setBusy(true);
    setError('');
    setInfo('');
    try {
      const checkRes = await fetch('/api/auth/login-attempt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'check', email: emailNormalized, scope: 'user' }),
        signal: AbortSignal.timeout(8000),
      });
      if (checkRes.status === 503) {
        throw new Error('Authentication verification service is temporarily busy. Please retry in a few seconds.');
      }
      const checkData = (await checkRes.json()) as {
        locked?: boolean;
        attempts?: number;
        remainingAttempts?: number;
        lockedUntilMs?: number;
        error?: string;
      };
      if (checkRes.status === 429 || checkData.locked) {
        const until = checkData.lockedUntilMs || Date.now() + 60 * 60 * 1000;
        setNowMs(Date.now());
        setLoginLockout({
          locked: true,
          attempts: 5,
          remainingAttempts: 0,
          lockedUntilMs: until,
        });
        setError(
          checkData.error ||
            'Maximum 5 wrong password attempts reached. Please try again after 1 hour.',
        );
        return;
      }

      const signedIn = await handleEmailSignIn(loginEmail, loginPassword);
      await fetch('/api/auth/login-attempt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'success', email: emailNormalized, scope: 'user' }),
        signal: AbortSignal.timeout(5000),
      }).catch(() => {});
      setLoginLockout(null);
      writeTransientSessionValue('bg_auth_login_email', '');

      if (!signedIn.emailVerified) {
        setInfo(
          `Your email (${signedIn.email}) is not verified yet. Please click the verification link in your inbox or resend the email below.`,
        );
        setScreenOverride('verify');
      } else {
        const docs = await ensureUserDocuments(
          signedIn.uid,
          signedIn.email || '',
          signedIn.displayName || 'Participant',
          true,
          signedIn.photoURL ?? undefined,
        );
        if (!docs.publicUser.isAdultConfirmed) {
          setScreenOverride('profile');
        } else {
          handleClose();
        }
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
            body: JSON.stringify({ action: 'failure', email: emailNormalized, scope: 'user' }),
            signal: AbortSignal.timeout(5000),
          });
          const failData = (await failRes.json()) as {
            locked?: boolean;
            attempts?: number;
            remainingAttempts?: number;
            lockedUntilMs?: number;
            error?: string;
          };
          if (failRes.status === 429 || failData.locked) {
            const until = failData.lockedUntilMs || Date.now() + 60 * 60 * 1000;
            setNowMs(Date.now());
            setLoginLockout({
              locked: true,
              attempts: 5,
              remainingAttempts: 0,
              lockedUntilMs: until,
            });
            setError(
              failData.error ||
                'Wrong password entered 5 times. Login locked for 1 hour — please try again after 1 hour.',
            );
            return;
          }
          const attempts = failData.attempts ?? 1;
          const remaining = failData.remainingAttempts ?? Math.max(0, 5 - attempts);
          setLoginLockout({
            locked: false,
            attempts,
            remainingAttempts: remaining,
            lockedUntilMs: 0,
          });
          setError(
            failData.error ||
              `Invalid email or password. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining before 1-hour lock (${attempts}/5).`,
          );
          return;
        } catch {
          // Fall back to standard Firebase formatting if rate-limit request fails
        }
      }
      setError(formatResilientAuthError(err));
    } finally {
      inFlightSubmitRef.current = false;
      setBusy(false);
    }
  };

  const onRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlightSubmitRef.current) return;
    setError('');
    setInfo('');
    if (!isOnline) {
      setError('Internet connection is offline. Reconnect first before creating your account.');
      return;
    }
    if (!acceptedTerms) {
      setError('You must agree to the Terms & Conditions before creating an account.');
      return;
    }
    if (regFullName.trim().length < 2) {
      setError('Please enter your full name.');
      return;
    }
    if (regPassword.length < 6) {
      setError('Password must be at least 6 characters.');
      return;
    }
    if (regPassword !== regConfirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    inFlightSubmitRef.current = true;
    setBusy(true);
    try {
      const created = await handleEmailRegister(regFullName, regEmail, regPassword);
      writeTransientSessionValue('bg_auth_reg_name', '');
      writeTransientSessionValue('bg_auth_reg_email', '');
      setCooldownLeft(60);
      setInfo(
        `Account created. A verification link has been sent to ${created.email || regEmail}.`,
      );
      setScreenOverride('verify');
    } catch (err) {
      setError(formatResilientAuthError(err));
    } finally {
      inFlightSubmitRef.current = false;
      setBusy(false);
    }
  };

  const onForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setInfo('');
    try {
      await handleForgotPassword(resetEmail);
      setInfo(
        `Password reset instructions have been sent to ${resetEmail.trim()}. Check your inbox and spam folder.`,
      );
    } catch (err) {
      setError(formatFirebaseAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const onResendClick = async () => {
    if (cooldownLeft > 0) return;
    setBusy(true);
    setError('');
    setInfo('');
    try {
      await handleResendVerification();
      setCooldownLeft(60);
      setInfo(
        `Verification email sent to ${user?.email || 'your registered email'}. Please check your inbox and spam folder.`,
      );
    } catch (err) {
      setError(formatFirebaseAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const onCheckVerification = async () => {
    setBusy(true);
    setError('');
    setInfo('');
    try {
      const verifiedNow = await handleCheckEmailVerification();
      if (verifiedNow) {
        setScreenOverride('verified_success');
      } else {
        setError(
          'Your email is still unverified. Click the link in your verification email first, then press Check Status again.',
        );
      }
    } catch (err) {
      setError(formatFirebaseAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const onBackToLogin = async () => {
    setBusy(true);
    setError('');
    setInfo('');
    try {
      await handleSignOut();
      setScreenOverride('signin');
    } catch (err) {
      setError(formatFirebaseAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const onPhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    try {
      const compressed = await compressImageFile(file, 200, 0.8, 85000);
      setProfileEdits((p) => ({ ...p, photoUrl: compressed }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to process photo.');
    }
  };

  const onSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setError('');
    setInfo('');
    if (!profileTermsAccepted) {
      setError('Please accept the Terms & Conditions checkbox before continuing account setup.');
      return;
    }
    if (!stateName.trim()) {
      setError('Please select your State or Union Territory of India.');
      return;
    }
    if (!dateOfBirth) {
      setError('Date of Birth is required to confirm 18+ adult eligibility.');
      return;
    }
    const age = calculateAgeFromDob(dateOfBirth);
    if (age < 18) {
      setError('This platform is strictly for adults aged 18 years or older.');
      return;
    }
    setBusy(true);
    try {
      await updateUserProfileDetails(user.uid, {
        displayName: displayName || user.displayName || 'Participant',
        fullName: fullName || user.displayName || 'Participant',
        mobileNumber,
        dateOfBirth,
        state: stateName,
        city,
        termsAccepted: true,
        ...(profileEdits.photoUrl !== undefined ? { photoUrl: profileEdits.photoUrl } : {}),
      });
      await refreshUserData();
      setInfo('18+ profile saved! Add your Bank Account Details below or click Skip for Now.');
      setScreenOverride('bank');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save profile.');
    } finally {
      setBusy(false);
    }
  };

  const onSaveBankDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setError('');
    setInfo('');
    setBusy(true);
    try {
      await updateUserBankDetails(user.uid, {
        bankHolderName,
        bankCifNumber,
        bankAccountNumber,
        bankIfscCode,
        bankName,
        bankBranch,
      });
      clearBankSetupSkipped(user.uid);
      await refreshUserData();
      handleClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save bank details.');
    } finally {
      setBusy(false);
    }
  };

  const onSkipBankDetails = () => {
    if (user) {
      markBankSetupSkipped(user.uid);
    }
    handleClose();
  };

  const activeStepIndex =
    screen === 'signin' || screen === 'register' || screen === 'forgot'
      ? 1
      : screen === 'verify' || screen === 'verified_success' || screen === 'loading'
        ? 2
        : screen === 'profile'
          ? 3
          : 4;

  // Guard against showing onboarding to already-verified returning users
  const isReturningVerifiedUser = Boolean(user && isEmailVerified && publicUser?.isAdultConfirmed);
  if (isReturningVerifiedUser && screen !== 'bank' && screen !== 'verified_success') {
    return null;
  }

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/80 p-2.5 backdrop-blur-md sm:items-center sm:p-4">
        <motion.div
          initial={{ opacity: 0, scale: 0.96, y: 12 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.96, y: 12 }}
          transition={{ duration: 0.18 }}
          className="gold-border-surface relative my-auto max-h-[92dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-2xl p-5 shadow-2xl sm:p-8"
        >
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close authentication modal"
            className="absolute right-3.5 top-3.5 flex h-10 w-10 items-center justify-center rounded-lg text-[#a8a49c] transition-colors hover:bg-white/5 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>

          <div className="flex items-center gap-3 pr-9">
            <img
              src={settings.logoUrl || DEFAULT_LOGO_URL}
              alt="BLACK GOLD Emblem"
              className="h-10 w-10 shrink-0 rounded-full border border-[#d4af37]/50 object-cover sm:h-11 sm:w-11"
            />
            <div className="min-w-0">
              <h2 className="font-display text-lg font-semibold tracking-wide text-[#f3f1eb] sm:text-xl">
                BLACK GOLD Access
              </h2>
              <p className="text-[11px] text-[#a8a49c] sm:text-xs">
                18+ Adults Only · Voluntary Participation
              </p>
            </div>
          </div>

          {/* 4-Step Indicator */}
          <div className="mt-4 grid grid-cols-4 gap-1 border-y border-white/10 py-2.5 text-[10px] sm:mt-5 sm:gap-1.5 sm:py-3 sm:text-[11px]">
            <div
              className={`flex items-center gap-1 ${
                activeStepIndex === 1 ? 'font-semibold text-[#e6c25a]' : 'text-[#a8a49c]'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">1. Account</span>
            </div>
            <div
              className={`flex items-center gap-1 ${
                activeStepIndex === 2 ? 'font-semibold text-[#e6c25a]' : 'text-[#a8a49c]'
              }`}
            >
              <MailCheck className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">2. Verify</span>
            </div>
            <div
              className={`flex items-center gap-1 ${
                activeStepIndex === 3 ? 'font-semibold text-[#e6c25a]' : 'text-[#a8a49c]'
              }`}
            >
              <UserCheck className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">3. Profile</span>
            </div>
            <div
              className={`flex items-center gap-1 ${
                activeStepIndex === 4 ? 'font-semibold text-[#e6c25a]' : 'text-[#a8a49c]'
              }`}
            >
              <Landmark className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">4. Bank</span>
            </div>
          </div>

          {!isOnline && (
            <div className="mt-4 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-200">
              <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span>
                Internet disconnected. Your entered email is preserved — reconnect to sign in or
                register safely without duplicate sessions.
              </span>
            </div>
          )}

          {error && (
            <div className="mt-4 flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-950/40 px-3.5 py-2.5 text-xs text-red-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              <span>{error}</span>
            </div>
          )}

          {info && (
            <div className="mt-4 rounded-lg border border-[#d4af37]/40 bg-[#d4af37]/10 px-3.5 py-2.5 text-xs text-[#f8e59d]">
              {info}
            </div>
          )}

          {/* LOADING ACCOUNT STATUS */}
          {screen === 'loading' && (
            <div className="mt-6 rounded-xl border border-white/10 bg-black/45 p-6 text-center text-xs text-[#c9c5bc]">
              Loading your verified participant profile...
            </div>
          )}

          {/* SECTION 1: LOG IN (EXISTING USERS) */}
          {screen === 'signin' && (
            <div className="mt-5 space-y-4">
              <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-black/55 p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => switchScreen('signin')}
                  className="rounded-lg bg-[#d4af37] py-2.5 text-[#09090b] shadow"
                >
                  Log In Section
                </button>
                <button
                  type="button"
                  onClick={() => switchScreen('register')}
                  className="rounded-lg py-2.5 text-[#c9c5bc] transition-colors hover:bg-white/5 hover:text-white"
                >
                  Sign Up Section
                </button>
              </div>

              <div className="rounded-xl border border-[#d4af37]/30 bg-[#d4af37]/5 px-4 py-3">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#e6c25a]">
                  Existing Member Login
                </p>
                <h3 className="font-display mt-0.5 text-base font-bold text-[#f3f1eb]">
                  Log In to Your Account
                </h3>
                <p className="mt-0.5 text-[11px] text-[#a8a49c]">
                  Verified members go straight to their account — no repeat detail entry needed.
                </p>
              </div>

              <form onSubmit={onEmailLoginSubmit} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-medium text-[#d4d0c8]">
                    Email Address
                  </label>
                  <input
                    type="email"
                    required
                    value={loginEmail}
                    onChange={(e) => {
                      setLoginEmail(e.target.value);
                      writeTransientSessionValue('bg_auth_login_email', e.target.value);
                    }}
                    placeholder="you@example.com"
                    className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between">
                    <label className="block text-xs font-medium text-[#d4d0c8]">
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setResetEmail(loginEmail);
                        switchScreen('forgot');
                      }}
                      className="py-1 text-xs font-medium text-[#f3d27a] hover:underline"
                    >
                      Forgot Password?
                    </button>
                  </div>
                  <div className="relative mt-1">
                    <input
                      type={showLoginPw ? 'text' : 'password'}
                      required
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full rounded-lg border border-white/15 bg-black/50 py-2.5 pl-3.5 pr-11 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => setShowLoginPw((prev) => !prev)}
                      aria-label={showLoginPw ? 'Hide password' : 'Show password'}
                      className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded text-[#a8a49c] hover:text-[#f3d27a]"
                    >
                      {showLoginPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {loginLockout && (
                  <div
                    className={`rounded-lg border px-3 py-2 text-xs ${
                      isLoginLockedNow
                        ? 'border-red-500/40 bg-red-950/40 text-red-200'
                        : 'border-amber-500/35 bg-amber-950/30 text-amber-200'
                    }`}
                  >
                    {isLoginLockedNow
                      ? `Login locked after 5 wrong password attempts. Please try again after 1 hour (${formatCountdown(activeLockRemainingMs)} remaining).`
                      : `Password attempts used: ${loginLockout.attempts}/5 (${loginLockout.remainingAttempts} remaining before 1-hour lock).`}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={busy || isLoginLockedNow}
                  className="gold-cta-btn flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold disabled:opacity-60"
                >
                  <KeyRound className="h-4 w-4" />
                  <span>
                    {isLoginLockedNow
                      ? `Locked · Try again in ${formatCountdown(activeLockRemainingMs)}`
                      : busy
                        ? 'Logging In...'
                        : 'Log In with Email'}
                  </span>
                </button>
              </form>

              <div className="flex items-center gap-3 text-[11px] text-[#8d8980]">
                <span className="h-px flex-1 bg-white/10" />
                <span>OR</span>
                <span className="h-px flex-1 bg-white/10" />
              </div>

              <button
                type="button"
                disabled={busy}
                onClick={onGoogleClick}
                className="flex min-h-[44px] w-full items-center justify-center gap-2.5 rounded-xl border border-[#d4af37]/40 bg-black/40 px-5 py-2.5 text-sm font-semibold text-[#f3f1eb] transition-colors hover:border-[#d4af37] hover:text-[#f3d27a] disabled:opacity-60"
              >
                <span>Log In with Google</span>
              </button>

              <p className="text-center text-xs text-[#a8a49c]">
                Don&apos;t have an account?{' '}
                <button
                  type="button"
                  onClick={() => switchScreen('register')}
                  className="font-semibold text-[#f3d27a] underline hover:text-white"
                >
                  Go to Sign Up Section
                </button>
              </p>
            </div>
          )}

          {/* SECTION 2: SIGN UP (NEW ACCOUNT REGISTRATION) */}
          {screen === 'register' && (
            <div className="mt-5 space-y-4">
              <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-black/55 p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => switchScreen('signin')}
                  className="rounded-lg py-2.5 text-[#c9c5bc] transition-colors hover:bg-white/5 hover:text-white"
                >
                  Log In Section
                </button>
                <button
                  type="button"
                  onClick={() => switchScreen('register')}
                  className="rounded-lg bg-[#d4af37] py-2.5 text-[#09090b] shadow"
                >
                  Sign Up Section
                </button>
              </div>

              <div className="rounded-xl border border-[#d4af37]/30 bg-[#d4af37]/5 px-4 py-3">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#e6c25a]">
                  New Account Registration
                </p>
                <h3 className="font-display mt-0.5 text-base font-bold text-[#f3f1eb]">
                  Create a New Account
                </h3>
                <p className="mt-0.5 text-[11px] text-[#a8a49c]">
                  Register once, verify your email, and enter draws up to 10 tickets per draw.
                </p>
              </div>

              <form onSubmit={onRegisterSubmit} className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-[#d4d0c8]">Full Name</label>
                  <input
                    type="text"
                    required
                    value={regFullName}
                    onChange={(e) => {
                      setRegFullName(e.target.value);
                      writeTransientSessionValue('bg_auth_reg_name', e.target.value);
                    }}
                    placeholder="Your full legal name"
                    className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#d4d0c8]">
                    Email Address
                  </label>
                  <input
                    type="email"
                    required
                    value={regEmail}
                    onChange={(e) => {
                      setRegEmail(e.target.value);
                      writeTransientSessionValue('bg_auth_reg_email', e.target.value);
                    }}
                    placeholder="you@example.com"
                    className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                  />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-medium text-[#d4d0c8]">Password</label>
                    <div className="relative mt-1">
                      <input
                        type={showRegPw ? 'text' : 'password'}
                        required
                        minLength={6}
                        value={regPassword}
                        onChange={(e) => setRegPassword(e.target.value)}
                        placeholder="Min 6 characters"
                        className="w-full rounded-lg border border-white/15 bg-black/50 py-2 pl-3.5 pr-10 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowRegPw((prev) => !prev)}
                        aria-label={showRegPw ? 'Hide password' : 'Show password'}
                        className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded text-[#a8a49c] hover:text-[#f3d27a]"
                      >
                        {showRegPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#d4d0c8]">
                      Confirm Password
                    </label>
                    <div className="relative mt-1">
                      <input
                        type={showRegConfirmPw ? 'text' : 'password'}
                        required
                        minLength={6}
                        value={regConfirmPassword}
                        onChange={(e) => setRegConfirmPassword(e.target.value)}
                        placeholder="Repeat password"
                        className="w-full rounded-lg border border-white/15 bg-black/50 py-2 pl-3.5 pr-10 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowRegConfirmPw((prev) => !prev)}
                        aria-label={showRegConfirmPw ? 'Hide password' : 'Show password'}
                        className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded text-[#a8a49c] hover:text-[#f3d27a]"
                      >
                        {showRegConfirmPw ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                <label className="flex items-start gap-2.5 rounded-lg border border-white/10 bg-black/40 p-3 text-xs text-[#d4d0c8] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={acceptedTerms}
                    onChange={(e) => {
                      setAcceptedTerms(e.target.checked);
                      if (e.target.checked) setError('');
                    }}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-[#d4af37]"
                  />
                  <span>
                    I confirm I am 18+ and agree to the{' '}
                    <Link
                      href="/terms"
                      target="_blank"
                      className="font-semibold text-[#f3d27a] underline hover:text-white"
                    >
                      Terms &amp; Conditions
                    </Link>{' '}
                    and{' '}
                    <Link
                      href="/privacy-policy"
                      target="_blank"
                      className="font-semibold text-[#f3d27a] underline hover:text-white"
                    >
                      Privacy Policy
                    </Link>{' '}
                    (including strict no-refund / non-returnable payment policy).
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={busy || !acceptedTerms}
                  className="gold-cta-btn mt-1 min-h-[44px] w-full rounded-xl px-5 py-3 text-sm font-semibold disabled:opacity-50"
                >
                  {busy ? 'Creating Account...' : 'Sign Up & Send Verification Email'}
                </button>
              </form>

              <div className="flex items-center gap-3 text-[11px] text-[#8d8980]">
                <span className="h-px flex-1 bg-white/10" />
                <span>OR</span>
                <span className="h-px flex-1 bg-white/10" />
              </div>

              <button
                type="button"
                disabled={busy}
                onClick={onGoogleClick}
                className="flex min-h-[44px] w-full items-center justify-center gap-2.5 rounded-xl border border-[#d4af37]/40 bg-black/40 px-5 py-2.5 text-sm font-semibold text-[#f3f1eb] transition-colors hover:border-[#d4af37] hover:text-[#f3d27a] disabled:opacity-60"
              >
                <span>Sign Up with Google</span>
              </button>

              <p className="text-center text-xs text-[#a8a49c]">
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={() => switchScreen('signin')}
                  className="font-semibold text-[#f3d27a] underline hover:text-white"
                >
                  Go to Log In Section
                </button>
              </p>
            </div>
          )}

          {/* SCREEN: FORGOT PASSWORD */}
          {screen === 'forgot' && (
            <form onSubmit={onForgotSubmit} className="mt-6 space-y-4">
              <div>
                <h3 className="font-display text-lg font-semibold text-[#f3f1eb]">
                  Reset Your Password
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-[#a8a49c]">
                  Enter your registered email address and Firebase Authentication will send a secure
                  password reset link to your inbox.
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#d4d0c8]">
                  Registered Email Address
                </label>
                <input
                  type="email"
                  required
                  value={resetEmail}
                  onChange={(e) => setResetEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="mt-1.5 w-full rounded-lg border border-white/15 bg-black/50 px-3.5 py-2.5 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                className="gold-cta-btn flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold disabled:opacity-60"
              >
                <Send className="h-4 w-4" />
                <span>{busy ? 'Sending Reset Link...' : 'Send Password Reset Email'}</span>
              </button>

              <button
                type="button"
                onClick={() => switchScreen('signin')}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-white/15 px-4 py-2.5 text-xs font-semibold text-[#d4d0c8] hover:border-[#d4af37]/50 hover:text-white"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back to Login</span>
              </button>
            </form>
          )}

          {/* SCREEN: PROFESSIONAL EMAIL VERIFICATION */}
          {screen === 'verify' && (
            <div className="mt-6 space-y-5">
              <div className="rounded-xl border border-[#d4af37]/40 bg-black/50 p-5 text-center">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-[#d4af37]/50 bg-[#d4af37]/10">
                  <MailCheck className="h-6 w-6 text-[#f3d27a]" />
                </div>
                <h3 className="font-display mt-3 text-lg font-semibold text-[#f3f1eb]">
                  Verify Your Email Address
                </h3>
                <p className="mt-2 text-xs leading-relaxed text-[#c9c5bc]">
                  We sent a verification link to your registered email address:
                </p>
                <p className="mt-1.5 break-all rounded-lg border border-white/10 bg-black/60 px-3 py-2 font-mono-tabular text-sm font-semibold text-[#f3d27a]">
                  {user?.email || privateProfile?.email}
                </p>
                <p className="mt-3 text-[11px] leading-relaxed text-[#a8a49c]">
                  Open your inbox (and spam folder), click the Firebase verification link, and
                  then click <strong className="text-[#f3f1eb]">I&apos;ve Verified Email</strong>{' '}
                  below to unlock your BLACK GOLD Dashboard.
                </p>
              </div>

              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={onCheckVerification}
                  className="gold-cta-btn flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold disabled:opacity-60"
                >
                  <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} />
                  <span>{busy ? 'Checking Status...' : "I've Verified Email · Check Status"}</span>
                </button>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={busy || cooldownLeft > 0}
                    onClick={onResendClick}
                    className="rounded-xl border border-[#d4af37]/45 bg-[#d4af37]/10 px-4 py-2.5 text-xs font-semibold text-[#f3d27a] transition-colors hover:bg-[#d4af37]/20 disabled:opacity-50"
                  >
                    {cooldownLeft > 0
                      ? `Resend Email (${cooldownLeft}s)`
                      : 'Resend Verification Email'}
                  </button>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={onBackToLogin}
                    className="flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-black/40 px-4 py-2.5 text-xs font-semibold text-[#d4d0c8] hover:border-white/30 hover:text-white"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>Back to Login</span>
                  </button>
                </div>
              </div>

              <p className="text-center text-[11px] text-[#8d8980]">
                Need help? Contact official support at{' '}
                <span className="text-[#f3d27a]">{settings.contactEmail}</span>
              </p>
            </div>
          )}

          {/* SCREEN: VERIFICATION SUCCESS */}
          {screen === 'verified_success' && (
            <div className="mt-6 space-y-5 text-center">
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/25 p-6">
                <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-400" />
                <h3 className="font-display mt-3 text-xl font-bold text-[#f3f1eb]">
                  Email Verified Successfully
                </h3>
                <p className="mt-2 text-xs leading-relaxed text-[#c9c5bc]">
                  Your email address{' '}
                  <span className="font-semibold text-[#f3d27a]">{user?.email}</span> is now
                  confirmed. Complete your 18+ participant profile to enter draws and access all
                  dashboard features.
                </p>
              </div>

              <button
                type="button"
                onClick={() => {
                  if (publicUser?.isAdultConfirmed) {
                    handleClose();
                  } else {
                    switchScreen('profile');
                  }
                }}
                className="gold-cta-btn w-full rounded-xl px-5 py-3 text-sm font-semibold"
              >
                {publicUser?.isAdultConfirmed ? 'Continue to BLACK GOLD' : 'Continue to 18+ Profile'}
              </button>
            </div>
          )}

          {/* SCREEN: 18+ PROFILE COMPLETION */}
          {screen === 'profile' && (
            <form onSubmit={onSaveProfile} className="mt-5 space-y-3.5">
              {/* Profile Photo Upload */}
              <div className="flex items-center gap-4 rounded-xl border border-white/10 bg-black/40 p-3.5">
                <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-full border border-[#d4af37]/60 bg-[#141418]">
                  {photoUrl ? (
                    <img
                      src={photoUrl}
                      alt="Profile Avatar"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-[#a8a49c]">
                      <Camera className="h-5 w-5" />
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-[#f3f1eb]">Profile Photo (Optional)</p>
                  <p className="mt-0.5 text-[11px] text-[#a8a49c]">
                    Upload your avatar photo for your BLACK GOLD member profile.
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#d4af37]/45 bg-[#d4af37]/10 px-3 py-1 text-[11px] font-semibold text-[#f3d27a] hover:bg-[#d4af37]/20">
                      <Camera className="h-3.5 w-3.5" />
                      <span>{photoUrl ? 'Change Photo' : 'Add Photo'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={onPhotoUpload}
                        className="sr-only"
                      />
                    </label>
                    {photoUrl && (
                      <button
                        type="button"
                        onClick={() => setProfileEdits((p) => ({ ...p, photoUrl: '' }))}
                        className="inline-flex items-center gap-1 rounded-lg border border-white/15 px-2.5 py-1 text-[11px] text-[#a8a49c] hover:text-red-300"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>Remove</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[#d4d0c8]">Full Name</label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) =>
                      setProfileEdits((p) => ({ ...p, fullName: e.target.value }))
                    }
                    className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#d4d0c8]">
                    Public Display Name
                  </label>
                  <input
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) =>
                      setProfileEdits((p) => ({ ...p, displayName: e.target.value }))
                    }
                    className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[#d4d0c8]">
                    Date of Birth (18+ Required)
                  </label>
                  <input
                    type="date"
                    required
                    value={dateOfBirth}
                    onChange={(e) =>
                      setProfileEdits((p) => ({ ...p, dateOfBirth: e.target.value }))
                    }
                    className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#d4d0c8]">
                    Mobile Number (Optional)
                  </label>
                  <input
                    type="tel"
                    value={mobileNumber}
                    onChange={(e) =>
                      setProfileEdits((p) => ({ ...p, mobileNumber: e.target.value }))
                    }
                    placeholder="+91 9876543210"
                    className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[#d4d0c8]">
                    State / Union Territory (India)
                  </label>
                  <select
                    required
                    value={stateName}
                    onChange={(e) =>
                      setProfileEdits((p) => ({ ...p, stateName: e.target.value }))
                    }
                    className="mt-1 w-full rounded-lg border border-white/15 bg-black/70 px-3 py-2 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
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
                  <label className="block text-xs font-medium text-[#d4d0c8]">City</label>
                  <input
                    type="text"
                    required
                    value={city}
                    onChange={(e) =>
                      setProfileEdits((p) => ({ ...p, city: e.target.value }))
                    }
                    placeholder="Mumbai"
                    className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                  />
                </div>
              </div>

              <label className="flex items-start gap-2.5 rounded-lg border border-white/10 bg-black/40 p-3 text-xs text-[#d4d0c8] cursor-pointer">
                <input
                  type="checkbox"
                  checked={profileTermsAccepted}
                  onChange={(e) => {
                    setProfileEdits((p) => ({ ...p, termsAccepted: e.target.checked }));
                    if (e.target.checked) setError('');
                  }}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[#d4af37]"
                />
                <span>
                  I accept the BLACK GOLD{' '}
                  <Link
                    href="/terms"
                    target="_blank"
                    className="font-semibold text-[#f3d27a] underline hover:text-white"
                  >
                    Terms &amp; Conditions
                  </Link>{' '}
                  and confirm voluntary 18+ participation before continuing account setup.
                </span>
              </label>

              <button
                type="submit"
                disabled={busy || !profileTermsAccepted}
                className="gold-cta-btn mt-2 min-h-[44px] w-full rounded-xl px-5 py-3 text-sm font-semibold disabled:opacity-50"
              >
                {busy ? 'Saving Profile...' : 'Save Profile & Continue'}
              </button>
            </form>
          )}

          {/* SCREEN: BANK DETAILS SETUP */}
          {screen === 'bank' && (
            <form onSubmit={onSaveBankDetails} className="mt-5 space-y-3.5">
              <div className="rounded-xl border border-[#d4af37]/35 bg-[#d4af37]/10 p-3.5">
                <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[#f3d27a]">
                  <div className="flex items-center gap-2">
                    <Landmark className="h-4 w-4" />
                    <span>Step 4 · Bank Account Details (Optional)</span>
                  </div>
                  <button
                    type="button"
                    onClick={onSkipBankDetails}
                    className="rounded-md border border-[#d4af37]/40 bg-black/40 px-2.5 py-1 text-[11px] font-semibold text-[#f3d27a] transition-colors hover:bg-[#d4af37]/20"
                  >
                    Skip
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-[#d4d0c8]">
                  Add your bank account details now, or skip for now and add them anytime from your
                  Dashboard.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[#d4d0c8]">
                    Account Holder Name
                  </label>
                  <input
                    type="text"
                    required
                    value={bankHolderName}
                    onChange={(e) =>
                      setBankEdits((b) => ({ ...b, bankHolderName: e.target.value }))
                    }
                    placeholder="As per bank passbook"
                    className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#d4d0c8]">CIF Number</label>
                  <input
                    type="text"
                    required
                    value={bankCifNumber}
                    onChange={(e) =>
                      setBankEdits((b) => ({ ...b, bankCifNumber: e.target.value }))
                    }
                    placeholder="e.g. 89234120941"
                    className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[#d4d0c8]">
                    Account Number
                  </label>
                  <input
                    type="text"
                    required
                    value={bankAccountNumber}
                    onChange={(e) =>
                      setBankEdits((b) => ({ ...b, bankAccountNumber: e.target.value }))
                    }
                    placeholder="Bank account number"
                    className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#d4d0c8]">IFSC Code</label>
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
                    className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base uppercase text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[#d4d0c8]">Bank Name</label>
                  <input
                    type="text"
                    required
                    value={bankName}
                    onChange={(e) =>
                      setBankEdits((b) => ({ ...b, bankName: e.target.value }))
                    }
                    placeholder="e.g. State Bank of India"
                    className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#d4d0c8]">Branch Name</label>
                  <input
                    type="text"
                    required
                    value={bankBranch}
                    onChange={(e) =>
                      setBankEdits((b) => ({ ...b, bankBranch: e.target.value }))
                    }
                    placeholder="e.g. Main Branch, Mumbai"
                    className="mt-1 w-full rounded-lg border border-white/15 bg-black/50 px-3 py-2 text-base text-[#f3f1eb] focus:border-[#d4af37] focus:outline-none sm:text-sm"
                  />
                </div>
              </div>

              <div className="flex flex-col gap-2 pt-1 sm:flex-row">
                <button
                  type="button"
                  onClick={() => switchScreen('profile')}
                  className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-black/40 px-4 py-3 text-xs font-semibold text-[#d4d0c8] hover:text-white"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Back</span>
                </button>
                <button
                  type="button"
                  onClick={onSkipBankDetails}
                  disabled={busy}
                  className="flex min-h-[44px] items-center justify-center rounded-xl border border-white/20 bg-white/5 px-4 py-3 text-xs font-semibold text-[#f3f1eb] transition-colors hover:bg-white/10 disabled:opacity-60"
                >
                  Skip for Now
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="gold-cta-btn min-h-[44px] flex-1 rounded-xl px-5 py-3 text-sm font-semibold disabled:opacity-60"
                >
                  {busy ? 'Saving Bank Details...' : 'Save & Finish'}
                </button>
              </div>
            </form>
          )}
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
