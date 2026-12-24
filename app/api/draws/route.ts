import { NextResponse } from 'next/server';
import {
  beginTrackedRequest,
  fetchWithResilience,
  getCachedValue,
  recordRouteMetric,
  setCachedValue,
} from '@/lib/enterprise-resilience';
import { getProjectDbBaseUrl } from '@/lib/firestore-rest';
import { PREVIEW_DRAWS } from '@/lib/default-cms';

export const dynamic = 'force-dynamic';

export async function GET() {
  const start = performance.now();
  const done = beginTrackedRequest();
  try {
    const cached = await getCachedValue<unknown>('public_draws_v1');
    if (cached) {
      recordRouteMetric('/api/draws', performance.now() - start, 200);
      return NextResponse.json(
        { source: 'cache', draws: cached },
        {
          headers: {
            'Cache-Control': 'public, s-maxage=10, stale-while-revalidate=30',
            'X-Cache': 'HIT',
          },
        },
      );
    }

    const res = await fetchWithResilience(
      'firestore',
      `${getProjectDbBaseUrl()}/demonstrationDraws?pageSize=30`,
      {},
      { timeoutMs: 5000, maxRetries: 1, idempotent: true },
    ).catch(() => null);

    let draws: unknown = PREVIEW_DRAWS;
    if (res && res.ok) {
      const json = (await res.json()) as {
        documents?: Array<{ fields?: Record<string, Record<string, unknown>> }>;
      };
      if (Array.isArray(json.documents) && json.documents.length > 0) {
        draws = json.documents.map((d) => {
          const f = d.fields || {};
          const str = (k: string) => (typeof f[k]?.stringValue === 'string' ? f[k].stringValue : '');
          const num = (k: string) =>
            typeof f[k]?.doubleValue === 'number'
              ? Number(f[k].doubleValue)
              : typeof f[k]?.integerValue === 'string'
                ? Number(f[k].integerValue) || 0
                : 0;
          return {
            drawId: str('drawId'),
            name: str('name'),
            description: str('description'),
            prizeTitle: str('prizeTitle'),
            prizeDescription: str('prizeDescription'),
            prizeImageUrl: str('prizeImageUrl'),
            ticketPrice: num('ticketPrice'),
            currency: str('currency') || 'INR',
            maxEntries: num('maxEntries'),
            currentEntries: num('currentEntries'),
            startDate: str('startDate'),
            closingTime: str('closingTime'),
            finalResultTime: str('finalResultTime'),
            status: str('status') || 'ACTIVE',
            countdownEndsAtMs: num('countdownEndsAtMs') || undefined,
          };
        });
      }
    }

    await setCachedValue('public_draws_v1', draws, 10_000);
    recordRouteMetric('/api/draws', performance.now() - start, 200);
    return NextResponse.json(
      { source: 'origin', draws },
      {
        headers: {
          'Cache-Control': 'public, s-maxage=10, stale-while-revalidate=30',
          'X-Cache': 'MISS',
        },
      },
    );
  } finally {
    done();
  }
}
