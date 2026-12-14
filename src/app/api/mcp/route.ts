import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  buildWwwAuthenticateHeader,
  connectorCorsHeaders,
  getRequestOrigin,
  verifyConnectorAuth,
} from '@/lib/ai-connector/auth';
import { handleMcpJsonRpc, type JsonRpcRequest } from '@/lib/ai-connector/mcp-server';

export const dynamic = 'force-dynamic';

function unauthorizedMcpResponse(origin: string, message = 'Authentication required') {
  return NextResponse.json(
    { error: 'unauthorized', message },
    {
      status: 401,
      headers: connectorCorsHeaders({
        'WWW-Authenticate': buildWwwAuthenticateHeader(origin),
        'Cache-Control': 'no-store',
      }),
    }
  );
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: connectorCorsHeaders() });
}

export async function GET(req: NextRequest) {
  const origin = getRequestOrigin(req);
  const ctx = await verifyConnectorAuth(req.headers.get('authorization'));
  if (!ctx) {
    return unauthorizedMcpResponse(origin);
  }

  // Per MCP Streamable HTTP spec, servers that do not emit async SSE push streams return 405
  return new NextResponse('Method Not Allowed', {
    status: 405,
    headers: connectorCorsHeaders({ Allow: 'POST, DELETE, OPTIONS' }),
  });
}

export async function DELETE(req: NextRequest) {
  const origin = getRequestOrigin(req);
  const ctx = await verifyConnectorAuth(req.headers.get('authorization'));
  if (!ctx) {
    return unauthorizedMcpResponse(origin);
  }

  return new NextResponse(null, {
    status: 204,
    headers: connectorCorsHeaders(),
  });
}

export async function POST(req: NextRequest) {
  const origin = getRequestOrigin(req);
  const ctx = await verifyConnectorAuth(req.headers.get('authorization'));
  if (!ctx) {
    return unauthorizedMcpResponse(origin);
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: Invalid JSON payload' },
      },
      { status: 400, headers: connectorCorsHeaders() }
    );
  }

  const ipAddress =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    null;

  const sessionId = req.headers.get('mcp-session-id') || `trp_${crypto.randomUUID()}`;
  const responseHeaders = connectorCorsHeaders({
    'Mcp-Session-Id': sessionId,
    'Cache-Control': 'no-store',
  });

  if (Array.isArray(body)) {
    const responses = [];
    for (const msg of body as JsonRpcRequest[]) {
      const res = await handleMcpJsonRpc(msg, ctx, ipAddress);
      if (res) responses.push(res);
    }
    if (responses.length === 0) {
      return new NextResponse(null, { status: 202, headers: responseHeaders });
    }
    return NextResponse.json(responses, { status: 200, headers: responseHeaders });
  }

  const rpcResponse = await handleMcpJsonRpc(body as JsonRpcRequest, ctx, ipAddress);
  if (!rpcResponse) {
    return new NextResponse(null, { status: 202, headers: responseHeaders });
  }

  return NextResponse.json(rpcResponse, { status: 200, headers: responseHeaders });
}
