import crypto from 'node:crypto';
import QRCode from 'qrcode';
import {
  isRedisConfigured,
  recordPaymentTelemetry,
  recordSecurityAlert,
  recordSystemError,
  redisCommand,
} from './enterprise-resilience';
import {
  batchGetFirestoreDocs,
  beginFirestoreTransaction,
  commitFirestoreTransaction,
  getDocResourceName,
  getFirestoreDocWithToken,
  queryTicketsByOrderId,
  readBool,
  readNum,
  readStr,
  readStrArray,
  readTimestampIso,
  rollbackFirestoreTransaction,
  writeFirestoreDocWithToken,
  type FirestoreDocResponse,
  type FirestoreRestWriteOp,
} from './firestore-rest';
import { getServerToken } from './server-token';
import {
  checkPayQOrderStatus,
  getOrderCheckoutMeta,
  getPaymentGatewayConfig,
  getServerPaymentConfirmation,
  recordServerPaymentConfirmation,
  signGatewayVerifiedProof,
  signOrderIntegrityToken,
  signTicketAuthenticityToken,
  verifyGatewayVerifiedProof,
  verifyTicketAuthenticityToken,
} from './payment-gateway';
import {
  MAX_TICKETS_PER_USER_PER_DRAW,
  PAYMENT_ESCALATION_AGE_MS,
} from './payment-shared';
import type { TicketRecord } from './types';

export interface IssuedTicketWithQr extends TicketRecord {
  qrImageDataUrl: string;
  authenticityVerified?: boolean;
}

export interface VerifyAndIssueResult {
  httpStatus: number;
  verified: boolean;
  status: string;
  orderId: string;
  drawId: string;
  drawName: string;
  drawDate?: string;
  drawClosingTime?: string;
  drawFinalResultTime?: string;
  drawPrizeTitle?: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  currency: string;
  gatewayMode: string;
  gatewayOrderId?: string;
  gatewayPaymentId?: string;
  utrNumber?: string;
  checkoutUrl?: string;
  expiresAtMs?: number;
  createdAtIso?: string;
  paymentConfirmedAtIso?: string;
  cancelledAtIso?: string;
  failureReason?: string;
  ticketsIssued: boolean;
  alreadyIssued: boolean;
  issuedNow: boolean;
  awaitingAdminApproval?: boolean;
  ticketGenerationStatus: 'NOT_REQUIRED' | 'PENDING' | 'ISSUED' | 'FAILED_RETRY';
  ticketErrorReason?: string;
  escalatedToAdmin?: boolean;
  issuedTicketIds: string[];
  tickets: IssuedTicketWithQr[];
  error?: string;
}

declare global {
  var _bgIssuanceLocks: Map<string, Promise<VerifyAndIssueResult>> | undefined;
}

function getIssuanceLocks(): Map<string, Promise<VerifyAndIssueResult>> {
  if (!global._bgIssuanceLocks) {
    global._bgIssuanceLocks = new Map();
  }
  return global._bgIssuanceLocks;
}

async function generateQrImageDataUrl(payload: string): Promise<string> {
  try {
    return await QRCode.toDataURL(payload, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 260,
      color: {
        dark: '#09090b',
        light: '#ffffff',
      },
    });
  } catch {
    return '';
  }
}

function parseFirestoreTicketDoc(doc: FirestoreDocResponse): TicketRecord | null {
  if (!doc.fields) return null;
  const f = doc.fields;
  const ticketId = readStr(f.ticketId);
  if (!ticketId) return null;
  const rawPaymentStatus = readStr(f.paymentStatus);
  return {
    ticketId,
    ticketNumber: readStr(f.ticketNumber) || ticketId,
    userId: readStr(f.userId),
    userEmail: readStr(f.userEmail) || undefined,
    drawId: readStr(f.drawId),
    drawName: readStr(f.drawName),
    displayName: readStr(f.displayName),
    ticketStatus: (readStr(f.ticketStatus) as TicketRecord['ticketStatus']) || 'ACTIVE',
    resultStatus: (readStr(f.resultStatus) as TicketRecord['resultStatus']) || 'PENDING',
    qrPayload: readStr(f.qrPayload),
    qrCodeData: readStr(f.qrCodeData) || readStr(f.qrPayload),
    ticketPrice: readNum(f.ticketPrice),
    amount: readNum(f.amount) || readNum(f.ticketPrice),
    currency: readStr(f.currency) || 'INR',
    paymentMethod: readStr(f.paymentMethod) || undefined,
    paymentId: readStr(f.paymentId) || readStr(f.paymentRef) || undefined,
    paymentRef: readStr(f.paymentRef) || undefined,
    orderId: readStr(f.orderId) || readStr(f.paymentOrderId) || undefined,
    paymentOrderId: readStr(f.paymentOrderId) || readStr(f.orderId) || undefined,
    utrNumber: readStr(f.utrNumber) || undefined,
    paymentStatus: rawPaymentStatus === 'FREE' ? 'FREE' : 'PAID',
    entryDate: readTimestampIso(f.entryDate) || readTimestampIso(f.createdAt) || undefined,
    createdAt: readTimestampIso(f.createdAt) || readTimestampIso(f.entryDate) || undefined,
  };
}

export async function enrichTicketsWithQr(
  tickets: TicketRecord[],
): Promise<IssuedTicketWithQr[]> {
  return Promise.all(
    tickets.map(async (t) => {
      const payload = t.qrCodeData || t.qrPayload || `BG|${t.ticketId}|${t.drawId}`;
      const qrImageDataUrl = await generateQrImageDataUrl(payload);
      return {
        ...t,
        ticketNumber: t.ticketNumber || t.ticketId,
        qrCodeData: payload,
        qrImageDataUrl,
        authenticityVerified: verifyTicketPayloadSignature(t),
      };
    }),
  );
}

export function verifyTicketPayloadSignature(ticket: {
  ticketId: string;
  ticketNumber?: string;
  drawId: string;
  orderId?: string;
  paymentOrderId?: string;
  userId: string;
  qrPayload?: string;
  qrCodeData?: string;
}): boolean {
  const payload = ticket.qrCodeData || ticket.qrPayload || '';
  if (!payload.startsWith('BG|')) {
    return false;
  }
  const parts = payload.split('|');
  if (parts.length < 6) {
    return false;
  }
  const [, pTicketId, pTicketNum, pDrawId, pOrderId, pSig] = parts;
  if (!pTicketId || !pDrawId || !pSig) return false;
  if (pTicketId !== ticket.ticketId || pDrawId !== ticket.drawId) return false;
  return verifyTicketAuthenticityToken(pSig, {
    ticketId: pTicketId,
    ticketNumber: pTicketNum || pTicketId,
    drawId: pDrawId,
    orderId: pOrderId || ticket.orderId || ticket.paymentOrderId || '',
    userId: ticket.userId,
  });
}

function buildCompactQrPayload(params: {
  ticketId: string;
  ticketNumber: string;
  drawId: string;
  orderId: string;
  userId: string;
}): string {
  const sig = signTicketAuthenticityToken(params);
  return `BG|${params.ticketId}|${params.ticketNumber}|${params.drawId}|${params.orderId}|${sig}`.slice(
    0,
    400,
  );
}

function buildOrderTag(orderId: string): string {
  const clean = orderId.replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase();
  return clean || 'PAYQ';
}

async function emitTicketIssuedNotification(params: {
  ownerUid: string;
  drawName: string;
  orderId: string;
  ticketNumbers: string[];
  bearerToken: string;
}) {
  try {
    const notifId = `notif_tkt_${params.orderId.slice(-14)}_${crypto.randomBytes(2).toString('hex')}`;
    await writeFirestoreDocWithToken(
      'notifications',
      notifId,
      {
        notificationId: notifId,
        userId: params.ownerUid,
        title: 'Payment Verified & Tickets Generated',
        message: `${params.ticketNumbers.length} unique ticket(s) (${params.ticketNumbers.join(', ')}) for ${params.drawName} are confirmed in My Tickets.`,
        type: 'DRAW_UPDATE',
        read: false,
      },
      params.bearerToken,
      { mode: 'create', timestamps: ['createdAt'] },
    );
  } catch {
    // non-fatal notification
  }
}

async function emitAdminTicketFailureNotification(params: {
  ownerUid: string;
  orderId: string;
  drawName: string;
  reason: string;
  utrNumber?: string;
  bearerToken: string;
  isAdmin: boolean;
}) {
  try {
    // Always inform customer their payment succeeded and is queued for automatic recovery
    const userNotifId = `notif_wait_${params.orderId.slice(-12)}_${crypto.randomBytes(2).toString('hex')}`;
    await writeFirestoreDocWithToken(
      'notifications',
      userNotifId,
      {
        notificationId: userNotifId,
        userId: params.ownerUid,
        title: 'Payment Verified — Ticket Recovery Queued',
        message: `Your payment${params.utrNumber ? ` (Ref: ${params.utrNumber})` : ''} for ${params.drawName} is confirmed. Ticket issuance is queued for automatic recovery — please do not pay again.`,
        type: 'INFO',
        read: false,
      },
      params.bearerToken,
      { mode: 'create', timestamps: ['createdAt'] },
    ).catch(() => null);

    if (!params.isAdmin) return;
    const notifId = `notif_err_${params.orderId.slice(-12)}_${crypto.randomBytes(2).toString('hex')}`;
    await writeFirestoreDocWithToken(
      'notifications',
      notifId,
      {
        notificationId: notifId,
        userId: 'ALL',
        title: 'Ticket Generation Pending Retry',
        message: `Paid order ${params.orderId} (${params.drawName}) requires ticket retry: ${params.reason.slice(0, 180)}`,
        type: 'ADMIN',
        read: false,
      },
      params.bearerToken,
      { mode: 'create', timestamps: ['createdAt'] },
    );
  } catch {
    // non-fatal
  }
}

async function verifyAndIssueOrderInternal(params: {
  bearerToken: string;
  authUid: string;
  authEmail: string;
  isAdmin: boolean;
  orderId: string;
  triggerSource: 'STATUS_PAGE' | 'ADMIN_RETRY' | 'RECONCILE';
}): Promise<VerifyAndIssueResult> {
  const { bearerToken, authUid, authEmail, isAdmin, orderId } = params;

  const [txDoc, checkoutMeta] = await Promise.all([
    getFirestoreDocWithToken('paymentTransactions', orderId, bearerToken),
    getOrderCheckoutMeta(orderId),
  ]);

  if (!txDoc?.fields) {
    return {
      httpStatus: 404,
      verified: false,
      status: 'NOT_FOUND',
      orderId,
      drawId: '',
      drawName: '',
      quantity: 1,
      unitPrice: 0,
      amount: 0,
      currency: 'INR',
      gatewayMode: 'PAYQ_UPI_API',
      ticketsIssued: false,
      alreadyIssued: false,
      issuedNow: false,
      ticketGenerationStatus: 'NOT_REQUIRED',
      issuedTicketIds: [],
      tickets: [],
      error: 'Payment order not found.',
    };
  }

  const tf = txDoc.fields;
  const ownerUid = readStr(tf.userId);
  if (ownerUid !== authUid && !isAdmin) {
    return {
      httpStatus: 403,
      verified: false,
      status: 'FORBIDDEN',
      orderId,
      drawId: readStr(tf.drawId),
      drawName: readStr(tf.drawName),
      quantity: Math.max(1, readNum(tf.quantity)),
      unitPrice: readNum(tf.unitPrice),
      amount: readNum(tf.amount),
      currency: readStr(tf.currency) || 'INR',
      gatewayMode: readStr(tf.gatewayMode) || 'PAYQ_UPI_API',
      ticketsIssued: false,
      alreadyIssued: false,
      issuedNow: false,
      ticketGenerationStatus: 'NOT_REQUIRED',
      issuedTicketIds: [],
      tickets: [],
      error: 'Forbidden: you do not own this payment order.',
    };
  }

  const serverToken = await getServerToken();

  let currentStatus = readStr(tf.status);
  const ticketsIssued = readBool(tf.ticketsIssued);
  const issuedTicketIds = readStrArray(tf.issuedTicketIds);
  const drawId = readStr(tf.drawId);
  const drawName = readStr(tf.drawName);
  const quantity = Math.max(1, Math.min(MAX_TICKETS_PER_USER_PER_DRAW, readNum(tf.quantity)));
  const unitPrice = readNum(tf.unitPrice);
  const amount = readNum(tf.amount);
  const currency = readStr(tf.currency) || 'INR';
  const gatewayMode = readStr(tf.gatewayMode) || 'PAYQ_UPI_API';
  let gatewayOrderId = readStr(tf.gatewayOrderId) || orderId;
  let gatewayPaymentId = readStr(tf.gatewayPaymentId);
  let utrNumber = readStr(tf.utrNumber);
  const verifiedByAdmin = readStr(tf.verifiedByAdmin);
  let gatewayVerifiedSig = readStr(tf.gatewayVerifiedSig);
  const expiresAtMs = readNum(tf.expiresAtMs);
  const createdAtIso = readStr(tf.createdAtIso);
  let paymentConfirmedAtIso = readStr(tf.paymentConfirmedAtIso);
  let cancelledAtIso = readStr(tf.cancelledAtIso);
  let failureReason = readStr(tf.failureReason);
  const displayName = readStr(tf.displayName) || 'Participant';

  const drawDocForMeta = drawId
    ? await getFirestoreDocWithToken('demonstrationDraws', drawId, bearerToken).catch(() => null)
    : null;
  const drawMeta = drawDocForMeta?.fields
    ? {
        drawDate: readStr(drawDocForMeta.fields.startDate) || undefined,
        drawClosingTime: readStr(drawDocForMeta.fields.closingTime) || undefined,
        drawFinalResultTime: readStr(drawDocForMeta.fields.finalResultTime) || undefined,
        drawPrizeTitle: readStr(drawDocForMeta.fields.prizeTitle) || undefined,
      }
    : {};

  const buildResponse = (
    overrides: Partial<VerifyAndIssueResult> & { httpStatus: number },
  ): VerifyAndIssueResult => ({
    verified: false,
    status: currentStatus,
    orderId,
    drawId,
    drawName,
    ...drawMeta,
    quantity,
    unitPrice,
    amount,
    currency,
    gatewayMode,
    gatewayOrderId,
    gatewayPaymentId: gatewayPaymentId || undefined,
    utrNumber: utrNumber || undefined,
    checkoutUrl: checkoutMeta?.checkoutUrl || '',
    expiresAtMs,
    createdAtIso,
    paymentConfirmedAtIso: paymentConfirmedAtIso || undefined,
    cancelledAtIso: cancelledAtIso || undefined,
    failureReason: failureReason || undefined,
    ticketsIssued,
    alreadyIssued: false,
    issuedNow: false,
    ticketGenerationStatus: 'NOT_REQUIRED',
    escalatedToAdmin: readBool(tf.escalatedToAdmin),
    issuedTicketIds,
    tickets: [],
    ...overrides,
  });

  // 1. Idempotent return if tickets were already generated for this paid transaction
  if (ticketsIssued) {
    const existingDocs = await queryTicketsByOrderId(orderId, ownerUid, serverToken, isAdmin);
    const parsedTickets = existingDocs
      .map(parseFirestoreTicketDoc)
      .filter((t): t is TicketRecord => Boolean(t));
    const enrichedTickets = await enrichTicketsWithQr(parsedTickets);

    return buildResponse({
      httpStatus: 200,
      verified: currentStatus === 'PAYMENT_SUCCESSFUL' || currentStatus.startsWith('REFUND_'),
      ticketsIssued: true,
      alreadyIssued: true,
      issuedNow: false,
      ticketGenerationStatus: 'ISSUED',
      tickets: enrichedTickets,
    });
  }

  // 2. If pending, processing, or expired-timeout failed (admin retry only per firestore.rules), verify strictly with server confirmation store / PayQ API
  const canCheckGatewayForExpired =
    isAdmin &&
    currentStatus === 'PAYMENT_FAILED' &&
    (failureReason.toLowerCase().includes('expired') || params.triggerSource === 'ADMIN_RETRY');

  if (
    currentStatus === 'PAYMENT_PENDING' ||
    currentStatus === 'PAYMENT_PROCESSING' ||
    canCheckGatewayForExpired
  ) {
    let conf =
      (await getServerPaymentConfirmation(orderId)) ||
      (gatewayOrderId ? await getServerPaymentConfirmation(gatewayOrderId) : null);

    const cfg = getPaymentGatewayConfig();
    if (!conf && cfg.apiTokenConfigured) {
      const polled = await checkPayQOrderStatus({
        orderId,
        fallbackAmount: amount,
      });
      if (polled?.isSuccess) {
        conf = {
          orderId,
          status: 'PAYMENT_SUCCESSFUL',
          amount: polled.amount > 0 ? polled.amount : amount,
          currency,
          gatewayOrderId: polled.gatewayOrderId || gatewayOrderId || orderId,
          utrNumber: polled.utrNumber || undefined,
          verifiedAtIso: new Date().toISOString(),
          source: 'EXTERNAL_GATEWAY',
        };
        await recordServerPaymentConfirmation(conf);
      } else if (polled?.isCancelled) {
        conf = {
          orderId,
          status: 'PAYMENT_CANCELLED',
          amount,
          currency,
          failureReason: polled.failureReason || 'Payment was cancelled by the customer.',
          verifiedAtIso: new Date().toISOString(),
          source: 'EXTERNAL_GATEWAY',
        };
        await recordServerPaymentConfirmation(conf);
      } else if (polled?.isFailure) {
        conf = {
          orderId,
          status: 'PAYMENT_FAILED',
          amount,
          currency,
          failureReason: polled.failureReason || 'Payment failed at PayQ gateway.',
          verifiedAtIso: new Date().toISOString(),
          source: 'EXTERNAL_GATEWAY',
        };
        await recordServerPaymentConfirmation(conf);
      }
    }

    const nowMs = Date.now();
    const nowIso = new Date().toISOString();

    if (conf && conf.status === 'PAYMENT_SUCCESSFUL') {
      // Strict amount & currency validation
      if (conf.currency && conf.currency.toUpperCase() !== currency.toUpperCase()) {
        recordSecurityAlert(
          'PAYMENT_ANOMALY',
          'server',
          `Currency mismatch on order ${orderId}: expected ${currency}, got ${conf.currency}`,
        );
        return buildResponse({
          httpStatus: 409,
          error: `Currency mismatch: expected ${currency}, gateway reported ${conf.currency}.`,
        });
      }
      if (conf.amount > 0 && conf.amount < amount - 0.01) {
        recordSecurityAlert(
          'PAYMENT_ANOMALY',
          'server',
          `Amount underpayment on order ${orderId}: expected ${amount}, got ${conf.amount}`,
        );
        return buildResponse({
          httpStatus: 409,
          error: `Verified amount (${conf.amount} ${currency}) is less than order total (${amount} ${currency}).`,
        });
      }

      const nextSig = signOrderIntegrityToken({
        orderId,
        userId: ownerUid,
        drawId,
        quantity,
        amount,
        currency,
      });
      const verifiedProof = signGatewayVerifiedProof({
        orderId,
        userId: ownerUid,
        drawId,
        quantity,
        amount,
        currency,
      });

      const writeRes = await writeFirestoreDocWithToken(
        'paymentTransactions',
        orderId,
        {
          status: 'PAYMENT_SUCCESSFUL',
          ...(conf.gatewayOrderId ? { gatewayOrderId: conf.gatewayOrderId } : {}),
          ...(conf.gatewayPaymentId ? { gatewayPaymentId: conf.gatewayPaymentId } : {}),
          ...(conf.utrNumber && !utrNumber ? { utrNumber: conf.utrNumber } : {}),
          paymentSignature: nextSig,
          ...(verifiedProof ? { gatewayVerifiedSig: verifiedProof } : {}),
          failureReason: '',
          ticketGenerationStatus: 'PENDING',
          paymentConfirmedAtIso: nowIso,
          escalatedToAdmin: false,
          updatedAtIso: nowIso,
        },
        serverToken,
        { mode: 'merge', timestamps: ['updatedAt'] },
      );

      if (!writeRes.ok) {
        recordSystemError(
          '/api/payments/verify-and-issue',
          'ERROR',
          `Failed to persist verified payment status for ${orderId}`,
          writeRes.error,
        );
        return buildResponse({
          httpStatus: 500,
          error: 'Payment confirmed at gateway, but database sync failed. Retrying safely.',
        });
      }

      currentStatus = 'PAYMENT_SUCCESSFUL';
      gatewayOrderId = conf.gatewayOrderId || gatewayOrderId;
      gatewayPaymentId = conf.gatewayPaymentId || gatewayPaymentId;
      utrNumber = conf.utrNumber || utrNumber;
      gatewayVerifiedSig = verifiedProof || gatewayVerifiedSig;
      paymentConfirmedAtIso = nowIso;
    } else if (conf && conf.status === 'PAYMENT_CANCELLED') {
      failureReason = conf.failureReason || 'Payment was cancelled before completion.';
      cancelledAtIso = nowIso;
      await writeFirestoreDocWithToken(
        'paymentTransactions',
        orderId,
        {
          status: 'PAYMENT_CANCELLED',
          failureReason,
          cancelledAtIso: nowIso,
          ticketGenerationStatus: 'NOT_REQUIRED',
          escalatedToAdmin: false,
          updatedAtIso: nowIso,
        },
        serverToken,
        { mode: 'merge', timestamps: ['updatedAt'] },
      );
      recordPaymentTelemetry('payment_failed');
      return buildResponse({
        httpStatus: 200,
        status: 'PAYMENT_CANCELLED',
        failureReason,
        cancelledAtIso: nowIso,
        ticketGenerationStatus: 'NOT_REQUIRED',
      });
    } else if (conf && conf.status === 'PAYMENT_FAILED') {
      failureReason = conf.failureReason || 'Payment failed at PayQ gateway.';
      await writeFirestoreDocWithToken(
        'paymentTransactions',
        orderId,
        {
          status: 'PAYMENT_FAILED',
          failureReason,
          ticketGenerationStatus: 'NOT_REQUIRED',
          escalatedToAdmin: false,
          updatedAtIso: nowIso,
        },
        serverToken,
        { mode: 'merge', timestamps: ['updatedAt'] },
      );
      recordPaymentTelemetry('payment_failed');
      return buildResponse({
        httpStatus: 200,
        status: 'PAYMENT_FAILED',
        failureReason,
        ticketGenerationStatus: 'NOT_REQUIRED',
      });
    } else if (currentStatus === 'PAYMENT_PENDING' && !utrNumber && expiresAtMs > 0 && nowMs > expiresAtMs) {
      failureReason = 'Payment checkout session expired after 30 minutes.';
      await writeFirestoreDocWithToken(
        'paymentTransactions',
        orderId,
        {
          status: 'PAYMENT_FAILED',
          failureReason,
          ticketGenerationStatus: 'NOT_REQUIRED',
          updatedAtIso: nowIso,
        },
        serverToken,
        { mode: 'merge', timestamps: ['updatedAt'] },
      );
      recordPaymentTelemetry('payment_failed');
      return buildResponse({
        httpStatus: 200,
        status: 'PAYMENT_FAILED',
        failureReason,
        ticketGenerationStatus: 'NOT_REQUIRED',
      });
    } else if (currentStatus === 'PAYMENT_FAILED') {
      return buildResponse({
        httpStatus: 200,
        status: 'PAYMENT_FAILED',
        failureReason,
        ticketGenerationStatus: 'NOT_REQUIRED',
      });
    } else {
      const createdMs = createdAtIso ? Date.parse(createdAtIso) : nowMs;
      const ageMs = Number.isNaN(createdMs) ? 0 : nowMs - createdMs;
      const shouldEscalate =
        !readBool(tf.escalatedToAdmin) &&
        ((currentStatus === 'PAYMENT_PROCESSING' && ageMs > 5 * 60_000) ||
          ageMs > PAYMENT_ESCALATION_AGE_MS);
      if (shouldEscalate) {
        await writeFirestoreDocWithToken(
          'paymentTransactions',
          orderId,
          { escalatedToAdmin: true, updatedAtIso: nowIso },
          serverToken,
          { mode: 'merge', timestamps: ['updatedAt'] },
        );
      }
      return buildResponse({
        httpStatus: 200,
        status: currentStatus,
        ticketGenerationStatus: 'NOT_REQUIRED',
        escalatedToAdmin: readBool(tf.escalatedToAdmin) || shouldEscalate,
      });
    }
  }

  // 3. Non-successful terminal states never issue tickets
  if (
    currentStatus === 'PAYMENT_FAILED' ||
    currentStatus === 'PAYMENT_CANCELLED' ||
    currentStatus.startsWith('REFUND_')
  ) {
    return buildResponse({
      httpStatus: 200,
      status: currentStatus,
      ticketGenerationStatus: 'NOT_REQUIRED',
    });
  }

  if (currentStatus !== 'PAYMENT_SUCCESSFUL') {
    return buildResponse({
      httpStatus: 200,
      status: currentStatus,
      ticketGenerationStatus: 'NOT_REQUIRED',
    });
  }

  // 4. Verify cryptographic proof / admin authority or live gateway confirmation before minting tickets
  let hasValidServerProof =
    isAdmin ||
    Boolean(verifiedByAdmin) ||
    verifyGatewayVerifiedProof(gatewayVerifiedSig, {
      orderId,
      userId: ownerUid,
      drawId,
      quantity,
      amount,
      currency,
    });

  if (!hasValidServerProof) {
    let reconfirmed =
      (await getServerPaymentConfirmation(orderId)) ||
      (gatewayOrderId ? await getServerPaymentConfirmation(gatewayOrderId) : null);

    const cfg = getPaymentGatewayConfig();
    if (!reconfirmed && cfg.apiTokenConfigured) {
      const polled = await checkPayQOrderStatus({
        orderId,
        fallbackAmount: amount,
      });
      if (polled?.isSuccess) {
        reconfirmed = {
          orderId,
          status: 'PAYMENT_SUCCESSFUL',
          amount: polled.amount > 0 ? polled.amount : amount,
          currency,
          gatewayOrderId: polled.gatewayOrderId || gatewayOrderId || orderId,
          utrNumber: polled.utrNumber || utrNumber || undefined,
          verifiedAtIso: new Date().toISOString(),
          source: 'EXTERNAL_GATEWAY',
        };
        await recordServerPaymentConfirmation(reconfirmed);
      }
    }

    if (
      reconfirmed?.status === 'PAYMENT_SUCCESSFUL' &&
      (reconfirmed.amount <= 0 || reconfirmed.amount >= amount - 0.01)
    ) {
      const refreshedSig = signGatewayVerifiedProof({
        orderId,
        userId: ownerUid,
        drawId,
        quantity,
        amount,
        currency,
      });
      if (refreshedSig) {
        await writeFirestoreDocWithToken(
          'paymentTransactions',
          orderId,
          {
            gatewayVerifiedSig: refreshedSig,
            ...(reconfirmed.utrNumber && !utrNumber ? { utrNumber: reconfirmed.utrNumber } : {}),
            updatedAtIso: new Date().toISOString(),
          },
          serverToken,
          { mode: 'merge', timestamps: ['updatedAt'] },
        ).catch(() => null);
        gatewayVerifiedSig = refreshedSig;
        utrNumber = reconfirmed.utrNumber || utrNumber;
        hasValidServerProof = true;
      }
    }
  }

  if (!hasValidServerProof) {
    recordSecurityAlert(
      'PAYMENT_ANOMALY',
      'server',
      `Blocked ticket generation on ${orderId}: missing valid gateway or admin verification proof.`,
    );
    return buildResponse({
      httpStatus: 403,
      error: 'Payment verification proof missing or invalid. Please contact support.',
      ticketGenerationStatus: 'FAILED_RETRY',
    });
  }

  // 4b. Admin Approval Gate: tickets generate ONLY upon Admin approval (ADMIN_RETRY),
  //     when Auto-Approve is ON in websiteSettings/main, or when already verifiedByAdmin.
  const explicitAdminApprove = isAdmin && params.triggerSource === 'ADMIN_RETRY';
  let autoApproveEnabled = false;
  if (!explicitAdminApprove && !verifiedByAdmin) {
    const settingsDoc = await getFirestoreDocWithToken(
      'websiteSettings',
      'main',
      serverToken,
    ).catch(() => null);
    autoApproveEnabled = readBool(settingsDoc?.fields?.autoApproveTicketIssuance);
  }

  if (!explicitAdminApprove && !verifiedByAdmin && !autoApproveEnabled) {
    const nowIso = new Date().toISOString();
    if (readStr(tf.ticketGenerationStatus) !== 'PENDING' || !readBool(tf.escalatedToAdmin)) {
      await writeFirestoreDocWithToken(
        'paymentTransactions',
        orderId,
        {
          ticketGenerationStatus: 'PENDING',
          escalatedToAdmin: true,
          updatedAtIso: nowIso,
        },
        serverToken,
        { mode: 'merge', timestamps: ['updatedAt'] },
      ).catch(() => null);
    }
    return buildResponse({
      httpStatus: 200,
      verified: true,
      status: 'PAYMENT_SUCCESSFUL',
      ticketsIssued: false,
      alreadyIssued: false,
      issuedNow: false,
      awaitingAdminApproval: true,
      ticketGenerationStatus: 'PENDING',
      escalatedToAdmin: true,
    });
  }

  // 5. Execute Atomic Firestore REST Transaction with retry on optimistic concurrency conflict (409)
  let ownerEmail = ownerUid === authUid ? authEmail : '';
  if (!ownerEmail) {
    const privDoc = await getFirestoreDocWithToken(
      `users/${ownerUid}/private`,
      'profile',
      serverToken,
    );
    ownerEmail = readStr(privDoc?.fields?.email);
  }

  let redisLockAcquired = false;
  if (isRedisConfigured()) {
    const lockRes = await redisCommand<string>([
      'SET',
      `pay:issue:${orderId}`,
      '1',
      'NX',
      'PX',
      15_000,
    ]);
    redisLockAcquired = lockRes === 'OK';
  }

  let lastFailureMsg = '';
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const txBegin = await beginFirestoreTransaction(serverToken);
      if (!txBegin.ok || !txBegin.transaction) {
        lastFailureMsg = txBegin.error || 'Could not start atomic database transaction.';
        continue;
      }
      const txId = txBegin.transaction;

      const orderDocPath = getDocResourceName('paymentTransactions', orderId);
      const drawDocPath = getDocResourceName('demonstrationDraws', drawId);
      const entryDocId = `${drawId}_${ownerUid}`;
      const entryDocPath = getDocResourceName('demonstrationEntries', entryDocId);
      const counterDocPath = getDocResourceName('counters', 'tickets');

      const reads = await batchGetFirestoreDocs(
        [orderDocPath, drawDocPath, entryDocPath, counterDocPath],
        serverToken,
        txId,
      );

      if (!reads.ok) {
        await rollbackFirestoreTransaction(txId, serverToken);
        lastFailureMsg = reads.error || 'Could not read draw & order state inside transaction.';
        continue;
      }

      const freshOrder = reads.docs.get(orderDocPath);
      if (!freshOrder?.fields) {
        await rollbackFirestoreTransaction(txId, serverToken);
        lastFailureMsg = 'Payment transaction record vanished during ticket issuance.';
        break;
      }

      if (readBool(freshOrder.fields.ticketsIssued)) {
        await rollbackFirestoreTransaction(txId, serverToken);
        const existingDocs = await queryTicketsByOrderId(orderId, ownerUid, serverToken, isAdmin);
        const parsedTickets = existingDocs
          .map(parseFirestoreTicketDoc)
          .filter((t): t is TicketRecord => Boolean(t));
        const enrichedTickets = await enrichTicketsWithQr(parsedTickets);
        return buildResponse({
          httpStatus: 200,
          verified: true,
          status: 'PAYMENT_SUCCESSFUL',
          ticketsIssued: true,
          alreadyIssued: true,
          issuedNow: false,
          ticketGenerationStatus: 'ISSUED',
          issuedTicketIds: readStrArray(freshOrder.fields.issuedTicketIds),
          tickets: enrichedTickets,
        });
      }

      const freshDraw = reads.docs.get(drawDocPath);
      if (!freshDraw?.fields) {
        await rollbackFirestoreTransaction(txId, serverToken);
        lastFailureMsg = `Draw ${drawId} was not found.`;
        break;
      }

      const df = freshDraw.fields;
      const drawStatus = readStr(df.status);
      const maxEntries = readNum(df.maxEntries);
      const currentEntries = readNum(df.currentEntries);
      const freshDrawName = readStr(df.name) || drawName || drawId;

      if (drawStatus !== 'ACTIVE') {
        await rollbackFirestoreTransaction(txId, serverToken);
        lastFailureMsg = `Draw ${freshDrawName} is ${drawStatus}. Admin retry or refund required.`;
        break;
      }
      if (currentEntries + quantity > maxEntries) {
        await rollbackFirestoreTransaction(txId, serverToken);
        lastFailureMsg = `Draw ${freshDrawName} reached capacity (${currentEntries}/${maxEntries}) while payment settled.`;
        break;
      }

      const freshEntry = reads.docs.get(entryDocPath);
      const prevOwned = freshEntry?.fields
        ? Math.max(1, readNum(freshEntry.fields.ticketCount))
        : 0;
      if (prevOwned + quantity > MAX_TICKETS_PER_USER_PER_DRAW) {
        await rollbackFirestoreTransaction(txId, serverToken);
        lastFailureMsg = `User already holds ${prevOwned}/10 tickets in ${freshDrawName}.`;
        break;
      }

      const freshCounter = reads.docs.get(counterDocPath);
      const prevCount = freshCounter?.fields ? Math.max(0, readNum(freshCounter.fields.count)) : 0;
      const nextCount = prevCount + quantity;

      const orderTag = buildOrderTag(orderId);
      const generatedTickets: TicketRecord[] = [];
      const ops: FirestoreRestWriteOp[] = [];

      for (let i = 1; i <= quantity; i++) {
        const seqNum = prevCount + i;
        const ticketId = `BG-DEMO-${orderTag}-${String(seqNum).padStart(6, '0')}`;
        const ticketNumber = `BG-${String(seqNum).padStart(8, '0')}`;
        const qrPayload = buildCompactQrPayload({
          ticketId,
          ticketNumber,
          drawId,
          orderId,
          userId: ownerUid,
        });
        const paymentRef = utrNumber || gatewayPaymentId || orderId;
        const ticketFields: Record<string, unknown> = {
          ticketId,
          ticketNumber,
          userId: ownerUid,
          ...(ownerEmail ? { userEmail: ownerEmail.slice(0, 200) } : {}),
          drawId,
          drawName: freshDrawName.slice(0, 140),
          displayName: displayName.slice(0, 80),
          ticketStatus: 'ACTIVE',
          resultStatus: 'PENDING',
          qrPayload,
          qrCodeData: qrPayload,
          ticketPrice: unitPrice,
          amount,
          currency,
          paymentMethod: gatewayMode.slice(0, 40),
          paymentId: paymentRef.slice(0, 128),
          paymentRef: paymentRef.slice(0, 80),
          orderId,
          paymentOrderId: orderId,
          ...(utrNumber ? { utrNumber } : {}),
          paymentStatus: 'PAID',
        };

        ops.push({
          collection: 'tickets',
          docId: ticketId,
          mode: 'create',
          data: ticketFields,
          timestamps: ['entryDate', 'createdAt'],
        });

        generatedTickets.push({
          ...(ticketFields as unknown as TicketRecord),
          entryDate: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        });
      }

      const generatedIds = generatedTickets.map((t) => t.ticketId);
      const newEntryCount = prevOwned + quantity;

      if (freshEntry?.fields) {
        const needsCreatedAt = !freshEntry.fields.createdAt;
        ops.push({
          collection: 'demonstrationEntries',
          docId: entryDocId,
          mode: 'merge',
          data: {
            ticketId: generatedIds[0],
            displayName: displayName.slice(0, 80),
            ticketCount: newEntryCount,
            lastBatchTickets: generatedIds,
            lastOrderId: orderId,
          },
          timestamps: needsCreatedAt ? ['createdAt', 'updatedAt'] : ['updatedAt'],
        });
      } else {
        ops.push({
          collection: 'demonstrationEntries',
          docId: entryDocId,
          mode: 'create',
          data: {
            entryId: entryDocId,
            userId: ownerUid,
            drawId,
            ticketId: generatedIds[0],
            displayName: displayName.slice(0, 80),
            ticketCount: newEntryCount,
            lastBatchTickets: generatedIds,
            lastOrderId: orderId,
          },
          timestamps: ['createdAt', 'updatedAt'],
        });
      }

      const nextDrawEntries = currentEntries + quantity;
      const reachedCapacity = nextDrawEntries >= maxEntries;
      const lockMs = Date.now() + 2 * 60 * 60 * 1000;
      const drawNeedsCreatedAt = !freshDraw.fields.createdAt;
      const drawUpdateData: Record<string, unknown> = {
        currentEntries: nextDrawEntries,
        status: reachedCapacity ? 'RESULT_PENDING' : 'ACTIVE',
        ...(reachedCapacity ? { countdownEndsAtMs: lockMs } : {}),
      };
      ops.push({
        collection: 'demonstrationDraws',
        docId: drawId,
        mode: 'merge',
        data: drawUpdateData,
        timestamps: [
          ...(drawNeedsCreatedAt ? ['createdAt'] : []),
          ...(reachedCapacity ? ['lockedAt'] : []),
          'updatedAt',
        ],
      });

      ops.push({
        collection: 'counters',
        docId: 'tickets',
        mode: freshCounter?.fields ? 'merge' : 'create',
        data: { count: nextCount },
      });

      const nowIso = new Date().toISOString();
      ops.push({
        collection: 'paymentTransactions',
        docId: orderId,
        mode: 'merge',
        data: {
          ticketsIssued: true,
          issuedTicketIds: generatedIds,
          ticketGenerationStatus: 'ISSUED',
          ticketErrorReason: '',
          escalatedToAdmin: false,
          ...(isAdmin && !verifiedByAdmin
            ? { verifiedByAdmin: (authEmail || authUid).slice(0, 200) }
            : {}),
          updatedAtIso: nowIso,
        },
        timestamps: ['updatedAt'],
      });

      const commitRes = await commitFirestoreTransaction(txId, ops, serverToken);
      if (commitRes.ok) {
        recordPaymentTelemetry('payment_confirmed');
        const enriched = await enrichTicketsWithQr(generatedTickets);
        void emitTicketIssuedNotification({
          ownerUid,
          drawName: freshDrawName,
          orderId,
          ticketNumbers: generatedTickets.map((t) => t.ticketNumber || t.ticketId),
          bearerToken: serverToken,
        });
        return buildResponse({
          httpStatus: 200,
          verified: true,
          status: 'PAYMENT_SUCCESSFUL',
          drawName: freshDrawName,
          ticketsIssued: true,
          alreadyIssued: false,
          issuedNow: true,
          ticketGenerationStatus: 'ISSUED',
          ticketErrorReason: '',
          escalatedToAdmin: false,
          issuedTicketIds: generatedIds,
          tickets: enriched,
        });
      }

      lastFailureMsg = commitRes.error || `Transaction commit failed (${commitRes.status}).`;
      if (commitRes.status !== 409) {
        break;
      }
    }
  } finally {
    if (redisLockAcquired) {
      await redisCommand(['DEL', `pay:issue:${orderId}`]).catch(() => null);
    }
  }

  // 6. Payment succeeded, ticket generation failed -> mark FAILED_RETRY & escalate to admin cleanly
  const nowIso = new Date().toISOString();
  const safeReason = (lastFailureMsg || 'Temporary ticket issuance failure after verified payment.').slice(
    0,
    290,
  );
  await writeFirestoreDocWithToken(
    'paymentTransactions',
    orderId,
    {
      ticketGenerationStatus: 'FAILED_RETRY',
      ticketErrorReason: safeReason,
      escalatedToAdmin: true,
      updatedAtIso: nowIso,
    },
    serverToken,
    { mode: 'merge', timestamps: ['updatedAt'] },
  ).catch(() => null);

  recordSystemError('/api/payments/verify-and-issue', 'ERROR', `Ticket failure on paid ${orderId}`, safeReason);
  recordSecurityAlert('PAYMENT_ANOMALY', 'server', `Paid order ${orderId} queued for ticket retry: ${safeReason}`);
  void emitAdminTicketFailureNotification({
    ownerUid,
    orderId,
    drawName,
    reason: safeReason,
    utrNumber,
    bearerToken: serverToken,
    isAdmin,
  });

  return buildResponse({
    httpStatus: 202,
    verified: true,
    status: 'PAYMENT_SUCCESSFUL',
    ticketsIssued: false,
    alreadyIssued: false,
    issuedNow: false,
    ticketGenerationStatus: 'FAILED_RETRY',
    ticketErrorReason: safeReason,
    escalatedToAdmin: true,
    error:
      'Your payment is confirmed! Ticket generation is queued for automatic recovery—please do not pay again.',
  });
}

export async function verifyAndIssueOrder(params: {
  bearerToken: string;
  authUid: string;
  authEmail: string;
  isAdmin: boolean;
  orderId: string;
  triggerSource: 'STATUS_PAGE' | 'ADMIN_RETRY' | 'RECONCILE';
}): Promise<VerifyAndIssueResult> {
  const locks = getIssuanceLocks();
  const inFlight = locks.get(params.orderId);
  if (inFlight) {
    return inFlight;
  }
  const promise = verifyAndIssueOrderInternal(params).finally(() => {
    locks.delete(params.orderId);
  });
  locks.set(params.orderId, promise);
  return promise;
}
