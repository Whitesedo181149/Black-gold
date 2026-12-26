import { NextRequest, NextResponse } from 'next/server';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';
import {
  beginTrackedRequest,
  checkRateLimit,
  recordPaymentTelemetry,
  recordRouteMetric,
  recordSystemError,
} from '@/lib/enterprise-resilience';
import {
  getPaymentTransactionDoc,
  isVerifiedAdminFromToken,
  queryAllPendingTransactionsRest,
  queryUserPaymentTransactionsRest,
  updatePaymentTransactionDoc,
} from '@/lib/firestore-rest';
import { fetchExternalYoupiPayment, getRuntimeYoupiPgConfig } from '@/lib/youpi-pg';
import type { PaymentTransactionRecord } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/youpi-pg/reconcile', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  };

  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';

    const rl = await checkRateLimit(`yp:rec:${authUser.uid}`, 30, 60_000);
    if (!rl.allowed) {
      return finish({ error: 'Too many reconciliation checks. Please wait briefly.' }, 429);
    }

    const body = (await req.json().catch(() => ({}))) as {
      orderId?: string;
      sweepAllPending?: boolean;
      adminSweep?: boolean;
    };

    const isAdminSweep = Boolean(body.adminSweep);
    if (isAdminSweep) {
      const isAdmin = await isVerifiedAdminFromToken(authUser.uid, authUser.email, bearerToken);
      if (!isAdmin) {
        return finish({ error: 'Admin privileges required for platform payment sweep.' }, 403);
      }
    }

    const cfg = await getRuntimeYoupiPgConfig();
    let targets: PaymentTransactionRecord[] = [];

    if (isAdminSweep) {
      targets = await queryAllPendingTransactionsRest(bearerToken);
    } else if (body.orderId) {
      const single = await getPaymentTransactionDoc(bearerToken, String(body.orderId).trim());
      if (single) {
        if (single.userId !== authUser.uid) {
          const isAdmin = await isVerifiedAdminFromToken(authUser.uid, authUser.email, bearerToken);
          if (!isAdmin) {
            return finish({ error: 'Not authorized to reconcile this order.' }, 403);
          }
        }
        targets = [single];
      }
    } else {
      targets = await queryUserPaymentTransactionsRest(bearerToken, authUser.uid);
    }

    const unresolved = targets.filter((tx) => {
      if (tx.gateway !== 'YOUPI_PG') return false;
      return (
        tx.status === 'PAYMENT_PENDING' ||
        tx.status === 'PAYMENT_PROCESSING' ||
        (tx.status === 'PAYMENT_SUCCESSFUL' && !tx.ticketsIssued)
      );
    });

    let updatedCount = 0;
    const results: Array<{
      orderId: string;
      drawId: string;
      previousStatus: string;
      newStatus: string;
      needsTicketIssuance: boolean;
      escalatedToAdmin: boolean;
      youpiPaymentId?: string;
      utrNumber?: string;
      paymentMethod?: string;
      amountPaid: number;
      currency: string;
      quantity: number;
      message: string;
    }> = [];

    for (const tx of unresolved.slice(0, 25)) {
      if (tx.status === 'PAYMENT_SUCCESSFUL' && !tx.ticketsIssued) {
        results.push({
          orderId: tx.orderId,
          drawId: tx.drawId,
          previousStatus: tx.status,
          newStatus: 'PAYMENT_SUCCESSFUL',
          needsTicketIssuance: true,
          escalatedToAdmin: Boolean(tx.escalatedToAdmin),
          youpiPaymentId: tx.youpiPaymentId,
          utrNumber: tx.utrNumber,
          paymentMethod: tx.paymentMethod || 'YOUPI_UPI',
          amountPaid: tx.amount,
          currency: tx.currency,
          quantity: tx.quantity,
          message: 'Payment is confirmed. Issuing your verified tickets.',
        });
        continue;
      }

      if (cfg.mode === 'external_portal' && tx.youpiPaymentId) {
        const upstream = await fetchExternalYoupiPayment(cfg, tx.youpiPaymentId);
        if (upstream) {
          const upper = (upstream.status || '').toUpperCase();
          const settlement = (upstream.settlementState || '').toUpperCase();
          const isReconciledOrPaid =
            upper === 'RECONCILED' ||
            settlement === 'RECONCILED' ||
            upper === 'PAID' ||
            upper === 'COMPLETED' ||
            (upper === 'SUCCESS' && upstream.method !== 'UPI');

          if (isReconciledOrPaid) {
            updatedCount += 1;
            await updatePaymentTransactionDoc(
              bearerToken,
              tx.orderId,
              {
                status: { stringValue: 'PAYMENT_SUCCESSFUL' },
                ...(upstream.utr ? { utrNumber: { stringValue: upstream.utr.slice(0, 40) } } : {}),
                paymentMethod: { stringValue: 'YOUPI_PORTAL' },
                escalatedToAdmin: { booleanValue: false },
              },
              true,
            );
            recordPaymentTelemetry('success');
            results.push({
              orderId: tx.orderId,
              drawId: tx.drawId,
              previousStatus: tx.status,
              newStatus: 'PAYMENT_SUCCESSFUL',
              needsTicketIssuance: !tx.ticketsIssued,
              escalatedToAdmin: false,
              youpiPaymentId: tx.youpiPaymentId,
              utrNumber: upstream.utr || tx.utrNumber,
              paymentMethod: 'YOUPI_PORTAL',
              amountPaid: tx.amount,
              currency: tx.currency,
              quantity: tx.quantity,
              message: 'Reconciled with YouPI PG portal. Tickets ready for issuance.',
            });
            continue;
          }

          if (upper === 'OBSERVED_SUCCESS' || upper === 'MANUAL_REVIEW') {
            updatedCount += 1;
            const escalated = upper === 'MANUAL_REVIEW';
            await updatePaymentTransactionDoc(
              bearerToken,
              tx.orderId,
              {
                status: { stringValue: 'PAYMENT_PROCESSING' },
                ...(upstream.utr ? { utrNumber: { stringValue: upstream.utr.slice(0, 40) } } : {}),
                escalatedToAdmin: { booleanValue: escalated },
              },
              true,
            );
            results.push({
              orderId: tx.orderId,
              drawId: tx.drawId,
              previousStatus: tx.status,
              newStatus: 'PAYMENT_PROCESSING',
              needsTicketIssuance: false,
              escalatedToAdmin: escalated,
              youpiPaymentId: tx.youpiPaymentId,
              utrNumber: upstream.utr || tx.utrNumber,
              paymentMethod: 'YOUPI_PORTAL',
              amountPaid: tx.amount,
              currency: tx.currency,
              quantity: tx.quantity,
              message:
                upper === 'MANUAL_REVIEW'
                  ? 'Flagged for manual bank-statement review by YouPI PG.'
                  : 'UPI payment alert observed — awaiting final bank statement reconciliation.',
            });
            continue;
          }

          if (upper === 'FAILED' || upper === 'EXPIRED' || upper === 'CANCELLED') {
            updatedCount += 1;
            const reason = `YouPI PG reported status ${upper}.`;
            await updatePaymentTransactionDoc(
              bearerToken,
              tx.orderId,
              {
                status: { stringValue: 'PAYMENT_FAILED' },
                failureReason: { stringValue: reason },
                escalatedToAdmin: { booleanValue: false },
              },
              true,
            );
            recordPaymentTelemetry('failure');
            results.push({
              orderId: tx.orderId,
              drawId: tx.drawId,
              previousStatus: tx.status,
              newStatus: 'PAYMENT_FAILED',
              needsTicketIssuance: false,
              escalatedToAdmin: false,
              youpiPaymentId: tx.youpiPaymentId,
              paymentMethod: tx.paymentMethod || 'YOUPI_PORTAL',
              amountPaid: tx.amount,
              currency: tx.currency,
              quantity: tx.quantity,
              message: reason,
            });
            continue;
          }
        }
      }

      const nextAttempts = Math.min(1000, Math.floor((tx.reconcileAttempts || 0) + 1));
      const createdMs =
        typeof tx.createdAt === 'string'
          ? Date.parse(tx.createdAt)
          : tx.createdAt instanceof Date
            ? tx.createdAt.getTime()
            : Date.now();
      const pendingMinutes = (Date.now() - createdMs) / 60_000;
      const shouldEscalate = pendingMinutes >= 15 || nextAttempts >= 5;
      const targetStatus = tx.utrNumber ? 'PAYMENT_PROCESSING' : tx.status;

      await updatePaymentTransactionDoc(
        bearerToken,
        tx.orderId,
        {
          status: { stringValue: targetStatus },
          reconcileAttempts: { integerValue: String(nextAttempts) },
          escalatedToAdmin: { booleanValue: shouldEscalate },
        },
        true,
      );

      results.push({
        orderId: tx.orderId,
        drawId: tx.drawId,
        previousStatus: tx.status,
        newStatus: targetStatus,
        needsTicketIssuance: false,
        escalatedToAdmin: shouldEscalate,
        youpiPaymentId: tx.youpiPaymentId,
        utrNumber: tx.utrNumber,
        paymentMethod: tx.paymentMethod || 'YOUPI_UPI',
        amountPaid: tx.amount,
        currency: tx.currency,
        quantity: tx.quantity,
        message: tx.utrNumber
          ? `UTR ${tx.utrNumber} is queued for Super Admin bank verification.`
          : 'Awaiting UPI payment & 12-digit UTR submission.',
      });
    }

    return finish({
      ok: true,
      mode: cfg.mode,
      checkedCount: unresolved.length,
      reconciledCount: updatedCount + results.filter((r) => r.needsTicketIssuance).length,
      results,
      confirmedPendingIssuance: results.filter((r) => r.needsTicketIssuance),
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return finish({ error: err.message }, err.status);
    }
    const msg = err instanceof Error ? err.message : 'Unable to reconcile Youpi PG transactions.';
    recordSystemError('/api/youpi-pg/reconcile', 'ERROR', msg);
    return finish({ error: msg }, 500);
  }
}
