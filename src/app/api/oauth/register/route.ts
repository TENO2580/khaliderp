import { NextRequest, NextResponse } from 'next/server';
import { connectorCorsHeaders } from '@/lib/ai-connector/auth';
import { registerDynamicClient } from '@/lib/ai-connector/oauth';

export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: connectorCorsHeaders() });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const registration = await registerDynamicClient(body);
    return NextResponse.json(registration, {
      status: 201,
      headers: connectorCorsHeaders({ 'Cache-Control': 'no-store' }),
    });
  } catch (err: any) {
    return NextResponse.json(
      {
        error: 'invalid_client_metadata',
        error_description: err?.message || 'Invalid client registration payload',
      },
      {
        status: 400,
        headers: connectorCorsHeaders({ 'Cache-Control': 'no-store' }),
      }
    );
  }
}
