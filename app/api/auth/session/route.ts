import { NextRequest, NextResponse } from 'next/server';
import { FirebaseTokenError, verifyFirebaseBearerToken } from '@/lib/server-firebase-auth';

export async function GET(req: NextRequest) {
  try {
    const verified = await verifyFirebaseBearerToken(req, {
      requireEmailVerified: false,
    });
    return NextResponse.json({
      authenticated: true,
      uid: verified.uid,
      email: verified.email,
      emailVerified: verified.emailVerified,
    });
  } catch (error) {
    if (error instanceof FirebaseTokenError) {
      return NextResponse.json(
        { authenticated: false, error: error.message },
        { status: error.status },
      );
    }
    return NextResponse.json(
      { authenticated: false, error: 'Failed to verify authentication token.' },
      { status: 500 },
    );
  }
}
