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
  const scopesSupported = Array.from(
    resolveEffectiveScopes({
      policyEnabled: policy.isEnabled,
      policyScopes: policy.allowedScopes,
      userRole: 'SUPER_ADMIN',
    })
  );

  return NextResponse.json(
    {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/api/oauth/token`,
      registration_endpoint: `${origin}/api/oauth/register`,
      scopes_supported: scopesSupported,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      client_id_metadata_document_supported: true,
    },
    {
      status: 200,
      headers: connectorCorsHeaders({
        'Cache-Control': 'no-store',
      }),
    }
  );
}
