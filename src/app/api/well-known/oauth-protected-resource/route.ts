import { NextRequest, NextResponse } from 'next/server';
import {
  connectorCorsHeaders,
  getOrCreateConnectorPolicy,
  getRequestOrigin,
} from '@/lib/ai-connector/auth';
import { resolveEffectiveScopes } from '@/lib/ai-connector/scopes';

export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: connectorCorsHeaders() });
}

export async function GET(req: NextRequest) {
  const origin = getRequestOrigin(req);
  const policy = await getOrCreateConnectorPolicy();
  const activeScopes = Array.from(
    resolveEffectiveScopes({
      policyEnabled: policy.isEnabled,
      policyScopes: policy.allowedScopes,
      userRole: 'SUPER_ADMIN',
    })
  );

  return NextResponse.json(
    {
      resource: `${origin}/api/mcp`,
      authorization_servers: [origin],
      bearer_methods_supported: ['header'],
      scopes_supported: activeScopes,
      resource_name: 'Tripidio ERP AI Connector',
    },
    {
      status: 200,
      headers: connectorCorsHeaders({
        'Cache-Control': 'no-store',
      }),
    }
  );
}
