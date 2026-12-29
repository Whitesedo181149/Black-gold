import { NextRequest, NextResponse } from 'next/server';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';
import {
  beginTrackedRequest,
  recordRouteMetric,
  recordSecurityAlert,
  recordSystemError,
  setCachedValue,
} from '@/lib/enterprise-resilience';
import {
  getFirestoreDocWithToken,
  isVerifiedAdminFromToken,
  writeFirestoreDocWithToken,
} from '@/lib/firestore-rest';
import { getServerToken } from '@/lib/server-token';
import type { DrawStatus } from '@/lib/types';

export const dynamic = 'force-dynamic';

const VALID_DRAW_STATUSES = new Set<DrawStatus>([
  'DRAFT',
  'UPCOMING',
  'ACTIVE',
  'FULL',
  'LOCKED',
  'RESULT_PENDING',
  'COMPLETED',
]);

export async function POST(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/admin/draws', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  };

  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';
    const isAdmin = await isVerifiedAdminFromToken(authUser.uid, authUser.email, bearerToken);

    if (!isAdmin) {
      recordSecurityAlert(
        'AUTH_LOCKOUT',
        authUser.uid,
        `Non-admin user ${authUser.email || authUser.uid} attempted demonstrationDraws write`,
      );
      return finish({ error: 'Admin privileges required to manage demonstration draws.' }, 403);
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const rawDrawId = typeof body.drawId === 'string' ? body.drawId.trim() : '';
    const drawId = rawDrawId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
    if (!drawId || !/^[a-zA-Z0-9_-]{1,128}$/.test(drawId)) {
      return finish({ error: 'Valid drawId (1-128 alphanumeric, _ or - characters) is required.' }, 400);
    }

    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 140) : '';
    const prizeTitle = typeof body.prizeTitle === 'string' ? body.prizeTitle.trim().slice(0, 140) : '';
    const prizeDescription =
      typeof body.prizeDescription === 'string' ? body.prizeDescription.trim().slice(0, 1200) : '';
    const description =
      typeof body.description === 'string' ? body.description.trim().slice(0, 1200) : '';
    const prizeImageUrl =
      typeof body.prizeImageUrl === 'string' ? body.prizeImageUrl.trim().slice(0, 200000) : '';

    if (name.length < 2 || prizeTitle.length < 2 || prizeDescription.length < 2) {
      return finish(
        { error: 'Draw name, prize title, and prize description must each be at least 2 characters.' },
        400,
      );
    }

    const ticketPriceRaw = Number(body.ticketPrice ?? 199);
    const ticketPrice = Number.isFinite(ticketPriceRaw)
      ? Math.max(0, Math.min(10_000_000, Math.round(ticketPriceRaw * 100) / 100))
      : 199;
    const currency =
      (typeof body.currency === 'string' ? body.currency.trim().toUpperCase().slice(0, 10) : '') || 'INR';

    const maxEntriesRaw = Number(body.maxEntries);
    const maxEntries = Number.isFinite(maxEntriesRaw)
      ? Math.max(3, Math.min(1_000_000_000, Math.floor(maxEntriesRaw)))
      : 1000;

    const currentEntriesRaw = Number(body.currentEntries ?? 0);
    const currentEntries = Number.isFinite(currentEntriesRaw)
      ? Math.max(0, Math.min(maxEntries, Math.floor(currentEntriesRaw)))
      : 0;

    const startDate =
      (typeof body.startDate === 'string' ? body.startDate.trim().slice(0, 40) : '') ||
      new Date().toISOString().slice(0, 10);
    const closingTime =
      typeof body.closingTime === 'string' ? body.closingTime.trim().slice(0, 60) : '';
    const finalResultTime =
      typeof body.finalResultTime === 'string' ? body.finalResultTime.trim().slice(0, 60) : '';

    const rawStatus = typeof body.status === 'string' ? body.status.trim().toUpperCase() : 'ACTIVE';
    const status: DrawStatus = VALID_DRAW_STATUSES.has(rawStatus as DrawStatus)
      ? (rawStatus as DrawStatus)
      : 'ACTIVE';

    const parsedCloseMs = closingTime ? Date.parse(closingTime) : NaN;
    const rawCountdown =
      body.countdownEndsAtMs !== undefined && body.countdownEndsAtMs !== null
        ? Number(body.countdownEndsAtMs)
        : !Number.isNaN(parsedCloseMs)
          ? parsedCloseMs
          : undefined;
    const countdownEndsAtMs =
      typeof rawCountdown === 'number' && Number.isFinite(rawCountdown) && rawCountdown > 0
        ? Math.floor(rawCountdown)
        : undefined;

    const auditHash =
      typeof body.auditHash === 'string' ? body.auditHash.trim().slice(0, 128) : '';

    const existingDoc = await getFirestoreDocWithToken('demonstrationDraws', drawId, bearerToken);
    const exists = Boolean(existingDoc?.fields);
    const hasCreatedAt = Boolean(existingDoc?.fields?.createdAt);

    const payload: Record<string, unknown> = {
      drawId,
      name,
      description,
      prizeTitle,
      prizeDescription,
      prizeImageUrl,
      ticketPrice,
      currency,
      maxEntries,
      currentEntries,
      startDate,
      ...(closingTime ? { closingTime } : {}),
      ...(finalResultTime ? { finalResultTime } : {}),
      status,
      ...(countdownEndsAtMs ? { countdownEndsAtMs } : {}),
      ...(auditHash ? { auditHash } : {}),
    };

    const serverToken = await getServerToken();
    const writeRes = await writeFirestoreDocWithToken(
      'demonstrationDraws',
      drawId,
      payload,
      serverToken,
      {
        mode: exists ? 'merge' : 'create',
        timestamps: !exists || !hasCreatedAt ? ['createdAt', 'updatedAt'] : ['updatedAt'],
      },
    );

    if (!writeRes.ok) {
      recordSystemError(
        '/api/admin/draws',
        'ERROR',
        `Failed to save demonstrationDraws/${drawId} (${writeRes.status})`,
        writeRes.error,
      );
      return finish(
        {
          error:
            writeRes.status === 403
              ? 'Firestore rejected the write due to Admin permission or schema validation constraints.'
              : 'Unable to save draw in Firestore right now.',
        },
        writeRes.status === 403 ? 403 : 500,
      );
    }

    await setCachedValue('public_draws_v1', null, 1);

    return finish({
      saved: true,
      isNew: !exists,
      drawId,
      status,
      currentEntries,
      maxEntries,
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return finish({ error: err.message }, err.status);
    }
    return finish({ error: 'Unable to save demonstration draw.' }, 500);
  }
}
