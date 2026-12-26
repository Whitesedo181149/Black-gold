'use client';

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, deleteCurrentAuthUser } from './firebase';
import { handleFirestoreError, OperationType } from './firestore-errors';
import {
  ADMIN_BOOTSTRAP_EMAIL,
  DEFAULT_WEBSITE_SETTINGS,
  PREVIEW_DRAWS,
  PREVIEW_WINNERS,
} from './default-cms';
import type {
  AdminLog,
  AdminUserRecord,
  AppNotification,
  DemonstrationDraw,
  DemonstrationWinner,
  PaymentTransactionRecord,
  SupportRequest,
  TicketRecord,
  UserPrivateProfile,
  UserPublic,
  UserSessionRecord,
  WebsiteSettings,
} from './types';

export function calculateAgeFromDob(dob: string): number {
  const birth = new Date(dob);
  if (Number.isNaN(birth.getTime())) return 0;
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const monthDiff = today.getMonth() - birth.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) {
    age--;
  }
  return age;
}

export async function fetchClientIpAddress(): Promise<string> {
  if (typeof window === 'undefined') return '';
  try {
    const res = await fetch('/api/auth/login-attempt', { cache: 'no-store' });
    if (!res.ok) return '';
    const data = (await res.json()) as { ip?: unknown };
    if (typeof data.ip === 'string' && data.ip && data.ip !== 'unknown') {
      return data.ip.slice(0, 64);
    }
  } catch {
    // Ignore network lookup failure
  }
  return '';
}

export async function ensureUserDocuments(
  uid: string,
  email: string,
  displayName: string,
  emailVerified: boolean,
  photoUrl?: string,
): Promise<{ publicUser: UserPublic; privateProfile: UserPrivateProfile }> {
  const publicRef = doc(db, 'users', uid);
  const privateRef = doc(db, 'users', uid, 'private', 'profile');

  try {
    const [publicSnap, privateSnap] = await Promise.all([
      getDoc(publicRef),
      getDoc(privateRef),
    ]);

    let publicUser: UserPublic;
    let privateProfile: UserPrivateProfile;
    const isBootstrapAdmin = email.toLowerCase() === ADMIN_BOOTSTRAP_EMAIL;
    const targetVerifiedStatus = emailVerified ? 'VERIFIED' : 'UNVERIFIED';

    if (!publicSnap.exists()) {
      const safeName = (displayName || email.split('@')[0] || 'Participant').slice(0, 80);
      publicUser = {
        uid,
        displayName: safeName,
        ...(photoUrl ? { photoUrl: photoUrl.slice(0, 500) } : {}),
        verifiedStatus: targetVerifiedStatus,
        accountStatus: 'ACTIVE',
        role: 'USER', // Firestore rules enforce role == 'USER' on self-create; Admin panel checks email or /admins
        isAdultConfirmed: false,
      };
      await setDoc(publicRef, {
        ...publicUser,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      if (isBootstrapAdmin) {
        publicUser.role = 'SUPER_ADMIN';
      }
    } else {
      publicUser = publicSnap.data() as UserPublic;
      if (emailVerified && publicUser.verifiedStatus !== 'VERIFIED') {
        await updateDoc(publicRef, {
          verifiedStatus: 'VERIFIED',
          updatedAt: serverTimestamp(),
        });
        publicUser = { ...publicUser, verifiedStatus: 'VERIFIED' };
      }
      if (isBootstrapAdmin) {
        publicUser = { ...publicUser, role: 'SUPER_ADMIN' };
      }
    }

    const clientIp = await fetchClientIpAddress();

    if (!privateSnap.exists()) {
      privateProfile = {
        uid,
        fullName: (displayName || email.split('@')[0] || 'Participant').slice(0, 120),
        email,
        emailVerified,
        twoFactorEnabled: false,
        ...(clientIp ? { signupIp: clientIp, lastLoginIp: clientIp } : {}),
      };
      await setDoc(privateRef, {
        ...privateProfile,
        ...(clientIp ? { lastLoginAt: serverTimestamp() } : {}),
        ...(emailVerified ? { emailVerifiedAt: serverTimestamp() } : {}),
        updatedAt: serverTimestamp(),
      });
      if (clientIp && typeof window !== 'undefined') {
        try {
          window.sessionStorage.setItem(`bg_ip_synced_${uid}`, clientIp);
        } catch {
          // Ignore storage error
        }
      }
    } else {
      privateProfile = privateSnap.data() as UserPrivateProfile;
      const syncKey = `bg_ip_synced_${uid}`;
      let alreadySyncedIp = '';
      if (typeof window !== 'undefined') {
        try {
          alreadySyncedIp = window.sessionStorage.getItem(syncKey) || '';
        } catch {
          alreadySyncedIp = '';
        }
      }

      const needsEmailVerifyUpdate = Boolean(emailVerified && !privateProfile.emailVerified);
      const needsIpUpdate = Boolean(
        emailVerified &&
          clientIp &&
          (alreadySyncedIp !== clientIp ||
            privateProfile.lastLoginIp !== clientIp ||
            !privateProfile.signupIp),
      );

      if (needsEmailVerifyUpdate || needsIpUpdate) {
        const patch: Record<string, unknown> = {
          updatedAt: serverTimestamp(),
        };
        if (needsEmailVerifyUpdate) {
          patch.emailVerified = true;
          patch.emailVerifiedAt = serverTimestamp();
        }
        if (clientIp && emailVerified) {
          patch.lastLoginIp = clientIp;
          patch.lastLoginAt = serverTimestamp();
          if (!privateProfile.signupIp) {
            patch.signupIp = clientIp;
          }
        }
        await updateDoc(privateRef, patch);
        privateProfile = {
          ...privateProfile,
          ...(needsEmailVerifyUpdate ? { emailVerified: true } : {}),
          ...(clientIp && emailVerified
            ? {
                lastLoginIp: clientIp,
                signupIp: privateProfile.signupIp || clientIp,
              }
            : {}),
        };
        if (clientIp && typeof window !== 'undefined') {
          try {
            window.sessionStorage.setItem(syncKey, clientIp);
          } catch {
            // Ignore storage error
          }
        }
      }
    }

    return { publicUser, privateProfile };
  } catch (error) {
    return handleFirestoreError(error, OperationType.WRITE, `users/${uid}`);
  }
}

export async function checkIsAdminUser(uid: string, email?: string | null): Promise<boolean> {
  if (email && email.toLowerCase() === ADMIN_BOOTSTRAP_EMAIL) {
    return true;
  }
  try {
    const adminSnap = await getDoc(doc(db, 'admins', uid));
    return adminSnap.exists();
  } catch {
    return false;
  }
}

export async function fetchWebsiteSettings(): Promise<WebsiteSettings> {
  try {
    const snap = await getDoc(doc(db, 'websiteSettings', 'main'));
    if (!snap.exists()) {
      return DEFAULT_WEBSITE_SETTINGS;
    }
    const raw = snap.data() as Partial<WebsiteSettings>;
    const merged: WebsiteSettings = { ...DEFAULT_WEBSITE_SETTINGS, ...raw };
    const hasLegacyText = (val?: string) =>
      typeof val === 'string' &&
      /social experiment|behavioral|non-monetary research|email otp|\bqr\b|qr-sealed|qr-verifiable|qr-verified/i.test(
        val,
      );

    if (
      !merged.heroHeadline ||
      merged.heroHeadline.trim() === 'Where Carbon Pressure Forges Pure Gold'
    ) {
      merged.heroHeadline = DEFAULT_WEBSITE_SETTINGS.heroHeadline;
    }
    if (hasLegacyText(merged.heroSubheadline)) {
      merged.heroSubheadline = DEFAULT_WEBSITE_SETTINGS.heroSubheadline;
    }
    if (hasLegacyText(merged.aboutTitle)) {
      merged.aboutTitle = DEFAULT_WEBSITE_SETTINGS.aboutTitle;
    }
    if (hasLegacyText(merged.aboutBody)) {
      merged.aboutBody = DEFAULT_WEBSITE_SETTINGS.aboutBody;
    }
    if (hasLegacyText(merged.footerNote)) {
      merged.footerNote = DEFAULT_WEBSITE_SETTINGS.footerNote;
    }
    merged.contactPhone = '';
    if (hasLegacyText(merged.seoDescription)) {
      merged.seoDescription = DEFAULT_WEBSITE_SETTINGS.seoDescription;
    }
    if (hasLegacyText(merged.contactAddress) || merged.contactAddress.includes('Research Collective')) {
      merged.contactAddress = DEFAULT_WEBSITE_SETTINGS.contactAddress;
    }
    if (
      merged.contactEmail === 'experiment@blackgold-demo.org' ||
      merged.contactEmail === 'support@blackgold-platform.org'
    ) {
      merged.contactEmail = DEFAULT_WEBSITE_SETTINGS.contactEmail;
    }
    if (
      Array.isArray(merged.faqs) &&
      merged.faqs.some((f) =>
        /social experiment|gambling, betting|email otp|\bqr\b/i.test(`${f.question} ${f.answer}`),
      )
    ) {
      merged.faqs = DEFAULT_WEBSITE_SETTINGS.faqs;
    }
    if (
      Array.isArray(merged.howItWorksSteps) &&
      merged.howItWorksSteps.some((s) =>
        /demonstration draw|demonstration pass|email otp|\bqr\b/i.test(`${s.title} ${s.description}`),
      )
    ) {
      merged.howItWorksSteps = DEFAULT_WEBSITE_SETTINGS.howItWorksSteps;
    }
    return merged;
  } catch (error) {
    console.warn('Using default website settings:', error);
    return DEFAULT_WEBSITE_SETTINGS;
  }
}

export async function fetchDemonstrationDraws(): Promise<DemonstrationDraw[]> {
  try {
    const q = query(collection(db, 'demonstrationDraws'), orderBy('startDate', 'desc'), limit(30));
    const snap = await getDocs(q);
    if (snap.empty) {
      return PREVIEW_DRAWS;
    }
    return snap.docs.map((d) => d.data() as DemonstrationDraw);
  } catch (error) {
    return handleFirestoreError(error, OperationType.LIST, 'demonstrationDraws');
  }
}

export async function fetchDemonstrationWinners(): Promise<DemonstrationWinner[]> {
  try {
    const q = query(collection(db, 'demonstrationWinners'), orderBy('resultDate', 'desc'), limit(60));
    const snap = await getDocs(q);
    if (snap.empty) {
      return PREVIEW_WINNERS;
    }
    return snap.docs.map((d) => d.data() as DemonstrationWinner);
  } catch (error) {
    return handleFirestoreError(error, OperationType.LIST, 'demonstrationWinners');
  }
}

export async function fetchUserTickets(uid: string): Promise<TicketRecord[]> {
  try {
    const q = query(collection(db, 'tickets'), where('userId', '==', uid), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as TicketRecord);
  } catch (error) {
    return handleFirestoreError(error, OperationType.LIST, 'tickets');
  }
}

export async function fetchUserNotifications(uid: string): Promise<AppNotification[]> {
  try {
    const userQ = query(collection(db, 'notifications'), where('userId', '==', uid), limit(50));
    const allQ = query(collection(db, 'notifications'), where('userId', '==', 'ALL'), limit(25));
    const [userSnap, allSnap] = await Promise.all([getDocs(userQ), getDocs(allQ)]);
    const merged = [
      ...userSnap.docs.map((d) => d.data() as AppNotification),
      ...allSnap.docs.map((d) => d.data() as AppNotification),
    ];
    return merged;
  } catch (error) {
    return handleFirestoreError(error, OperationType.LIST, 'notifications');
  }
}

export async function markNotificationRead(notificationId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'notifications', notificationId), { read: true });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `notifications/${notificationId}`);
  }
}

export async function updateUserProfileDetails(
  uid: string,
  payload: {
    displayName: string;
    fullName: string;
    mobileNumber: string;
    dateOfBirth: string;
    state: string;
    city: string;
    photoUrl?: string;
    twoFactorEnabled?: boolean;
    termsAccepted?: boolean;
  },
): Promise<{ isAdult: boolean }> {
  const age = payload.dateOfBirth ? calculateAgeFromDob(payload.dateOfBirth) : 0;
  if (payload.dateOfBirth && age < 18) {
    throw new Error('Only adults aged 18 years or older are eligible to participate.');
  }
  const isAdult = age >= 18;
  try {
    const batch = writeBatch(db);
    const safeDisplayName = payload.displayName.trim().slice(0, 80) || 'Participant';
    const safeFullName = payload.fullName.trim().slice(0, 120) || safeDisplayName;
    const publicPatch: Record<string, unknown> = {
      displayName: safeDisplayName,
      isAdultConfirmed: isAdult,
      updatedAt: serverTimestamp(),
    };
    if (typeof payload.photoUrl === 'string' && payload.photoUrl.length <= 100000) {
      publicPatch.photoUrl = payload.photoUrl;
    }
    batch.update(doc(db, 'users', uid), publicPatch);
    batch.update(doc(db, 'users', uid, 'private', 'profile'), {
      fullName: safeFullName,
      mobileNumber: payload.mobileNumber.trim().slice(0, 30),
      dateOfBirth: payload.dateOfBirth.trim().slice(0, 20),
      state: payload.state.trim().slice(0, 80),
      city: payload.city.trim().slice(0, 80),
      ...(typeof payload.termsAccepted === 'boolean'
        ? { termsAccepted: payload.termsAccepted }
        : {}),
      ...(typeof payload.twoFactorEnabled === 'boolean'
        ? { twoFactorEnabled: payload.twoFactorEnabled }
        : {}),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    return { isAdult };
  } catch (error) {
    return handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
  }
}

export interface BankDetailsInput {
  bankHolderName: string;
  bankCifNumber: string;
  bankAccountNumber: string;
  bankIfscCode: string;
  bankName: string;
  bankBranch: string;
}

export async function updateUserBankDetails(
  uid: string,
  payload: BankDetailsInput,
): Promise<void> {
  const bankHolderName = payload.bankHolderName.trim().slice(0, 120);
  const bankCifNumber = payload.bankCifNumber.trim().slice(0, 40);
  const bankAccountNumber = payload.bankAccountNumber.trim().slice(0, 40);
  const bankIfscCode = payload.bankIfscCode.trim().toUpperCase().slice(0, 20);
  const bankName = payload.bankName.trim().slice(0, 120);
  const bankBranch = payload.bankBranch.trim().slice(0, 120);

  if (
    !bankHolderName ||
    !bankCifNumber ||
    !bankAccountNumber ||
    !bankIfscCode ||
    !bankName ||
    !bankBranch
  ) {
    throw new Error(
      'All bank details (Holder Name, CIF Number, Account Number, IFSC Code, Bank Name, and Branch) are required.',
    );
  }

  try {
    const clientIp = await fetchClientIpAddress();
    await updateDoc(doc(db, 'users', uid, 'private', 'profile'), {
      bankHolderName,
      bankCifNumber,
      bankAccountNumber,
      bankIfscCode,
      bankName,
      bankBranch,
      ...(clientIp ? { bankUpdatedIp: clientIp } : {}),
      bankUpdatedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    return handleFirestoreError(error, OperationType.UPDATE, `users/${uid}/private/profile`);
  }
}

export async function deleteAllUserAccountData(
  uid: string,
): Promise<{ authDeleted: boolean; requiresRecentLogin: boolean }> {
  try {
    const batch = writeBatch(db);

    try {
      const supportSnap = await getDocs(
        query(collection(db, 'supportRequests'), where('userId', '==', uid), limit(100)),
      );
      supportSnap.docs.forEach((d) => batch.delete(d.ref));
    } catch {
      // Unverified users cannot create supportRequests; ignore list failure
    }

    try {
      const notifSnap = await getDocs(
        query(collection(db, 'notifications'), where('userId', '==', uid), limit(100)),
      );
      notifSnap.docs.forEach((d) => batch.delete(d.ref));
    } catch {
      // Ignore if user has no list permission on notifications
    }

    batch.delete(doc(db, 'users', uid, 'private', 'profile'));
    batch.delete(doc(db, 'users', uid));
    await batch.commit();

    const authOutcome = await deleteCurrentAuthUser();
    return {
      authDeleted: authOutcome.deleted,
      requiresRecentLogin: authOutcome.requiresRecentLogin,
    };
  } catch (error) {
    return handleFirestoreError(error, OperationType.DELETE, `users/${uid}`);
  }
}

// Legacy custom OTP helpers removed in favor of Firebase Authentication Email Verification.

export interface TicketPaymentInput {
  method: string;
  ref: string;
  amount: number;
  currency: string;
  youpiOrderId?: string;
  youpiPaymentId?: string;
  utrNumber?: string;
}

export async function enterDemonstrationDraw(
  uid: string,
  drawId: string,
  displayName: string,
  payment?: TicketPaymentInput,
  quantity = 1,
): Promise<{
  ticket: TicketRecord;
  tickets: TicketRecord[];
  drawClosedAutomatically: boolean;
}> {
  const safeDisplayName = (displayName || 'Participant').trim().slice(0, 80);
  const safeQty = Number.isFinite(quantity) ? Math.floor(quantity) : 1;
  if (safeQty < 1 || safeQty > 10) {
    throw new Error('You can purchase between 1 and 10 tickets per transaction.');
  }

  const drawRef = doc(db, 'demonstrationDraws', drawId);
  const entryId = `${drawId}_${uid}`;
  const entryRef = doc(db, 'demonstrationEntries', entryId);
  const counterRef = doc(db, 'counters', 'tickets');
  const orderIdForTx = payment?.youpiOrderId?.trim().slice(0, 128) || '';
  const txRef = orderIdForTx ? doc(db, 'paymentTransactions', orderIdForTx) : null;

  try {
    const outcome = await runTransaction(db, async (tx) => {
      const [drawSnap, existingEntrySnap, counterSnap, paymentTxSnap] = await Promise.all([
        tx.get(drawRef),
        tx.get(entryRef),
        tx.get(counterRef),
        txRef ? tx.get(txRef) : Promise.resolve(null),
      ]);

      // Idempotency guard: if tickets were already issued for this YouPI PG order, do NOT duplicate!
      if (paymentTxSnap && paymentTxSnap.exists()) {
        const existingTx = paymentTxSnap.data() as PaymentTransactionRecord;
        if (
          existingTx.ticketsIssued &&
          Array.isArray(existingTx.issuedTicketIds) &&
          existingTx.issuedTicketIds.length > 0
        ) {
          const restoredTickets = await Promise.all(
            existingTx.issuedTicketIds.map(async (tid) => {
              const tSnap = await tx.get(doc(db, 'tickets', tid));
              return tSnap.exists() ? (tSnap.data() as TicketRecord) : null;
            }),
          );
          const validRestored = restoredTickets.filter((t): t is TicketRecord => Boolean(t));
          if (validRestored.length > 0) {
            return {
              ticket: validRestored[0],
              tickets: validRestored,
              drawClosedAutomatically: false,
              idempotentReplay: true,
            };
          }
        }
      }

      if (!drawSnap.exists()) {
        throw new Error('Draw not found. Ask an Admin to initialize live draws.');
      }

      const prevUserCount = existingEntrySnap.exists()
        ? Math.max(1, Number(existingEntrySnap.data().ticketCount || 1))
        : 0;

      if (prevUserCount >= 10) {
        throw new Error('Maximum 10 tickets per user allowed for a single draw.');
      }
      if (prevUserCount + safeQty > 10) {
        throw new Error(
          `Maximum 10 tickets per user allowed for a single draw. You can buy up to ${10 - prevUserCount} more ticket(s).`,
        );
      }

      const draw = drawSnap.data() as DemonstrationDraw;
      if (draw.status !== 'ACTIVE') {
        throw new Error(`This draw is currently ${draw.status} and not accepting entries.`);
      }
      if (draw.currentEntries + safeQty > draw.maxEntries) {
        const slotsLeft = Math.max(0, draw.maxEntries - draw.currentEntries);
        throw new Error(
          slotsLeft === 0
            ? 'This draw has reached its maximum ticket capacity.'
            : `Only ${slotsLeft} ticket slot(s) remaining in this draw.`,
        );
      }

      const expectedPrice = typeof draw.ticketPrice === 'number' ? draw.ticketPrice : 0;
      const expectedCurrency = draw.currency || 'INR';
      const paidAmount = typeof payment?.amount === 'number' ? payment.amount : 0;
      if (expectedPrice > 0 && paidAmount < expectedPrice * safeQty) {
        throw new Error(
          `Full ticket payment of ${expectedCurrency} ${expectedPrice * safeQty} is required for ${safeQty} ticket(s).`,
        );
      }

      const prevCount = counterSnap.exists() ? Number(counterSnap.data().count || 0) : 0;
      const nextCount = prevCount + safeQty;
      const newEntries = draw.currentEntries + safeQty;
      const reachedLimit = newEntries >= draw.maxEntries;
      const countdownEndsAtMs = reachedLimit
        ? Date.now() + 2 * 60 * 60 * 1000
        : draw.countdownEndsAtMs;

      if (counterSnap.exists()) {
        tx.update(counterRef, { count: nextCount });
      } else {
        tx.set(counterRef, { count: nextCount });
      }

      const drawUpdate: Record<string, unknown> = {
        currentEntries: newEntries,
        status: reachedLimit ? 'RESULT_PENDING' : 'ACTIVE',
        updatedAt: serverTimestamp(),
      };
      if (reachedLimit) {
        drawUpdate.lockedAt = serverTimestamp();
        drawUpdate.countdownEndsAtMs = countdownEndsAtMs;
      }
      tx.update(drawRef, drawUpdate);

      const batchTicketIds: string[] = [];
      const createdTickets: TicketRecord[] = [];
      const youpiOrderId = payment?.youpiOrderId?.trim().slice(0, 80);
      const youpiPaymentId = payment?.youpiPaymentId?.trim().slice(0, 80);
      const utrNumber = payment?.utrNumber?.trim().slice(0, 40);
      const paymentMethod =
        payment?.method?.trim().slice(0, 40) || (expectedPrice > 0 ? 'YOUPI_UPI' : 'FREE');

      for (let i = 1; i <= safeQty; i++) {
        const seqNum = prevCount + i;
        const ticketId = `BG-DEMO-${String(seqNum).padStart(6, '0')}`;
        batchTicketIds.push(ticketId);

        const qrPayload = JSON.stringify({
          platform: 'BLACK_GOLD',
          ticketId,
          drawId,
          amount: expectedPrice,
          currency: expectedCurrency,
          ...(utrNumber ? { utr: utrNumber } : youpiPaymentId ? { ypi: youpiPaymentId } : {}),
          issuedAt: new Date().toISOString(),
        }).slice(0, 400);

        const paymentRef =
          payment?.ref?.trim().slice(0, 80) ||
          utrNumber ||
          youpiPaymentId ||
          (expectedPrice > 0 ? `PAY-${ticketId}` : `FREE-${ticketId}`);

        const ticketRecord: TicketRecord = {
          ticketId,
          userId: uid,
          drawId,
          drawName: draw.name,
          displayName: safeDisplayName,
          ticketStatus: 'ACTIVE',
          resultStatus: 'PENDING',
          qrPayload,
          ticketPrice: expectedPrice,
          currency: expectedCurrency,
          paymentMethod,
          paymentRef,
          paymentStatus: expectedPrice > 0 ? 'PAID' : 'FREE',
          ...(youpiOrderId ? { youpiOrderId } : {}),
          ...(youpiPaymentId ? { youpiPaymentId } : {}),
          ...(utrNumber ? { utrNumber } : {}),
        };

        createdTickets.push(ticketRecord);
        tx.set(doc(db, 'tickets', ticketId), {
          ...ticketRecord,
          entryDate: serverTimestamp(),
        });
      }

      const newUserTotalCount = prevUserCount + safeQty;
      if (existingEntrySnap.exists()) {
        tx.update(entryRef, {
          ticketId: batchTicketIds[0],
          displayName: safeDisplayName,
          ticketCount: newUserTotalCount,
          lastBatchTickets: batchTicketIds,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(entryRef, {
          entryId,
          userId: uid,
          drawId,
          ticketId: batchTicketIds[0],
          displayName: safeDisplayName,
          ticketCount: newUserTotalCount,
          lastBatchTickets: batchTicketIds,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      if (txRef && paymentTxSnap && paymentTxSnap.exists()) {
        tx.update(txRef, {
          status: 'PAYMENT_SUCCESSFUL',
          paymentMethod,
          ...(youpiPaymentId ? { youpiPaymentId } : {}),
          ...(utrNumber ? { utrNumber } : {}),
          ticketsIssued: true,
          issuedTicketIds: batchTicketIds,
          lastReconciledAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      return {
        ticket: createdTickets[0],
        tickets: createdTickets,
        drawClosedAutomatically: reachedLimit,
        idempotentReplay: false,
      };
    });

    if (!outcome.idempotentReplay) {
      // Best-effort user notification
      const notifId = `ntf-${Date.now()}-${uid.slice(0, 8)}`;
      const ticketSummary =
        outcome.tickets.length > 1
          ? `${outcome.tickets.length} tickets (${outcome.tickets[0].ticketId} – ${outcome.tickets[outcome.tickets.length - 1].ticketId})`
          : `Ticket ${outcome.ticket.ticketId}`;

      await setDoc(doc(db, 'notifications', notifId), {
        notificationId: notifId,
        userId: uid,
        title: outcome.drawClosedAutomatically
          ? `${ticketSummary} Purchased & Draw Capacity Reached`
          : `${ticketSummary} Purchased & Confirmed`,
        message: outcome.drawClosedAutomatically
          ? `${ticketSummary} generated. Draw ${drawId} reached 100% capacity and entered the 2-hour verification countdown.`
          : `${ticketSummary} for ${outcome.ticket.drawName} confirmed.`,
        type: 'DRAW_UPDATE',
        read: false,
        createdAt: serverTimestamp(),
      });
    }

    return {
      ticket: outcome.ticket,
      tickets: outcome.tickets,
      drawClosedAutomatically: outcome.drawClosedAutomatically,
    };
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('Maximum 10 tickets') ||
        error.message.includes('between 1 and 10') ||
        error.message.includes('not found') ||
        error.message.includes('currently') ||
        error.message.includes('maximum') ||
        error.message.includes('slot') ||
        error.message.includes('payment'))
    ) {
      throw error;
    }
    return handleFirestoreError(error, OperationType.WRITE, `demonstrationDraws/${drawId}`);
  }
}

export async function submitSupportRequest(
  uid: string,
  email: string,
  subject: string,
  message: string,
): Promise<string> {
  const requestId = `sup-${Date.now()}-${uid.slice(0, 6)}`;
  try {
    await setDoc(doc(db, 'supportRequests', requestId), {
      requestId,
      userId: uid,
      email,
      subject: subject.trim().slice(0, 160),
      message: message.trim().slice(0, 2000),
      status: 'OPEN',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return requestId;
  } catch (error) {
    return handleFirestoreError(error, OperationType.CREATE, `supportRequests/${requestId}`);
  }
}

export async function fetchUserSupportRequests(uid: string): Promise<SupportRequest[]> {
  try {
    const q = query(collection(db, 'supportRequests'), where('userId', '==', uid), limit(30));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as SupportRequest);
  } catch (error) {
    return handleFirestoreError(error, OperationType.LIST, 'supportRequests');
  }
}

// --- Admin Operations ---

export async function logAdminAction(
  actorUid: string,
  actorEmail: string,
  action: string,
  targetType: string,
  targetId: string,
  details: string,
): Promise<void> {
  const logId = `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  try {
    await setDoc(doc(db, 'adminLogs', logId), {
      logId,
      actorUid,
      actorEmail,
      action: action.slice(0, 120),
      targetType: targetType.slice(0, 60),
      targetId: targetId.slice(0, 128),
      details: details.slice(0, 1000),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    console.error('Failed to record admin log:', error);
  }
}

export async function seedInitialPlatformData(actorUid: string, actorEmail: string): Promise<void> {
  try {
    const batch = writeBatch(db);

    batch.set(doc(db, 'websiteSettings', 'main'), {
      ...DEFAULT_WEBSITE_SETTINGS,
      updatedAt: serverTimestamp(),
    });

    const counterRef = doc(db, 'counters', 'tickets');
    const counterSnap = await getDoc(counterRef);
    if (!counterSnap.exists()) {
      batch.set(counterRef, { count: 14900 });
    }

    const drawSnaps = await Promise.all(
      PREVIEW_DRAWS.map((draw) => getDoc(doc(db, 'demonstrationDraws', draw.drawId))),
    );
    PREVIEW_DRAWS.forEach((draw, idx) => {
      const drawRef = doc(db, 'demonstrationDraws', draw.drawId);
      if (drawSnaps[idx].exists()) {
        batch.update(drawRef, {
          ...draw,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(drawRef, {
          ...draw,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });

    for (const win of PREVIEW_WINNERS) {
      batch.set(doc(db, 'demonstrationWinners', win.winnerId), {
        ...win,
        resultDate: serverTimestamp(),
      });
    }

    await batch.commit();
    await logAdminAction(
      actorUid,
      actorEmail,
      'SEED_PLATFORM_DATA',
      'SYSTEM',
      'initial-seed',
      'Initialized CMS settings, sequential ticket counter, 3 demonstration draws, and founding simulated winners.',
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'websiteSettings/main');
  }
}

export async function saveWebsiteSettings(
  settings: WebsiteSettings,
  actorUid: string,
  actorEmail: string,
): Promise<void> {
  try {
    const cleanSettings = {
      siteName: (settings.siteName || DEFAULT_WEBSITE_SETTINGS.siteName).slice(0, 80),
      tagline: (settings.tagline || DEFAULT_WEBSITE_SETTINGS.tagline).slice(0, 160),
      logoUrl: (settings.logoUrl ?? '').slice(0, 200000),
      backgroundImageUrl: (settings.backgroundImageUrl ?? '').slice(0, 200000),
      heroHeadline: (settings.heroHeadline || DEFAULT_WEBSITE_SETTINGS.heroHeadline).slice(0, 200),
      heroSubheadline: (settings.heroSubheadline || DEFAULT_WEBSITE_SETTINGS.heroSubheadline).slice(0, 600),
      heroTicketPreviewCode: (settings.heroTicketPreviewCode || 'BG-DEMO-000001').slice(0, 60),
      aboutTitle: (settings.aboutTitle || DEFAULT_WEBSITE_SETTINGS.aboutTitle).slice(0, 160),
      aboutBody: (settings.aboutBody || DEFAULT_WEBSITE_SETTINGS.aboutBody).slice(0, 4000),
      howItWorksSteps: Array.isArray(settings.howItWorksSteps) ? settings.howItWorksSteps.slice(0, 8) : [],
      faqs: Array.isArray(settings.faqs) ? settings.faqs.slice(0, 20) : [],
      contactEmail: (settings.contactEmail || DEFAULT_WEBSITE_SETTINGS.contactEmail).slice(0, 160),
      contactPhone: '',
      contactAddress: (settings.contactAddress || DEFAULT_WEBSITE_SETTINGS.contactAddress).slice(0, 200),
      footerNote: (settings.footerNote || DEFAULT_WEBSITE_SETTINGS.footerNote).slice(0, 400),
      seoTitle: (settings.seoTitle || DEFAULT_WEBSITE_SETTINGS.seoTitle).slice(0, 120),
      seoDescription: (settings.seoDescription || DEFAULT_WEBSITE_SETTINGS.seoDescription).slice(0, 300),
      themeAccent: (settings.themeAccent || '#d4af37').slice(0, 40),
      youpiPayeeVpa: (settings.youpiPayeeVpa || '').trim().slice(0, 160),
      youpiPayeeName: (settings.youpiPayeeName || 'BLACK GOLD').trim().slice(0, 80),
      socialLinks: Array.isArray(settings.socialLinks) ? settings.socialLinks.slice(0, 10) : [],
      updatedAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'websiteSettings', 'main'), cleanSettings);
    await logAdminAction(
      actorUid,
      actorEmail,
      'UPDATE_CMS_SETTINGS',
      'websiteSettings',
      'main',
      `Updated CMS configuration (${cleanSettings.siteName}).`,
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'websiteSettings/main');
  }
}

export async function saveDemonstrationDraw(
  draw: DemonstrationDraw,
  actorUid: string,
  actorEmail: string,
  isNew: boolean,
): Promise<void> {
  try {
    const ref = doc(db, 'demonstrationDraws', draw.drawId);
    const existingSnap = await getDoc(ref);
    const parsedCloseMs = draw.closingTime ? Date.parse(draw.closingTime) : NaN;
    const computedCountdown =
      draw.countdownEndsAtMs ?? (!Number.isNaN(parsedCloseMs) ? parsedCloseMs : undefined);

    const payload: Record<string, unknown> = {
      drawId: draw.drawId,
      name: draw.name,
      description: draw.description ?? '',
      prizeTitle: draw.prizeTitle,
      prizeDescription: draw.prizeDescription,
      prizeImageUrl: draw.prizeImageUrl,
      ticketPrice: typeof draw.ticketPrice === 'number' ? draw.ticketPrice : 199,
      currency: draw.currency || 'INR',
      maxEntries: draw.maxEntries,
      currentEntries: draw.currentEntries,
      startDate: draw.startDate,
      ...(draw.closingTime ? { closingTime: draw.closingTime } : {}),
      ...(draw.finalResultTime ? { finalResultTime: draw.finalResultTime } : {}),
      status: draw.status,
      ...(computedCountdown ? { countdownEndsAtMs: computedCountdown } : {}),
      ...(draw.auditHash ? { auditHash: draw.auditHash } : {}),
      updatedAt: serverTimestamp(),
    };

    if (!existingSnap.exists()) {
      await setDoc(ref, {
        ...payload,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, payload);
    }
    await logAdminAction(
      actorUid,
      actorEmail,
      isNew || !existingSnap.exists() ? 'CREATE_DRAW' : 'UPDATE_DRAW',
      'demonstrationDraws',
      draw.drawId,
      `${isNew ? 'Created' : 'Updated'} draw "${draw.name}" (Price: ${payload.currency} ${payload.ticketPrice}, ${draw.status}, ${draw.currentEntries}/${draw.maxEntries}).`,
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `demonstrationDraws/${draw.drawId}`);
  }
}

export async function deleteDemonstrationDraw(
  drawId: string,
  actorUid: string,
  actorEmail: string,
): Promise<void> {
  try {
    const existingAll = await getDocs(query(collection(db, 'demonstrationDraws'), limit(30)));
    if (existingAll.empty) {
      const batch = writeBatch(db);
      for (const p of PREVIEW_DRAWS) {
        if (p.drawId !== drawId) {
          batch.set(doc(db, 'demonstrationDraws', p.drawId), {
            ...p,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }
      await batch.commit();
    } else {
      await deleteDoc(doc(db, 'demonstrationDraws', drawId));
    }
    await logAdminAction(
      actorUid,
      actorEmail,
      'DELETE_DRAW',
      'demonstrationDraws',
      drawId,
      `Deleted demonstration draw ${drawId}.`,
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `demonstrationDraws/${drawId}`);
  }
}

export async function adminFetchAllUsers(): Promise<
  Array<{ pub: UserPublic; priv?: UserPrivateProfile }>
> {
  try {
    const q = query(collection(db, 'users'), limit(100));
    const snap = await getDocs(q);
    const results = await Promise.all(
      snap.docs.map(async (d) => {
        const pub = d.data() as UserPublic;
        try {
          const privSnap = await getDoc(doc(db, 'users', pub.uid, 'private', 'profile'));
          return {
            pub,
            priv: privSnap.exists() ? (privSnap.data() as UserPrivateProfile) : undefined,
          };
        } catch {
          return { pub };
        }
      }),
    );
    return results;
  } catch (error) {
    return handleFirestoreError(error, OperationType.LIST, 'users');
  }
}

export async function adminUpdateUserStatus(
  targetUid: string,
  accountStatus: 'ACTIVE' | 'SUSPENDED',
  verifiedStatus: 'UNVERIFIED' | 'PENDING_OTP' | 'VERIFIED',
  actorUid: string,
  actorEmail: string,
): Promise<void> {
  try {
    await updateDoc(doc(db, 'users', targetUid), {
      accountStatus,
      verifiedStatus,
      updatedAt: serverTimestamp(),
    });
    await logAdminAction(
      actorUid,
      actorEmail,
      'UPDATE_USER_STATUS',
      'users',
      targetUid,
      `Set accountStatus=${accountStatus}, verifiedStatus=${verifiedStatus}.`,
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${targetUid}`);
  }
}

export async function adminFetchAllTickets(): Promise<TicketRecord[]> {
  try {
    const q = query(collection(db, 'tickets'), limit(1000));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as TicketRecord);
  } catch (error) {
    return handleFirestoreError(error, OperationType.LIST, 'tickets');
  }
}

export async function adminGiftFreeTickets(params: {
  targetUid: string;
  targetDisplayName: string;
  drawId: string;
  quantity: number;
  giftNote?: string;
  actorUid: string;
  actorEmail: string;
}): Promise<{ tickets: TicketRecord[]; drawClosedAutomatically: boolean }> {
  const { targetUid, targetDisplayName, drawId, quantity, giftNote, actorUid, actorEmail } = params;
  const safeDisplayName = (targetDisplayName || 'Participant').trim().slice(0, 80);
  const safeQty = Number.isFinite(quantity) ? Math.floor(quantity) : 1;
  const safeNote = (giftNote || '').trim().slice(0, 200);

  if (!targetUid) {
    throw new Error('Please select a recipient user first.');
  }
  if (!drawId) {
    throw new Error('Please select an active draw first.');
  }
  if (safeQty < 1 || safeQty > 10) {
    throw new Error('You can gift between 1 and 10 tickets per user per draw.');
  }

  const drawRef = doc(db, 'demonstrationDraws', drawId);
  const entryId = `${drawId}_${targetUid}`;
  const entryRef = doc(db, 'demonstrationEntries', entryId);
  const counterRef = doc(db, 'counters', 'tickets');

  try {
    const outcome = await runTransaction(db, async (tx) => {
      const [drawSnap, existingEntrySnap, counterSnap] = await Promise.all([
        tx.get(drawRef),
        tx.get(entryRef),
        tx.get(counterRef),
      ]);

      if (!drawSnap.exists()) {
        throw new Error('Selected draw does not exist in Firestore yet.');
      }

      const draw = drawSnap.data() as DemonstrationDraw;
      if (draw.status !== 'ACTIVE') {
        throw new Error(
          `Draw "${draw.name}" is currently ${draw.status}. Activate booking first before gifting tickets.`,
        );
      }

      const prevUserCount = existingEntrySnap.exists()
        ? Math.max(1, Number(existingEntrySnap.data().ticketCount || 1))
        : 0;

      if (prevUserCount >= 10) {
        throw new Error(`${safeDisplayName} already has the maximum 10 tickets in this draw.`);
      }
      if (prevUserCount + safeQty > 10) {
        throw new Error(
          `${safeDisplayName} already owns ${prevUserCount} ticket(s) in this draw. You can gift at most ${10 - prevUserCount} more.`,
        );
      }
      if (draw.currentEntries + safeQty > draw.maxEntries) {
        const slotsLeft = Math.max(0, draw.maxEntries - draw.currentEntries);
        throw new Error(
          slotsLeft === 0
            ? 'This draw has reached maximum capacity. Increase max entries first.'
            : `Only ${slotsLeft} ticket slot(s) remaining in this draw.`,
        );
      }

      const prevCount = counterSnap.exists() ? Number(counterSnap.data().count || 0) : 0;
      const nextCount = prevCount + safeQty;
      const newEntries = draw.currentEntries + safeQty;
      const reachedLimit = newEntries >= draw.maxEntries;
      const countdownEndsAtMs = reachedLimit
        ? Date.now() + 2 * 60 * 60 * 1000
        : draw.countdownEndsAtMs;

      if (counterSnap.exists()) {
        tx.update(counterRef, { count: nextCount });
      } else {
        tx.set(counterRef, { count: nextCount });
      }

      const drawUpdate: Record<string, unknown> = {
        currentEntries: newEntries,
        status: reachedLimit ? 'RESULT_PENDING' : 'ACTIVE',
        updatedAt: serverTimestamp(),
      };
      if (reachedLimit) {
        drawUpdate.lockedAt = serverTimestamp();
        drawUpdate.countdownEndsAtMs = countdownEndsAtMs;
      }
      tx.update(drawRef, drawUpdate);

      const expectedCurrency = draw.currency || 'INR';
      const batchTicketIds: string[] = [];
      const createdTickets: TicketRecord[] = [];
      const giftRef = `GIFT-${Date.now().toString(36).toUpperCase()}`.slice(0, 40);

      for (let i = 1; i <= safeQty; i++) {
        const seqNum = prevCount + i;
        const ticketId = `BG-DEMO-${String(seqNum).padStart(6, '0')}`;
        batchTicketIds.push(ticketId);

        const qrPayload = JSON.stringify({
          platform: 'BLACK_GOLD',
          ticketId,
          drawId,
          amount: 0,
          currency: expectedCurrency,
          gift: 'ADMIN_GIFT',
          issuedAt: new Date().toISOString(),
        }).slice(0, 400);

        const ticketRecord: TicketRecord = {
          ticketId,
          userId: targetUid,
          drawId,
          drawName: draw.name,
          displayName: safeDisplayName,
          ticketStatus: 'ACTIVE',
          resultStatus: 'PENDING',
          qrPayload,
          ticketPrice: 0,
          currency: expectedCurrency,
          paymentMethod: 'ADMIN_GIFT',
          paymentRef: `${giftRef}-${i}`.slice(0, 80),
          paymentStatus: 'FREE',
        };

        createdTickets.push(ticketRecord);
        tx.set(doc(db, 'tickets', ticketId), {
          ...ticketRecord,
          entryDate: serverTimestamp(),
        });
      }

      const newUserTotalCount = prevUserCount + safeQty;
      if (existingEntrySnap.exists()) {
        tx.update(entryRef, {
          ticketId: batchTicketIds[0],
          displayName: safeDisplayName,
          ticketCount: newUserTotalCount,
          lastBatchTickets: batchTicketIds,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(entryRef, {
          entryId,
          userId: targetUid,
          drawId,
          ticketId: batchTicketIds[0],
          displayName: safeDisplayName,
          ticketCount: newUserTotalCount,
          lastBatchTickets: batchTicketIds,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      return {
        tickets: createdTickets,
        drawName: draw.name,
        drawClosedAutomatically: reachedLimit,
      };
    });

    const ticketSummary =
      outcome.tickets.length > 1
        ? `${outcome.tickets.length} complimentary tickets (${outcome.tickets[0].ticketId} – ${outcome.tickets[outcome.tickets.length - 1].ticketId})`
        : `Complimentary ticket ${outcome.tickets[0].ticketId}`;

    const notifId = `ntf-gift-${Date.now()}-${targetUid.slice(0, 6)}`;
    await setDoc(doc(db, 'notifications', notifId), {
      notificationId: notifId,
      userId: targetUid,
      title: 'Free Ticket Gifted by Admin!',
      message: `${ticketSummary} added for free to your account for "${outcome.drawName}".${safeNote ? ` Note: ${safeNote}` : ''}`,
      type: 'ADMIN',
      read: false,
      createdAt: serverTimestamp(),
    });

    await logAdminAction(
      actorUid,
      actorEmail,
      'GIFT_FREE_TICKET',
      'tickets',
      targetUid,
      `Gifted ${safeQty} free ticket(s) (${outcome.tickets.map((t) => t.ticketId).join(', ')}) to ${safeDisplayName} (${targetUid}) for draw ${drawId}.${safeNote ? ` Reason: ${safeNote}` : ''}`,
    );

    return {
      tickets: outcome.tickets,
      drawClosedAutomatically: outcome.drawClosedAutomatically,
    };
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('Maximum') ||
        error.message.includes('already owns') ||
        error.message.includes('already has') ||
        error.message.includes('remaining') ||
        error.message.includes('capacity') ||
        error.message.includes('currently') ||
        error.message.includes('select') ||
        error.message.includes('exist'))
    ) {
      throw error;
    }
    return handleFirestoreError(error, OperationType.WRITE, `tickets`);
  }
}

export async function adminIssuePaidTicketsForOrder(params: {
  orderId: string;
  utrNumber?: string;
  youpiPaymentId?: string;
  actorUid: string;
  actorEmail: string;
}): Promise<{ tickets: TicketRecord[]; alreadyIssued: boolean; drawClosedAutomatically: boolean }> {
  const { orderId, utrNumber, youpiPaymentId, actorUid, actorEmail } = params;
  const txRef = doc(db, 'paymentTransactions', orderId);
  const counterRef = doc(db, 'counters', 'tickets');

  try {
    const outcome = await runTransaction(db, async (tx) => {
      const paymentSnap = await tx.get(txRef);
      if (!paymentSnap.exists()) {
        throw new Error(`Order ${orderId} not found.`);
      }
      const order = paymentSnap.data() as PaymentTransactionRecord;
      if (
        order.ticketsIssued &&
        Array.isArray(order.issuedTicketIds) &&
        order.issuedTicketIds.length > 0
      ) {
        const existingTickets = await Promise.all(
          order.issuedTicketIds.map(async (tid) => {
            const s = await tx.get(doc(db, 'tickets', tid));
            return s.exists() ? (s.data() as TicketRecord) : null;
          }),
        );
        return {
          tickets: existingTickets.filter((t): t is TicketRecord => Boolean(t)),
          alreadyIssued: true,
          drawClosedAutomatically: false,
          userId: order.userId,
          drawName: order.drawName,
          drawId: order.drawId,
        };
      }

      const drawRef = doc(db, 'demonstrationDraws', order.drawId);
      const entryId = `${order.drawId}_${order.userId}`;
      const entryRef = doc(db, 'demonstrationEntries', entryId);
      const [drawSnap, existingEntrySnap, counterSnap] = await Promise.all([
        tx.get(drawRef),
        tx.get(entryRef),
        tx.get(counterRef),
      ]);

      if (!drawSnap.exists()) {
        throw new Error(`Draw ${order.drawId} no longer exists.`);
      }
      const draw = drawSnap.data() as DemonstrationDraw;
      const qty = Math.max(1, Math.min(10, Math.floor(order.quantity || 1)));
      const prevUserCount = existingEntrySnap.exists()
        ? Math.max(1, Number(existingEntrySnap.data().ticketCount || 1))
        : 0;
      if (prevUserCount + qty > 10) {
        throw new Error(
          `User already owns ${prevUserCount}/10 tickets in this draw; cannot issue ${qty} more.`,
        );
      }
      if (draw.currentEntries + qty > draw.maxEntries) {
        throw new Error('Draw capacity reached; refund this UPI payment instead.');
      }

      const prevCount = counterSnap.exists() ? Number(counterSnap.data().count || 0) : 0;
      const nextCount = prevCount + qty;
      const newEntries = draw.currentEntries + qty;
      const reachedLimit = newEntries >= draw.maxEntries;
      const countdownEndsAtMs = reachedLimit
        ? Date.now() + 2 * 60 * 60 * 1000
        : draw.countdownEndsAtMs;

      if (counterSnap.exists()) {
        tx.update(counterRef, { count: nextCount });
      } else {
        tx.set(counterRef, { count: nextCount });
      }

      const drawUpdate: Record<string, unknown> = {
        currentEntries: newEntries,
        status: reachedLimit ? 'RESULT_PENDING' : draw.status,
        updatedAt: serverTimestamp(),
      };
      if (reachedLimit) {
        drawUpdate.lockedAt = serverTimestamp();
        drawUpdate.countdownEndsAtMs = countdownEndsAtMs;
      }
      tx.update(drawRef, drawUpdate);

      const safeUtr = (utrNumber || order.utrNumber || '').trim().slice(0, 40);
      const safePaymentId = (youpiPaymentId || order.youpiPaymentId || safeUtr || orderId)
        .trim()
        .slice(0, 80);
      const safeDisplayName = (order.displayName || 'Participant').trim().slice(0, 80);
      const expectedCurrency = order.currency || draw.currency || 'INR';
      const batchTicketIds: string[] = [];
      const createdTickets: TicketRecord[] = [];

      for (let i = 1; i <= qty; i++) {
        const seqNum = prevCount + i;
        const ticketId = `BG-DEMO-${String(seqNum).padStart(6, '0')}`;
        batchTicketIds.push(ticketId);

        const qrPayload = JSON.stringify({
          platform: 'BLACK_GOLD',
          ticketId,
          drawId: order.drawId,
          amount: order.unitPrice,
          currency: expectedCurrency,
          ...(safeUtr ? { utr: safeUtr } : { ypi: safePaymentId }),
          issuedAt: new Date().toISOString(),
        }).slice(0, 400);

        const ticketRecord: TicketRecord = {
          ticketId,
          userId: order.userId,
          drawId: order.drawId,
          drawName: order.drawName || draw.name,
          displayName: safeDisplayName,
          ticketStatus: 'ACTIVE',
          resultStatus: 'PENDING',
          qrPayload,
          ticketPrice: order.unitPrice,
          currency: expectedCurrency,
          paymentMethod: order.paymentMethod || 'YOUPI_UPI',
          paymentRef: (safeUtr || safePaymentId).slice(0, 80),
          paymentStatus: 'PAID',
          youpiOrderId: orderId.slice(0, 80),
          youpiPaymentId: safePaymentId,
          ...(safeUtr ? { utrNumber: safeUtr } : {}),
        };

        createdTickets.push(ticketRecord);
        tx.set(doc(db, 'tickets', ticketId), {
          ...ticketRecord,
          entryDate: serverTimestamp(),
        });
      }

      const newUserTotalCount = prevUserCount + qty;
      if (existingEntrySnap.exists()) {
        tx.update(entryRef, {
          ticketId: batchTicketIds[0],
          displayName: safeDisplayName,
          ticketCount: newUserTotalCount,
          lastBatchTickets: batchTicketIds,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(entryRef, {
          entryId,
          userId: order.userId,
          drawId: order.drawId,
          ticketId: batchTicketIds[0],
          displayName: safeDisplayName,
          ticketCount: newUserTotalCount,
          lastBatchTickets: batchTicketIds,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      tx.update(txRef, {
        status: 'PAYMENT_SUCCESSFUL',
        ...(safeUtr ? { utrNumber: safeUtr } : {}),
        youpiPaymentId: safePaymentId,
        ticketsIssued: true,
        issuedTicketIds: batchTicketIds,
        escalatedToAdmin: false,
        lastReconciledAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      return {
        tickets: createdTickets,
        alreadyIssued: false,
        drawClosedAutomatically: reachedLimit,
        userId: order.userId,
        drawName: order.drawName || draw.name,
        drawId: order.drawId,
      };
    });

    if (!outcome.alreadyIssued && outcome.tickets.length > 0) {
      const ticketSummary =
        outcome.tickets.length > 1
          ? `${outcome.tickets.length} tickets (${outcome.tickets[0].ticketId} – ${outcome.tickets[outcome.tickets.length - 1].ticketId})`
          : `Ticket ${outcome.tickets[0].ticketId}`;
      const notifId = `ntf-yp-${Date.now()}-${outcome.userId.slice(0, 6)}`;
      await setDoc(doc(db, 'notifications', notifId), {
        notificationId: notifId,
        userId: outcome.userId,
        title: 'UPI Payment Verified · Tickets Issued!',
        message: `${ticketSummary} issued for "${outcome.drawName}" after Youpi PG UTR verification.`,
        type: 'DRAW_UPDATE',
        read: false,
        createdAt: serverTimestamp(),
      });
      await logAdminAction(
        actorUid,
        actorEmail,
        'VERIFY_YOUPI_PAYMENT',
        'paymentTransactions',
        orderId,
        `Verified Youpi PG order ${orderId} (UTR: ${utrNumber || 'N/A'}) and issued ${outcome.tickets.map((t) => t.ticketId).join(', ')}.`,
      );
    }

    return {
      tickets: outcome.tickets,
      alreadyIssued: outcome.alreadyIssued,
      drawClosedAutomatically: outcome.drawClosedAutomatically,
    };
  } catch (error) {
    if (error instanceof Error && (error.message.includes('not found') || error.message.includes('capacity') || error.message.includes('already owns'))) {
      throw error;
    }
    return handleFirestoreError(error, OperationType.WRITE, `paymentTransactions/${orderId}`);
  }
}

export async function adminFetchDrawTickets(drawId: string): Promise<TicketRecord[]> {
  try {
    const q = query(collection(db, 'tickets'), where('drawId', '==', drawId), limit(500));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as TicketRecord);
  } catch (error) {
    return handleFirestoreError(error, OperationType.LIST, 'tickets');
  }
}

export async function adminPublishSimulatedWinners(
  drawId: string,
  winners: Omit<DemonstrationWinner, 'resultDate'>[],
  auditHash: string,
  actorUid: string,
  actorEmail: string,
  defaultPrizeTitle?: string,
): Promise<void> {
  try {
    const batch = writeBatch(db);
    for (const w of winners) {
      const winnerDoc: Record<string, unknown> = {
        ...w,
        prizeTitle: w.prizeTitle || defaultPrizeTitle || '',
        showOnHomepage: typeof w.showOnHomepage === 'boolean' ? w.showOnHomepage : true,
        resultDate: serverTimestamp(),
      };
      batch.set(doc(db, 'demonstrationWinners', w.winnerId), winnerDoc);
      const resultStatus =
        w.position === 1 ? 'WINNER_1ST' : w.position === 2 ? 'WINNER_2ND' : 'WINNER_3RD';
      // Update winning ticket if it exists in Firestore
      const ticketSnap = await getDoc(doc(db, 'tickets', w.ticketId));
      if (ticketSnap.exists()) {
        batch.update(doc(db, 'tickets', w.ticketId), {
          ticketStatus: 'FINALIZED',
          resultStatus,
        });
      }
    }

    const drawRef = doc(db, 'demonstrationDraws', drawId);
    const drawSnap = await getDoc(drawRef);
    if (drawSnap.exists()) {
      batch.update(drawRef, {
        status: 'COMPLETED',
        auditHash,
        updatedAt: serverTimestamp(),
      });
    } else {
      const previewMatch = PREVIEW_DRAWS.find((p) => p.drawId === drawId);
      if (previewMatch) {
        batch.set(drawRef, {
          ...previewMatch,
          status: 'COMPLETED',
          auditHash,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }

    const notifId = `ntf-res-${drawId}-${Date.now()}`;
    batch.set(doc(db, 'notifications', notifId), {
      notificationId: notifId,
      userId: 'ALL',
      title: `Draw Results Announced: ${drawId}`,
      message: `Verified 1st, 2nd & 3rd position winners have been announced for ${drawId}. Audit Hash: ${auditHash.slice(0, 16)}...`,
      type: 'RESULT',
      read: false,
      createdAt: serverTimestamp(),
    });

    await batch.commit();
    await logAdminAction(
      actorUid,
      actorEmail,
      'PUBLISH_WINNERS',
      'demonstrationDraws',
      drawId,
      `Published ${winners.length} verified winners. AuditHash=${auditHash}.`,
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `demonstrationWinners`);
  }
}

export async function adminSaveCustomWinner(
  winner: Omit<DemonstrationWinner, 'resultDate'>,
  actorUid: string,
  actorEmail: string,
): Promise<void> {
  const safeWinnerId = winner.winnerId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
  const safeDrawId = winner.drawId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
  const safeTicketId = winner.ticketId.trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
  const safeUserId =
    winner.userId.trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128) ||
    `admin-announced-${winner.position}`;
  const safeDisplayName = winner.displayName.trim().slice(0, 80) || 'Winner';
  const safeDrawName = winner.drawName.trim().slice(0, 140) || safeDrawId;

  if (!safeTicketId) {
    throw new Error('A valid Ticket Number (letters, numbers, hyphens) is required.');
  }

  try {
    await setDoc(doc(db, 'demonstrationWinners', safeWinnerId), {
      ...winner,
      winnerId: safeWinnerId,
      drawId: safeDrawId,
      drawName: safeDrawName,
      userId: safeUserId,
      displayName: safeDisplayName,
      ticketId: safeTicketId,
      ...(winner.prizeTitle ? { prizeTitle: winner.prizeTitle.trim().slice(0, 140) } : {}),
      showOnHomepage: typeof winner.showOnHomepage === 'boolean' ? winner.showOnHomepage : true,
      auditSeed: winner.auditSeed.slice(0, 128),
      resultDate: serverTimestamp(),
    });
    const ticketSnap = await getDoc(doc(db, 'tickets', safeTicketId));
    if (ticketSnap.exists()) {
      const resultStatus =
        winner.position === 1
          ? 'WINNER_1ST'
          : winner.position === 2
            ? 'WINNER_2ND'
            : 'WINNER_3RD';
      await updateDoc(doc(db, 'tickets', safeTicketId), {
        ticketStatus: 'FINALIZED',
        resultStatus,
      });
    }
    await logAdminAction(
      actorUid,
      actorEmail,
      'ANNOUNCE_CUSTOM_WINNER',
      'demonstrationWinners',
      safeWinnerId,
      `Announced Position #${winner.position} (${safeDisplayName} / ${safeTicketId}) for ${safeDrawId}.`,
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `demonstrationWinners/${safeWinnerId}`);
  }
}

export async function adminToggleWinnerHomepage(
  winnerOrId: DemonstrationWinner | string,
  showOnHomepage: boolean,
  actorUid: string,
  actorEmail: string,
): Promise<void> {
  const winnerId = typeof winnerOrId === 'string' ? winnerOrId : winnerOrId.winnerId;
  try {
    const ref = doc(db, 'demonstrationWinners', winnerId);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, { showOnHomepage });
    } else if (typeof winnerOrId !== 'string') {
      await setDoc(ref, {
        ...winnerOrId,
        showOnHomepage,
        resultDate: serverTimestamp(),
      });
    }
    await logAdminAction(
      actorUid,
      actorEmail,
      'TOGGLE_HOMEPAGE_WINNER',
      'demonstrationWinners',
      winnerId,
      `Set showOnHomepage=${showOnHomepage} for ${winnerId}.`,
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `demonstrationWinners/${winnerId}`);
  }
}

export async function adminDeleteWinner(
  winnerId: string,
  actorUid: string,
  actorEmail: string,
): Promise<void> {
  try {
    const existingAll = await getDocs(query(collection(db, 'demonstrationWinners'), limit(30)));
    if (existingAll.empty) {
      const batch = writeBatch(db);
      for (const p of PREVIEW_WINNERS) {
        if (p.winnerId !== winnerId) {
          batch.set(doc(db, 'demonstrationWinners', p.winnerId), {
            ...p,
            resultDate: serverTimestamp(),
          });
        }
      }
      await batch.commit();
    } else {
      await deleteDoc(doc(db, 'demonstrationWinners', winnerId));
    }
    await logAdminAction(
      actorUid,
      actorEmail,
      'DELETE_WINNER',
      'demonstrationWinners',
      winnerId,
      `Deleted winner record ${winnerId}.`,
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `demonstrationWinners/${winnerId}`);
  }
}

export async function adminFetchLogsAndSupport() {
  try {
    const [logsSnap, supportSnap, adminsSnap] = await Promise.all([
      getDocs(query(collection(db, 'adminLogs'), orderBy('createdAt', 'desc'), limit(100))),
      getDocs(query(collection(db, 'supportRequests'), limit(100))),
      getDocs(query(collection(db, 'admins'), limit(50))),
    ]);
    return {
      logs: logsSnap.docs.map((d) => d.data() as AdminLog),
      supportRequests: supportSnap.docs.map((d) => d.data() as SupportRequest),
      admins: adminsSnap.docs.map((d) => d.data() as AdminUserRecord),
    };
  } catch (error) {
    return handleFirestoreError(error, OperationType.LIST, 'adminLogs');
  }
}

export async function adminBroadcastNotification(
  userId: string,
  title: string,
  message: string,
  type: AppNotification['type'],
  actorUid: string,
  actorEmail: string,
): Promise<void> {
  const notificationId = `ntf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  try {
    await setDoc(doc(db, 'notifications', notificationId), {
      notificationId,
      userId: userId.trim() || 'ALL',
      title: title.trim().slice(0, 140),
      message: message.trim().slice(0, 800),
      type,
      read: false,
      createdAt: serverTimestamp(),
    });
    await logAdminAction(
      actorUid,
      actorEmail,
      'SEND_NOTIFICATION',
      'notifications',
      notificationId,
      `Sent ${type} notification to ${userId || 'ALL'}: ${title}`,
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `notifications/${notificationId}`);
  }
}

export async function adminResolveSupportRequest(
  requestId: string,
  status: SupportRequest['status'],
  adminReply: string,
  actorUid: string,
  actorEmail: string,
): Promise<void> {
  try {
    await updateDoc(doc(db, 'supportRequests', requestId), {
      status,
      adminReply: adminReply.trim().slice(0, 2000),
      updatedAt: serverTimestamp(),
    });
    await logAdminAction(
      actorUid,
      actorEmail,
      'UPDATE_SUPPORT_REQUEST',
      'supportRequests',
      requestId,
      `Updated status=${status}.`,
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `supportRequests/${requestId}`);
  }
}

export async function adminSaveAdminRole(
  record: AdminUserRecord,
  actorUid: string,
  actorEmail: string,
): Promise<void> {
  const safeUid = record.uid.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  const safeEmail = record.email.trim().slice(0, 200);
  if (!safeUid || safeEmail.length < 3) {
    throw new Error('A valid Firebase UID and email address are required.');
  }
  try {
    await setDoc(doc(db, 'admins', safeUid), {
      ...record,
      uid: safeUid,
      email: safeEmail,
      permissions: Array.isArray(record.permissions) ? record.permissions.slice(0, 20) : [],
      createdAt: serverTimestamp(),
    });
    await logAdminAction(
      actorUid,
      actorEmail,
      'ASSIGN_ADMIN_ROLE',
      'admins',
      safeUid,
      `Assigned role ${record.role} to ${safeEmail}.`,
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `admins/${safeUid}`);
  }
}

export async function fetchUserPaymentTransactions(
  uid: string,
): Promise<PaymentTransactionRecord[]> {
  try {
    const q = query(
      collection(db, 'paymentTransactions'),
      where('userId', '==', uid),
      limit(100),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as PaymentTransactionRecord);
  } catch (error) {
    return handleFirestoreError(error, OperationType.LIST, 'paymentTransactions');
  }
}

export async function adminFetchAllPaymentTransactions(): Promise<PaymentTransactionRecord[]> {
  try {
    const q = query(collection(db, 'paymentTransactions'), limit(500));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as PaymentTransactionRecord);
  } catch (error) {
    return handleFirestoreError(error, OperationType.LIST, 'paymentTransactions');
  }
}

export async function markTransactionProcessing(orderId: string): Promise<void> {
  if (!orderId) return;
  try {
    await updateDoc(doc(db, 'paymentTransactions', orderId), {
      status: 'PAYMENT_PROCESSING',
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking best-effort status transition before gateway popup opens
  }
}

export async function fetchUserSessions(uid: string): Promise<UserSessionRecord[]> {
  try {
    const q = query(collection(db, 'users', uid, 'sessions'), limit(30));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as UserSessionRecord);
  } catch (error) {
    return handleFirestoreError(error, OperationType.LIST, `users/${uid}/sessions`);
  }
}

export async function registerOrTouchUserSession(
  uid: string,
  sessionId: string,
  deviceLabel: string,
  userAgent: string,
): Promise<UserSessionRecord | null> {
  const safeSessionId = sessionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  if (!safeSessionId || !uid) return null;
  try {
    const ipAddress = (await fetchClientIpAddress()) || 'unknown';
    const ref = doc(db, 'users', uid, 'sessions', safeSessionId);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const record: UserSessionRecord = {
        sessionId: safeSessionId,
        userId: uid,
        deviceLabel: deviceLabel.slice(0, 120) || 'Web Browser',
        userAgent: userAgent.slice(0, 400),
        ipAddress: ipAddress.slice(0, 64),
        revoked: false,
      };
      await setDoc(ref, {
        ...record,
        createdAt: serverTimestamp(),
        lastActiveAt: serverTimestamp(),
      });
      return record;
    }
    const existing = snap.data() as UserSessionRecord;
    if (existing.revoked) {
      return existing;
    }
    await updateDoc(ref, {
      ipAddress: ipAddress.slice(0, 64),
      deviceLabel: deviceLabel.slice(0, 120) || existing.deviceLabel,
      lastActiveAt: serverTimestamp(),
    });
    return { ...existing, ipAddress };
  } catch {
    return null;
  }
}

export async function revokeUserSession(uid: string, sessionId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'users', uid, 'sessions', sessionId), {
      revoked: true,
      lastActiveAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}/sessions/${sessionId}`);
  }
}

export async function revokeOtherUserSessions(
  uid: string,
  currentSessionId: string,
): Promise<number> {
  try {
    const sessions = await fetchUserSessions(uid);
    const targets = sessions.filter((s) => s.sessionId !== currentSessionId && !s.revoked);
    if (targets.length === 0) return 0;
    const batch = writeBatch(db);
    for (const s of targets) {
      batch.update(doc(db, 'users', uid, 'sessions', s.sessionId), {
        revoked: true,
        lastActiveAt: serverTimestamp(),
      });
    }
    await batch.commit();
    return targets.length;
  } catch (error) {
    return handleFirestoreError(error, OperationType.UPDATE, `users/${uid}/sessions`);
  }
}
