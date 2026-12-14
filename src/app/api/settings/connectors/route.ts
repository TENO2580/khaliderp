import { NextRequest } from 'next/server';
import prisma from '@/lib/db';
import { authenticateRequest, errorResponse, jsonResponse } from '@/lib/middleware-server';
import { hasPermission } from '@/lib/constants';
import {
  generateOpaqueToken,
  getOrCreateConnectorPolicy,
  sha256Hex,
} from '@/lib/ai-connector/auth';
import { createPresetOAuthApp } from '@/lib/ai-connector/oauth';
import {
  AI_CONNECTOR_SCOPES,
  VALID_SCOPE_KEYS,
  normalizeScopeList,
} from '@/lib/ai-connector/scopes';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  if (!hasPermission(user.role, 'settings:read')) {
    return errorResponse('Insufficient permissions to view AI Connector settings.', 403);
  }

  const [policy, tokens, logs] = await Promise.all([
    getOrCreateConnectorPolicy(),
    prisma.aiConnectorToken.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        name: true,
        platform: true,
        tokenType: true,
        tokenPrefix: true,
        clientId: true,
        clientOrigin: true,
        allowedScopes: true,
        isActive: true,
        lastUsedAt: true,
        lastToolUsed: true,
        expiresAt: true,
        revokedAt: true,
        createdAt: true,
        user: { select: { id: true, name: true, email: true, role: true } },
      },
    }),
    prisma.aiConnectorLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: {
        id: true,
        platform: true,
        toolName: true,
        scopeRequired: true,
        allowed: true,
        summary: true,
        createdAt: true,
        token: { select: { name: true, tokenPrefix: true } },
      },
    }),
  ]);

  return jsonResponse({
    policy,
    scopesCatalog: AI_CONNECTOR_SCOPES,
    tokens,
    logs,
  });
}

export async function PUT(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  if (!hasPermission(user.role, 'settings:read')) {
    return errorResponse('Insufficient permissions to update AI Connector settings.', 403);
  }

  try {
    const body = await req.json();
    const existing = await getOrCreateConnectorPolicy();

    const isEnabled =
      typeof body.isEnabled === 'boolean' ? body.isEnabled : existing.isEnabled;
    const hideSensitiveFields =
      typeof body.hideSensitiveFields === 'boolean'
        ? body.hideSensitiveFields
        : existing.hideSensitiveFields;
    const allowedScopes =
      body.allowedScopes !== undefined
        ? normalizeScopeList(body.allowedScopes)
        : existing.allowedScopes;

    const updated = await prisma.$transaction(async (tx) => {
      const policy = await tx.aiConnectorPolicy.update({
        where: { id: 'default' },
        data: {
          isEnabled,
          hideSensitiveFields,
          allowedScopes,
          updatedById: user.id,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: 'UPDATE_AI_CONNECTOR_POLICY',
          entity: 'AiConnectorPolicy',
          entityId: 'default',
          oldData: {
            isEnabled: existing.isEnabled,
            hideSensitiveFields: existing.hideSensitiveFields,
            allowedScopes: existing.allowedScopes,
          },
          newData: {
            isEnabled: policy.isEnabled,
            hideSensitiveFields: policy.hideSensitiveFields,
            allowedScopes: policy.allowedScopes,
          },
        },
      });

      return policy;
    });

    return jsonResponse(updated, 200, 'AI Connector permissions saved!');
  } catch (err: any) {
    return errorResponse(err?.message || 'Failed to update AI Connector settings', 400);
  }
}

export async function POST(req: NextRequest) {
  const { user, error } = await authenticateRequest(req);
  if (error) return error;

  if (!hasPermission(user.role, 'settings:read')) {
    return errorResponse('Insufficient permissions to generate AI Connector API keys.', 403);
  }

  try {
    const body = await req.json();

    if (body?.type === 'OAUTH_CLIENT') {
      const appName =
        typeof body.name === 'string' && body.name.trim()
          ? body.name.trim().slice(0, 80)
          : 'ChatGPT & Claude Plugin App';
      const oauthApp = await createPresetOAuthApp(appName);
      await prisma.auditLog.create({
        data: {
          userId: user.id,
          action: 'CREATE_AI_OAUTH_APP',
          entity: 'OAuthClient',
          entityId: oauthApp.client_id,
          newData: {
            clientName: oauthApp.client_name,
            redirectUris: oauthApp.redirect_uris,
          },
        },
      });
      return jsonResponse(
        { oauthApp },
        201,
        'OAuth Plugin App credentials generated!'
      );
    }

    const name = typeof body.name === 'string' && body.name.trim()
      ? body.name.trim().slice(0, 80)
      : 'AI Assistant Key';

    const validPlatforms = new Set(['CHATGPT', 'CLAUDE', 'GEMINI', 'CUSTOM']);
    const platform =
      typeof body.platform === 'string' && validPlatforms.has(body.platform.toUpperCase())
        ? body.platform.toUpperCase()
        : 'CUSTOM';

    let customScopes: string[] | undefined = undefined;
    if (Array.isArray(body.allowedScopes)) {
      customScopes = body.allowedScopes.filter(
        (s: unknown): s is string => typeof s === 'string' && VALID_SCOPE_KEYS.has(s)
      );
    }

    const rawKey = generateOpaqueToken('trp_key', 28);
    const tokenHash = sha256Hex(rawKey);
    const tokenPrefix = rawKey.slice(0, 14);

    const created = await prisma.$transaction(async (tx) => {
      const record = await tx.aiConnectorToken.create({
        data: {
          name,
          platform,
          tokenType: 'API_KEY',
          tokenHash,
          tokenPrefix,
          userId: user.id,
          clientOrigin:
            platform === 'CHATGPT'
              ? 'chatgpt.com'
              : platform === 'CLAUDE'
                ? 'claude.ai'
                : platform === 'GEMINI'
                  ? 'gemini.google.com'
                  : 'Custom Integration',
          ...(customScopes ? { allowedScopes: customScopes } : {}),
        },
        select: {
          id: true,
          name: true,
          platform: true,
          tokenType: true,
          tokenPrefix: true,
          clientOrigin: true,
          allowedScopes: true,
          isActive: true,
          createdAt: true,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: 'CREATE_AI_CONNECTOR_KEY',
          entity: 'AiConnectorToken',
          entityId: record.id,
          newData: {
            name: record.name,
            platform: record.platform,
            tokenPrefix: record.tokenPrefix,
            customScopes: customScopes ?? 'FOLLOW_SETTINGS',
          },
        },
      });

      return record;
    });

    return jsonResponse(
      {
        token: created,
        plainTextKey: rawKey,
      },
      201,
      'Connector API key generated!'
    );
  } catch (err: any) {
    return errorResponse(err?.message || 'Failed to create API key', 400);
  }
}
