import { NextRequest, NextResponse } from 'next/server';
import {
  connectorCorsHeaders,
  getOrCreateConnectorPolicy,
  getRequestOrigin,
} from '@/lib/ai-connector/auth';
import { getPermittedTools } from '@/lib/ai-connector/data-service';
import { resolveEffectiveScopes } from '@/lib/ai-connector/scopes';

export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: connectorCorsHeaders() });
}

export async function GET(req: NextRequest) {
  const origin = getRequestOrigin(req);
  const policy = await getOrCreateConnectorPolicy();
  const effectiveScopes = resolveEffectiveScopes({
    policyEnabled: policy.isEnabled,
    policyScopes: policy.allowedScopes,
    userRole: 'SUPER_ADMIN',
  });

  const tools = getPermittedTools(effectiveScopes);
  const paths: Record<string, any> = {};

  for (const tool of tools) {
    const parameters: any[] = [];
    if (tool.openapiMethod === 'get') {
      for (const [propName, propSchema] of Object.entries(tool.inputSchema.properties || {})) {
        parameters.push({
          name: propName,
          in: 'query',
          required: Boolean(tool.inputSchema.required?.includes(propName)),
          description: propSchema.description || propName,
          schema: propSchema,
        });
      }
    }

    paths[`/api/connector${tool.openapiPath}`] = {
      [tool.openapiMethod]: {
        operationId: tool.name,
        summary: tool.description,
        ...(parameters.length > 0 ? { parameters } : {}),
        ...(tool.openapiMethod === 'post'
          ? {
              requestBody: {
                required: true,
                content: {
                  'application/json': {
                    schema: tool.inputSchema,
                  },
                },
              },
            }
          : {}),
        responses: {
          '200': {
            description: 'Successful Tripidio ERP connector response',
            content: {
              'application/json': {
                schema: { type: 'object' },
              },
            },
          },
          '401': { description: 'Unauthorized: invalid or missing Bearer token' },
          '403': { description: 'Forbidden: permission disabled in Tripidio Settings' },
        },
        security: [{ BearerAuth: [] }],
      },
    };
  }

  return NextResponse.json(
    {
      openapi: '3.1.0',
      info: {
        title: 'Tripidio ERP AI Connector API',
        version: '1.0.0',
        description:
          'Connect ChatGPT Custom GPTs, Gemini Gems/Extensions, or external AI workflows to Tripidio ERP. Available operations dynamically reflect Tripidio Settings.',
      },
      servers: [{ url: origin }],
      components: {
        securitySchemes: {
          BearerAuth: {
            type: 'http',
            scheme: 'bearer',
            description: 'Paste your Tripidio AI Connector API Key (trp_key_...)',
          },
        },
      },
      paths,
    },
    {
      status: 200,
      headers: connectorCorsHeaders({ 'Cache-Control': 'no-store' }),
    }
  );
}
