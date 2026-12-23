import { NextRequest, NextResponse } from 'next/server';
import {
  clearAttemptsForKeysAsync,
  extractClientIp,
  formatLockCountdown,
  getLockStatusForKeysAsync,
  recordFailedAttemptForKeysAsync,
} from '@/lib/login-rate-limit';
import {
  beginTrackedRequest,
  recordAuthTelemetry,
  recordRouteMetric,
  recordSecurityAlert,
} from '@/lib/enterprise-resilience';

function buildKeys(scope: 'user' | 'admin', email: string, ip: string): string[] {
  const keys: string[] = [];
  if (email) {
    keys.push(`${scope}:email:${email}`);
  }
  if (ip && ip !== 'unknown') {
    keys.push(`${scope}:ip:${ip}`);
  }
  if (keys.length === 0) {
    keys.push(`${scope}:fallback`);
  }
  return keys;
}

export async function GET(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  try {
    const ip = extractClientIp(req);
    const emailParam = (req.nextUrl.searchParams.get('email') || '').trim().toLowerCase().slice(0, 200);
    const scope = req.nextUrl.searchParams.get('scope') === 'admin' ? 'admin' : 'user';

    if (!emailParam) {
      const ipStatus = await getLockStatusForKeysAsync(buildKeys(scope, '', ip));
      recordRouteMetric('/api/auth/login-attempt', performance.now() - start, 200);
      return NextResponse.json({
        ip,
        ...ipStatus,
      });
    }

    const status = await getLockStatusForKeysAsync(buildKeys(scope, emailParam, ip));
    recordRouteMetric('/api/auth/login-attempt', performance.now() - start, 200);
    return NextResponse.json({
      ip,
      ...status,
    });
  } finally {
    done();
  }
}

export async function POST(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();
  recordAuthTelemetry('start');

  const finish = (body: unknown, status = 200) => {
    recordAuthTelemetry('end');
    recordRouteMetric('/api/auth/login-attempt', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status });
  };

  try {
    const ip = extractClientIp(req);
    const body = (await req.json()) as {
      action?: unknown;
      email?: unknown;
      scope?: unknown;
    };

    const action =
      body.action === 'failure'
        ? 'failure'
        : body.action === 'success'
          ? 'success'
          : 'check';
    const scope = body.scope === 'admin' ? 'admin' : 'user';
    const email =
      typeof body.email === 'string' ? body.email.trim().toLowerCase().slice(0, 200) : '';
    const keys = buildKeys(scope, email, ip);

    if (action === 'check') {
      const status = await getLockStatusForKeysAsync(keys);
      if (status.locked) {
        return finish(
          {
            ...status,
            ip,
            error: `Maximum 5 wrong password attempts reached. Please try again after 1 hour (${formatLockCountdown(status.remainingMs)} remaining).`,
          },
          429,
        );
      }
      return finish({ ...status, ip });
    }

    if (action === 'success') {
      const current = await getLockStatusForKeysAsync(keys);
      if (current.locked) {
        return finish(
          {
            ...current,
            ip,
            error: `Account sign-in is temporarily locked for 1 hour (${formatLockCountdown(current.remainingMs)} remaining).`,
          },
          429,
        );
      }
      await clearAttemptsForKeysAsync(keys);
      recordAuthTelemetry('success');
      return finish({
        locked: false,
        attempts: 0,
        remainingAttempts: current.maxAttempts,
        maxAttempts: current.maxAttempts,
        lockedUntilMs: 0,
        remainingMs: 0,
        ip,
      });
    }

    recordAuthTelemetry('failure');
    const updated = await recordFailedAttemptForKeysAsync(keys);
    if (updated.locked) {
      recordSecurityAlert(
        'AUTH_LOCKOUT',
        ip,
        `1-hour ${scope} lockout triggered after 5 wrong password attempts${email ? ` (${email})` : ''}.`,
      );
      return finish(
        {
          ...updated,
          ip,
          error: `Wrong password entered 5 times. Login is locked for 1 hour — please try again after 1 hour (${formatLockCountdown(updated.remainingMs)} remaining).`,
        },
        429,
      );
    }

    return finish({
      ...updated,
      ip,
      error: `Invalid email or password. ${updated.remainingAttempts} attempt${updated.remainingAttempts === 1 ? '' : 's'} remaining before 1-hour lock (${updated.attempts}/${updated.maxAttempts}).`,
    });
  } catch (error) {
    console.error('Login attempt guard error:', error);
    return finish({ error: 'Unable to verify login attempt status.' }, 400);
  }
}
