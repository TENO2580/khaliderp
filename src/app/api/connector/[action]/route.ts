import { NextRequest, NextResponse } from 'next/server';
import {
  buildWwwAuthenticateHeader,
  connectorCorsHeaders,
  getRequestOrigin,
  verifyConnectorAuth,
} from '@/lib/ai-connector/auth';
import {
  CONNECTOR_TOOL_DEFS,
  ConnectorPermissionError,
  executeConnectorTool,
} from '@/lib/ai-connector/data-service';

export const dynamic = 'force-dynamic';

function parseQueryArgs(url: URL, properties: Record<string, any>): Record<string, any> {
  const args: Record<string, any> = {};
  for (const [key, schema] of Object.entries(properties || {})) {
    const raw = url.searchParams.get(key);
    if (raw === null) continue;
    if (schema?.type === 'boolean') {
      args[key] = raw === 'true' || raw === '1';
    } else if (schema?.type === 'number') {
      const n = Number(raw);
      if (Number.isFinite(n)) args[key] = n;
    } else {
      args[key] = raw;
    }
  }
  return args;
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: connectorCorsHeaders() });
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ action: string }> }
) {
  const { action } = await context.params;
  const origin = getRequestOrigin(req);
  const ctx = await verifyConnectorAuth(req.headers.get('authorization'));
  if (!ctx) {
    return NextResponse.json(
      { success: false, message: 'Unauthorized. Provide Bearer Connector API Key or OAuth token.' },
      {
        status: 401,
        headers: connectorCorsHeaders({
          'WWW-Authenticate': buildWwwAuthenticateHeader(origin),
          'Cache-Control': 'no-store',
        }),
      }
    );
  }

  const toolDef = CONNECTOR_TOOL_DEFS.find(
    (t) => t.openapiPath === `/${action}` && t.openapiMethod === 'get'
  );
  if (!toolDef) {
    return NextResponse.json(
      { success: false, message: `Unknown GET connector endpoint: /api/connector/${action}` },
      { status: 404, headers: connectorCorsHeaders() }
    );
  }

  const ipAddress =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    null;

  try {
    const args = parseQueryArgs(new URL(req.url), toolDef.inputSchema.properties);
    const data = await executeConnectorTool(toolDef.name, args, ctx, ipAddress);
    return NextResponse.json(
      { success: true, data },
      { status: 200, headers: connectorCorsHeaders({ 'Cache-Control': 'no-store' }) }
    );
  } catch (err: any) {
    if (err instanceof ConnectorPermissionError) {
      return NextResponse.json(
        { success: false, message: err.message, requiredScope: err.requiredScope },
        { status: err.statusCode, headers: connectorCorsHeaders() }
      );
    }
    return NextResponse.json(
      { success: false, message: err?.message || 'Connector request failed' },
      { status: 400, headers: connectorCorsHeaders() }
    );
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ action: string }> }
) {
  const { action } = await context.params;
  const origin = getRequestOrigin(req);
  const ctx = await verifyConnectorAuth(req.headers.get('authorization'));
  if (!ctx) {
    return NextResponse.json(
      { success: false, message: 'Unauthorized. Provide Bearer Connector API Key or OAuth token.' },
      {
        status: 401,
        headers: connectorCorsHeaders({
          'WWW-Authenticate': buildWwwAuthenticateHeader(origin),
          'Cache-Control': 'no-store',
        }),
      }
    );
  }

  const toolDef = CONNECTOR_TOOL_DEFS.find(
    (t) => t.openapiPath === `/${action}` && t.openapiMethod === 'post'
  );
  if (!toolDef) {
    return NextResponse.json(
      { success: false, message: `Unknown POST connector endpoint: /api/connector/${action}` },
      { status: 404, headers: connectorCorsHeaders() }
    );
  }

  const ipAddress =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    null;

  try {
    const body = await req.json();
    const data = await executeConnectorTool(toolDef.name, body, ctx, ipAddress);
    return NextResponse.json(
      { success: true, data },
      { status: 201, headers: connectorCorsHeaders({ 'Cache-Control': 'no-store' }) }
    );
  } catch (err: any) {
    if (err instanceof ConnectorPermissionError) {
      return NextResponse.json(
        { success: false, message: err.message, requiredScope: err.requiredScope },
        { status: err.statusCode, headers: connectorCorsHeaders() }
      );
    }
    return NextResponse.json(
      { success: false, message: err?.message || 'Connector request failed' },
      { status: 400, headers: connectorCorsHeaders() }
    );
  }
}
