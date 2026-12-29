'use client';

import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  deleteUser,
  getAuth,
  GoogleAuthProvider,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updatePassword,
  updateProfile,
  verifyBeforeUpdateEmail,
  type User,
} from 'firebase/auth';
import { getFirestore, doc, getDocFromServer } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const envFirebaseApiKey = (process.env.NEXT_PUBLIC_FIREBASE_API_KEY || '').trim();
const effectiveFirebaseConfig = {
  ...firebaseConfig,
  apiKey:
    envFirebaseApiKey && envFirebaseApiKey !== 'PASTE_API_KEY_HERE'
      ? envFirebaseApiKey
      : firebaseConfig.apiKey,
};

const app = getApps().length ? getApp() : initializeApp(effectiveFirebaseConfig);

// Always bind explicitly to provisioned firestoreDatabaseId
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export async function signInWithGoogle() {
  return signInWithPopup(auth, googleProvider);
}

export async function registerWithEmailPassword(
  fullName: string,
  email: string,
  password: string,
): Promise<User> {
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  const safeName = fullName.trim().slice(0, 80);
  if (safeName) {
    await updateProfile(cred.user, { displayName: safeName });
  }
  await sendEmailVerification(cred.user);
  return cred.user;
}

export async function loginWithEmailPassword(email: string, password: string): Promise<User> {
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  await reload(cred.user);
  if (cred.user.emailVerified) {
    await cred.user.getIdToken(true);
  }
  return cred.user;
}

export async function resendVerificationEmail(targetUser?: User | null): Promise<void> {
  const current = targetUser ?? auth.currentUser;
  if (!current) {
    throw new Error('Please sign in first to resend your verification email.');
  }
  await reload(current);
  if (current.emailVerified) {
    await current.getIdToken(true);
    return;
  }
  await sendEmailVerification(current);
}

export async function sendPasswordReset(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email.trim());
}

export async function reloadAuthUser(targetUser?: User | null): Promise<User | null> {
  const current = targetUser ?? auth.currentUser;
  if (!current) return null;
  await reload(current);
  await current.getIdToken(true);
  return auth.currentUser ?? current;
}

export async function logOut() {
  return signOut(auth);
}

export async function deleteCurrentAuthUser(): Promise<{
  deleted: boolean;
  requiresRecentLogin: boolean;
}> {
  const current = auth.currentUser;
  if (!current) return { deleted: true, requiresRecentLogin: false };
  try {
    await deleteUser(current);
    return { deleted: true, requiresRecentLogin: false };
  } catch (err) {
    if (
      err &&
      typeof err === 'object' &&
      'code' in err &&
      (err as { code?: unknown }).code === 'auth/requires-recent-login'
    ) {
      await signOut(auth);
      return { deleted: false, requiresRecentLogin: true };
    }
    throw err;
  }
}

export async function updateCurrentUserPassword(newPassword: string): Promise<void> {
  const current = auth.currentUser;
  if (!current) {
    throw new Error('Please sign in first to update your password.');
  }
  await updatePassword(current, newPassword);
}

export async function requestEmailChange(newEmail: string): Promise<void> {
  const current = auth.currentUser;
  if (!current) {
    throw new Error('Please sign in first to change your login email.');
  }
  await verifyBeforeUpdateEmail(current, newEmail.trim());
}

export function formatFirebaseAuthError(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = String((error as { code?: unknown }).code || '');
    if (code.startsWith('auth/api-key-not-valid') || code === 'auth/invalid-api-key') {
      return 'Firebase Web API Key is not configured yet. Add NEXT_PUBLIC_FIREBASE_API_KEY in environment variables or update firebase-applet-config.json.';
    }
    switch (code) {
      case 'auth/email-already-in-use':
        return 'An account with this email already exists. Please sign in or use Forgot Password.';
      case 'auth/invalid-credential':
      case 'auth/wrong-password':
      case 'auth/user-not-found':
        return 'Invalid email or password. Please verify your details or reset your password.';
      case 'auth/invalid-email':
        return 'Please enter a valid email address.';
      case 'auth/weak-password':
        return 'Password is too weak. Please use at least 6 characters.';
      case 'auth/too-many-requests':
        return 'Too many requests. Please wait a few minutes and try again.';
      case 'auth/user-disabled':
        return 'This account has been disabled. Contact contact.blackgold.3@gmail.com for assistance.';
      case 'auth/operation-not-allowed':
        return 'Email/Password authentication is not enabled yet in Firebase Console (Authentication → Sign-in method).';
      case 'auth/popup-closed-by-user':
        return 'Google sign-in window was closed before completing.';
      case 'auth/network-request-failed':
        return 'Network error occurred. Check your connection and try again.';
      default:
        break;
    }
  }
  if (error instanceof Error) {
    return error.message;
  }
  return 'Authentication request failed. Please try again.';
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined') {
  testConnection();
}
