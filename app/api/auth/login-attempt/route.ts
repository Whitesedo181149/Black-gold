import { NextRequest, NextResponse } from 'next/server';
import {
  clearAttemptsForKeys,
  extractClientIp,
  formatLockCountdown,
  getLockStatusForKeys,
  recordFailedAttemptForKeys,
} from '@/lib/login-rate-limit';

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
  const ip = extractClientIp(req);
  const emailParam = (req.nextUrl.searchParams.get('email') || '').trim().toLowerCase().slice(0, 200);
  const scope = req.nextUrl.searchParams.get('scope') === 'admin' ? 'admin' : 'user';

  if (!emailParam) {
    const ipStatus = getLockStatusForKeys(buildKeys(scope, '', ip));
    return NextResponse.json({
      ip,
      ...ipStatus,
    });
  }

  const status = getLockStatusForKeys(buildKeys(scope, emailParam, ip));
  return NextResponse.json({
    ip,
    ...status,
  });
}

export async function POST(req: NextRequest) {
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
      const status = getLockStatusForKeys(keys);
      if (status.locked) {
        return NextResponse.json(
          {
            ...status,
            ip,
            error: `Maximum 5 wrong password attempts reached. Please try again after 1 hour (${formatLockCountdown(status.remainingMs)} remaining).`,
          },
          { status: 429 },
        );
      }
      return NextResponse.json({ ...status, ip });
    }

    if (action === 'success') {
      const current = getLockStatusForKeys(keys);
      if (current.locked) {
        return NextResponse.json(
          {
            ...current,
            ip,
            error: `Account sign-in is temporarily locked for 1 hour (${formatLockCountdown(current.remainingMs)} remaining).`,
          },
          { status: 429 },
        );
      }
      clearAttemptsForKeys(keys);
      return NextResponse.json({
        locked: false,
        attempts: 0,
        remainingAttempts: current.maxAttempts,
        maxAttempts: current.maxAttempts,
        lockedUntilMs: 0,
        remainingMs: 0,
        ip,
      });
    }

    const updated = recordFailedAttemptForKeys(keys);
    if (updated.locked) {
      return NextResponse.json(
        {
          ...updated,
          ip,
          error: `Wrong password entered 5 times. Login is locked for 1 hour — please try again after 1 hour (${formatLockCountdown(updated.remainingMs)} remaining).`,
        },
        { status: 429 },
      );
    }

    return NextResponse.json({
      ...updated,
      ip,
      error: `Invalid email or password. ${updated.remainingAttempts} attempt${updated.remainingAttempts === 1 ? '' : 's'} remaining before 1-hour lock (${updated.attempts}/${updated.maxAttempts}).`,
    });
  } catch (error) {
    console.error('Login attempt guard error:', error);
    return NextResponse.json({ error: 'Unable to verify login attempt status.' }, { status: 400 });
  }
}
