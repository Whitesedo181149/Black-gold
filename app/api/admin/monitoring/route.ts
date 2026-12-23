import { NextRequest, NextResponse } from 'next/server';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';
import {
  beginTrackedRequest,
  getTelemetrySnapshot,
  recordRouteMetric,
} from '@/lib/enterprise-resilience';
import { checkFirestoreHealth, isVerifiedAdminFromToken } from '@/lib/firestore-rest';
import {
  getRazorpayConfig,
  verifyRazorpayGatewayCredentials,
} from '@/lib/razorpay-config';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const start = performance.now();
  const done = beginTrackedRequest();

  const finish = (body: unknown, status = 200) => {
    recordRouteMetric('/api/admin/monitoring', performance.now() - start, status);
    done();
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  };

  try {
    const authUser = await verifyFirebaseBearerToken(req, { requireEmailVerified: true });
    const bearerToken = req.headers.get('authorization')?.slice(7).trim() || '';
    const isAdmin = await isVerifiedAdminFromToken(authUser.uid, authUser.email, bearerToken);
    if (!isAdmin) {
      return finish({ error: 'Super Admin privileges required.' }, 403);
    }

    const verifyGateway = req.nextUrl.searchParams.get('verifyGateway') === '1';

    const [dbHealth, gatewayVerification] = await Promise.all([
      checkFirestoreHealth(),
      verifyGateway ? verifyRazorpayGatewayCredentials() : Promise.resolve(null),
    ]);

    const telemetry = getTelemetrySnapshot();
    const rzpCfg = getRazorpayConfig();

    return finish({
      generatedAtIso: new Date().toISOString(),
      database: {
        provider: 'Cloud Firestore',
        reachable: dbHealth.ok,
        latencyMs: dbHealth.latencyMs,
      },
      gateway: {
        provider: 'Razorpay',
        configured: rzpCfg.configured,
        mode: rzpCfg.mode,
        maskedKeyId: rzpCfg.maskedKeyId,
        verificationMode: rzpCfg.verificationMode,
        webhookSecretConfigured: rzpCfg.webhookSecretConfigured,
        circuitState: telemetry.circuits.razorpay?.state || 'CLOSED',
        ...(gatewayVerification ? { lastVerification: gatewayVerification } : {}),
      },
      ...telemetry,
    });
  } catch (err) {
    if (err instanceof FirebaseTokenError) {
      return finish({ error: err.message }, err.status);
    }
    return finish({ error: 'Failed to collect monitoring metrics.' }, 500);
  }
}
