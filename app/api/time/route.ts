import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json({
    serverNowMs: Date.now(),
    iso: new Date().toISOString(),
  });
}
