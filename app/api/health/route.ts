import { NextResponse } from 'next/server';
import {
  beginTrackedRequest,
  getTelemetrySnapshot,
  isRedisConfigured,
  recordRouteMetric,
} from '@/lib/enterprise-resilience';
import { checkFirestoreHealth } from '@/lib/firestore-rest';
import { getRuntimeYoupiPgConfig } from '@/lib/youpi-pg';

export const dynamic = 'force-dynamic';

export async function GET() {
  const start = performance.now();
  const done = beginTrackedRequest();
  try {
    const [dbHealth, ypCfg] = await Promise.all([
      checkFirestoreHealth(),
      getRuntimeYoupiPgConfig(),
    ]);
    const telemetry = getTelemetrySnapshot();

    const healthy = dbHealth.ok && telemetry.circuits.firestore?.state !== 'OPEN';
    const status = healthy ? 200 : 503;

    recordRouteMetric('/api/health', performance.now() - start, status);

    return NextResponse.json(
      {
        status: healthy ? 'HEALTHY' : 'DEGRADED',
        timestampIso: new Date().toISOString(),
        uptimeSeconds: telemetry.uptimeSeconds,
        database: {
          provider: 'Firebase Firestore',
          reachable: dbHealth.ok,
          latencyMs: dbHealth.latencyMs,
        },
        gateway: {
          provider: 'Youpi PG',
          configured: ypCfg.configured,
          mode: ypCfg.mode,
          verificationMode: ypCfg.verificationMode,
          webhookSecretConfigured: ypCfg.webhookSecretConfigured,
          circuitState: telemetry.circuits.youpi_pg?.state || 'CLOSED',
        },
        cache: {
          redisConfigured: isRedisConfigured(),
          mode: telemetry.system.redisMode,
        },
        runtime: {
          cpuPercent: telemetry.system.cpuPercent,
          rssMb: telemetry.system.rssMb,
          heapUsedMb: telemetry.system.heapUsedMb,
          concurrentRequests: telemetry.concurrentRequests,
        },
      },
      {
        status,
        headers: { 'Cache-Control': 'no-store' },
      },
    );
  } finally {
    done();
  }
}
