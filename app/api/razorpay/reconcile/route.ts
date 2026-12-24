import { NextRequest, NextResponse } from 'next/server';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';
import {
  beginTrackedRequest,
  CircuitOpenError,
  fetchWithResilience,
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
  type FirestoreValue,
} from '@/lib/firestore-rest';
import { getRazorpayBasicAuthHeader, getRazorpayConfig } from '@/lib/razorpay-config';
import type { PaymentLifecycleStatus, PaymentTransactionRecord } from '@/lib/types';

export const dynamic = 'force-dynamic';

interface ReconciledResult {
  orderId: string;
  drawId: string;
  previousStatus: PaymentLifecycleStatus;
  newStatus: PaymentLifecycleStatus;
  ticketsIssued: boolean;
  needsTicketIssuance: boolean;
  razorpayPaymentId?: string;
  paymentMethod?: string;
  amountPaid?: number;
  currency: string;
  quantity: number;
  escalatedToAdmin: boolean;
  message: string;
}

interface RazorpayPaymentItem {
  id?: string;
  order_id?: string;
  status?: string;
  amount?: number;
  amount_refunded?: number;
  refund_status?: string | null;
  currency?: string;
  method?: string;
  error_description?: string;
}

interface RazorpayRefundItem {
  id?: string;
  amount?: number;
  status?: string;
}

export async function POST(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();

  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/razorpay/reconcile', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status });
  };

  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';

    const cfg = getRazorpayConfig();
    if (!cfg.configured) {
      return finish({ error: 'Razorpay API keys are not configured on the server.' }, 503);
    }

    const body = (await req.json().catch(() => ({}))) as {
      orderId?: unknown;
      sweepAllPending?: unknown;
      adminSweep?: unknown;
    };

    const singleOrderId = typeof body.orderId === 'string' ? body.orderId.trim() : '';
    const adminSweep = body.adminSweep === true;
    const isAdmin = adminSweep
      ? await isVerifiedAdminFromToken(authUser.uid, authUser.email, bearerToken)
      : false;

    if (adminSweep && !isAdmin) {
      return finish({ error: 'Super Admin privileges required for global reconciliation.' }, 403);
    }

    let targets: PaymentTransactionRecord[] = [];
    if (singleOrderId) {
      const txDoc = await getPaymentTransactionDoc(bearerToken, singleOrderId);
      if (!txDoc) {
        return finish({ error: 'Transaction record not found.' }, 404);
      }
      if (txDoc.userId !== authUser.uid) {
        const adminCheck = await isVerifiedAdminFromToken(authUser.uid, authUser.email, bearerToken);
        if (!adminCheck) {
          return finish({ error: 'Forbidden transaction reconciliation request.' }, 403);
        }
      }
      targets = [txDoc];
    } else if (isAdmin) {
      const all = await queryAllPendingTransactionsRest(bearerToken);
      targets = all.filter(
        (t) =>
          t.gateway === 'RAZORPAY' &&
          (t.status === 'PAYMENT_PENDING' ||
            t.status === 'PAYMENT_PROCESSING' ||
            t.status === 'REFUND_INITIATED' ||
            t.status === 'REFUND_PROCESSING' ||
            (t.status === 'PAYMENT_SUCCESSFUL' && !t.ticketsIssued)),
      );
    } else {
      const userTxs = await queryUserPaymentTransactionsRest(bearerToken, authUser.uid);
      targets = userTxs.filter(
        (t) =>
          t.gateway === 'RAZORPAY' &&
          (t.status === 'PAYMENT_PENDING' ||
            t.status === 'PAYMENT_PROCESSING' ||
            t.status === 'REFUND_INITIATED' ||
            t.status === 'REFUND_PROCESSING' ||
            (t.status === 'PAYMENT_SUCCESSFUL' && !t.ticketsIssued)),
      );
    }

    const authHeader = getRazorpayBasicAuthHeader(cfg);
    const results: ReconciledResult[] = [];

    for (const tx of targets.slice(0, 25)) {
      const attempts = (tx.reconcileAttempts || 0) + 1;
      const createdAtMs =
        typeof tx.createdAt === 'string' ? Date.parse(tx.createdAt) : Date.now();
      const pendingMinutes = (Date.now() - createdAtMs) / 60_000;

      const payRes = await fetchWithResilience(
        'razorpay',
        `https://api.razorpay.com/v1/orders/${encodeURIComponent(tx.orderId)}/payments`,
        { headers: { Authorization: authHeader } },
        { timeoutMs: 6000, maxRetries: 2, idempotent: true },
      );

      if (!payRes.ok) {
        results.push({
          orderId: tx.orderId,
          drawId: tx.drawId,
          previousStatus: tx.status,
          newStatus: tx.status,
          ticketsIssued: tx.ticketsIssued,
          needsTicketIssuance: false,
          currency: tx.currency,
          quantity: tx.quantity,
          escalatedToAdmin: Boolean(tx.escalatedToAdmin),
          message: 'Payment gateway temporarily unreachable. Will retry automatically.',
        });
        continue;
      }

      const payJson = (await payRes.json()) as { items?: RazorpayPaymentItem[] };
      const items = Array.isArray(payJson.items) ? payJson.items : [];
      const captured = items.find((p) => p.status === 'captured' || p.status === 'authorized');
      const failed = items.find((p) => p.status === 'failed');

      // Check refund synchronization if payment exists
      if (captured?.id) {
        const rawMethod = (captured.method || 'gateway')
          .toUpperCase()
          .replace(/[^A-Z0-9_]/g, '');
        const methodLabel = `RAZORPAY_${rawMethod}`.slice(0, 40);
        let newStatus: PaymentLifecycleStatus = 'PAYMENT_SUCCESSFUL';
        const patch: Record<string, FirestoreValue> = {
          status: { stringValue: newStatus },
          razorpayPaymentId: { stringValue: captured.id },
          paymentMethod: { stringValue: methodLabel },
          reconcileAttempts: { integerValue: String(attempts) },
          escalatedToAdmin: { booleanValue: false },
        };

        // Sync refunds directly from Razorpay if a refund has been initiated or refunded at gateway
        if (
          tx.refundStatus === 'INITIATED' ||
          tx.refundStatus === 'PROCESSING' ||
          (captured.amount_refunded && captured.amount_refunded > 0)
        ) {
          const refRes = await fetchWithResilience(
            'razorpay',
            `https://api.razorpay.com/v1/payments/${encodeURIComponent(captured.id)}/refunds`,
            { headers: { Authorization: authHeader } },
            { timeoutMs: 6000, maxRetries: 1, idempotent: true },
          );
          if (refRes.ok) {
            const refJson = (await refRes.json()) as { items?: RazorpayRefundItem[] };
            const latestRefund = refJson.items?.[0];
            if (latestRefund) {
              patch.refundId = { stringValue: (latestRefund.id || '').slice(0, 80) };
              patch.refundAmount = { doubleValue: (latestRefund.amount || 0) / 100 };
              if (latestRefund.status === 'processed') {
                newStatus = 'REFUND_COMPLETED';
                patch.status = { stringValue: newStatus };
                patch.refundStatus = { stringValue: 'COMPLETED' };
              } else if (latestRefund.status === 'failed') {
                newStatus = 'REFUND_FAILED';
                patch.status = { stringValue: newStatus };
                patch.refundStatus = { stringValue: 'FAILED' };
              } else {
                newStatus = 'REFUND_PROCESSING';
                patch.status = { stringValue: newStatus };
                patch.refundStatus = { stringValue: 'PROCESSING' };
              }
            }
          }
        }

        await updatePaymentTransactionDoc(bearerToken, tx.orderId, patch, true);
        if (tx.status !== 'PAYMENT_SUCCESSFUL' && newStatus === 'PAYMENT_SUCCESSFUL') {
          recordPaymentTelemetry('success');
        }

        const isRefunded = newStatus.startsWith('REFUND_');
        results.push({
          orderId: tx.orderId,
          drawId: tx.drawId,
          previousStatus: tx.status,
          newStatus,
          ticketsIssued: tx.ticketsIssued,
          needsTicketIssuance: !tx.ticketsIssued && !isRefunded,
          razorpayPaymentId: captured.id,
          paymentMethod: methodLabel,
          amountPaid: Number(captured.amount || 0) / 100,
          currency: (captured.currency || tx.currency || 'INR').toUpperCase(),
          quantity: tx.quantity,
          escalatedToAdmin: false,
          message: !tx.ticketsIssued
            ? 'Your payment was confirmed by Razorpay! Issuing your tickets now.'
            : 'Payment verified and reconciled.',
        });
        continue;
      }

      if (failed) {
        const reason = failed.error_description || 'Payment failed at gateway.';
        await updatePaymentTransactionDoc(
          bearerToken,
          tx.orderId,
          {
            status: { stringValue: 'PAYMENT_FAILED' },
            ...(failed.id ? { razorpayPaymentId: { stringValue: failed.id } } : {}),
            failureReason: { stringValue: reason.slice(0, 400) },
            reconcileAttempts: { integerValue: String(attempts) },
            escalatedToAdmin: { booleanValue: false },
          },
          true,
        );
        if (tx.status !== 'PAYMENT_FAILED') {
          recordPaymentTelemetry('failure');
        }
        results.push({
          orderId: tx.orderId,
          drawId: tx.drawId,
          previousStatus: tx.status,
          newStatus: 'PAYMENT_FAILED',
          ticketsIssued: false,
          needsTicketIssuance: false,
          razorpayPaymentId: failed.id,
          currency: tx.currency,
          quantity: tx.quantity,
          escalatedToAdmin: false,
          message: `Payment failed: ${reason} You can safely retry your purchase.`,
        });
        continue;
      }

      // Still no payment or created/pending at Razorpay (Scenario B / E)
      const escalate = pendingMinutes >= 15 || attempts >= 5;
      const newStatus: PaymentLifecycleStatus =
        tx.status === 'PAYMENT_PROCESSING' ? 'PAYMENT_PROCESSING' : 'PAYMENT_PENDING';

      await updatePaymentTransactionDoc(
        bearerToken,
        tx.orderId,
        {
          status: { stringValue: newStatus },
          reconcileAttempts: { integerValue: String(attempts) },
          escalatedToAdmin: { booleanValue: escalate },
        },
        true,
      );

      results.push({
        orderId: tx.orderId,
        drawId: tx.drawId,
        previousStatus: tx.status,
        newStatus,
        ticketsIssued: tx.ticketsIssued,
        needsTicketIssuance: false,
        currency: tx.currency,
        quantity: tx.quantity,
        escalatedToAdmin: escalate,
        message: escalate
          ? 'Payment is still pending verification for an extended duration and has been escalated for administrative review.'
          : 'Your payment status is pending with Razorpay. Please check back in a few moments before retrying.',
      });
    }

    return finish({
      reconciledCount: results.length,
      results,
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return finish({ error: err.message }, err.status);
    }
    if (err instanceof CircuitOpenError) {
      return finish({ error: err.message }, 503);
    }
    recordSystemError(
      '/api/razorpay/reconcile',
      'ERROR',
      err instanceof Error ? err.message : 'Reconcile error',
    );
    return finish({ error: 'Unable to reconcile transaction status.' }, 500);
  }
}
