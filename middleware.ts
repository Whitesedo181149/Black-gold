import { NextRequest, NextResponse } from 'next/server';

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};

interface EdgeRateBucket {
  count: number;
  resetAtMs: number;
}

declare global {
  var _bgEdgeRateBuckets: Map<string, EdgeRateBucket> | undefined;
}

function getBuckets(): Map<string, EdgeRateBucket> {
  if (!globalThis._bgEdgeRateBuckets) {
    globalThis._bgEdgeRateBuckets = new Map<string, EdgeRateBucket>();
  }
  return globalThis._bgEdgeRateBuckets;
}

async function checkEdgeRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number,
): Promise<{ allowed: boolean; remaining: number; resetAtMs: number; limit: number }> {
  const now = Date.now();
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (redisUrl && redisToken) {
    try {
      const incrRes = await fetch(redisUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${redisToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(['INCR', `rl:${key}`]),
      });
      if (incrRes.ok) {
        const data = (await incrRes.json()) as { result?: number };
        const count = Number(data.result || 1);
        if (count === 1) {
          await fetch(redisUrl, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${redisToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(['PEXPIRE', `rl:${key}`, windowMs]),
          }).catch(() => {});
        }
        return {
          allowed: count <= maxRequests,
          remaining: Math.max(0, maxRequests - count),
          resetAtMs: now + windowMs,
          limit: maxRequests,
        };
      }
    } catch {
      // Fall back gracefully to local bucket when Redis is unreachable
    }
  }

  const buckets = getBuckets();
  if (buckets.size > 15000) {
    for (const [k, b] of buckets.entries()) {
      if (b.resetAtMs <= now) buckets.delete(k);
    }
  }

  const existing = buckets.get(key);
  if (!existing || existing.resetAtMs <= now) {
    const next = { count: 1, resetAtMs: now + windowMs };
    buckets.set(key, next);
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - 1),
      resetAtMs: next.resetAtMs,
      limit: maxRequests,
    };
  }

  existing.count += 1;
  return {
    allowed: existing.count <= maxRequests,
    remaining: Math.max(0, maxRequests - existing.count),
    resetAtMs: existing.resetAtMs,
    limit: maxRequests,
  };
}

function getClientIp(req: NextRequest): string {
  const raw =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip')?.trim() ||
    req.headers.get('cf-connecting-ip')?.trim() ||
    'unknown';
  return raw.replace(/^::ffff:/i, '').slice(0, 64) || 'unknown';
}

function applySecurityHeaders(res: NextResponse, requestId: string): NextResponse {
  res.headers.set('X-Request-Id', requestId);
  res.headers.set('X-Content-Type-Options', 'nosniff');
  res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.headers.set('X-DNS-Prefetch-Control', 'off');
  res.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  return res;
}

export async function middleware(req: NextRequest) {
  const requestId =
    req.headers.get('x-request-id') ||
    (typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `req-${Date.now().toString(36)}`);
  const pathname = req.nextUrl.pathname;

  if (pathname.startsWith('/api/') && !pathname.startsWith('/api/youpi-pg/webhook')) {
    const ip = getClientIp(req);
    const isAuthMutation = pathname.startsWith('/api/auth/') && req.method === 'POST';
    const isPaymentMutation = pathname.startsWith('/api/youpi-pg/') && req.method === 'POST';

    const bucket = isAuthMutation
      ? `mw:auth:${ip}`
      : isPaymentMutation
        ? `mw:pay:${ip}`
        : `mw:api:${ip}`;
    const limit = isAuthMutation ? 60 : isPaymentMutation ? 40 : 300;
    const rl = await checkEdgeRateLimit(bucket, limit, 60_000);

    if (!rl.allowed) {
      const retryAfterSec = Math.max(1, Math.ceil((rl.resetAtMs - Date.now()) / 1000));
      const blocked = NextResponse.json(
        {
          error: 'Too many requests detected. Please wait a moment and retry safely.',
          retryAfterSec,
        },
        { status: 429 },
      );
      blocked.headers.set('Retry-After', String(retryAfterSec));
      blocked.headers.set('X-RateLimit-Limit', String(rl.limit));
      blocked.headers.set('X-RateLimit-Remaining', '0');
      blocked.headers.set('X-RateLimit-Reset', String(Math.ceil(rl.resetAtMs / 1000)));
      return applySecurityHeaders(blocked, requestId);
    }

    const next = NextResponse.next();
    next.headers.set('X-RateLimit-Limit', String(rl.limit));
    next.headers.set('X-RateLimit-Remaining', String(rl.remaining));
    next.headers.set('X-RateLimit-Reset', String(Math.ceil(rl.resetAtMs / 1000)));
    return applySecurityHeaders(next, requestId);
  }

  return applySecurityHeaders(NextResponse.next(), requestId);
}
