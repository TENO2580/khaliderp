import crypto from 'node:crypto';
import prisma from '@/lib/db';
import {
  DEFAULT_ALLOWED_SCOPES,
  resolveEffectiveScopes,
  type AiScopeKey,
} from './scopes';

export interface VerifiedConnectorContext {
  tokenId: string;
  tokenName: string;
  platform: string;
  tokenType: string;
  clientOrigin: string | null;
  user: {
    id: string;
    name: string;
    email: string;
    role: string;
    isActive: boolean;
  };
  policy: {
    id: string;
    isEnabled: boolean;
    allowedScopes: string[];
    hideSensitiveFields: boolean;
  };
  effectiveScopes: Set<AiScopeKey>;
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function sha256Base64Url(value: string): string {
  return crypto.createHash('sha256').update(value).digest('base64url');
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function generateOpaqueToken(prefix: string, byteLength = 32): string {
  return `${prefix}_${crypto.randomBytes(byteLength).toString('base64url')}`;
}

export async function getOrCreateConnectorPolicy() {
  return prisma.aiConnectorPolicy.upsert({
    where: { id: 'default' },
    update: {},
    create: {
      id: 'default',
      isEnabled: true,
      allowedScopes: [...DEFAULT_ALLOWED_SCOPES],
      hideSensitiveFields: true,
    },
  });
}

export function getRequestOrigin(req: Request): string {
  const forwardedHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const host = forwardedHost || req.headers.get('host')?.split(',')[0]?.trim();
  if (host) {
    const forwardedProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
    const isLocal = host.startsWith('localhost') || host.startsWith('127.0.0.1');
    const proto = forwardedProto || (isLocal ? 'http' : 'https');
    return `${proto}://${host}`;
  }
  return new URL(req.url).origin;
}

export function connectorCorsHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id, WWW-Authenticate',
    ...extra,
  };
}

export function buildWwwAuthenticateHeader(origin: string, scopeError?: string): string {
  const metadataUrl = `${origin}/.well-known/oauth-protected-resource`;
  if (scopeError) {
    return `Bearer resource_metadata="${metadataUrl}", error="insufficient_scope", error_description="${scopeError}"`;
  }
  return `Bearer resource_metadata="${metadataUrl}"`;
}

export async function verifyConnectorAuth(authHeader: string | null): Promise<VerifiedConnectorContext | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }

  const rawToken = authHeader.slice('Bearer '.length).trim();
  if (!rawToken) return null;

  const tokenHash = sha256Hex(rawToken);
  const tokenRecord = await prisma.aiConnectorToken.findUnique({
    where: { tokenHash },
    include: {
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          isActive: true,
        },
      },
    },
  });

  if (!tokenRecord || !tokenRecord.isActive || tokenRecord.revokedAt) {
    return null;
  }
  if (tokenRecord.expiresAt && tokenRecord.expiresAt.getTime() <= Date.now()) {
    return null;
  }
  if (!tokenRecord.user || !tokenRecord.user.isActive) {
    return null;
  }

  const policy = await getOrCreateConnectorPolicy();
  const effectiveScopes = resolveEffectiveScopes({
    policyEnabled: policy.isEnabled,
    policyScopes: policy.allowedScopes,
    tokenScopes: tokenRecord.allowedScopes,
    userRole: tokenRecord.user.role,
  });

  return {
    tokenId: tokenRecord.id,
    tokenName: tokenRecord.name,
    platform: tokenRecord.platform,
    tokenType: tokenRecord.tokenType,
    clientOrigin: tokenRecord.clientOrigin,
    user: tokenRecord.user,
    policy,
    effectiveScopes,
  };
}

export async function recordConnectorAuditLog(params: {
  ctx: VerifiedConnectorContext | null;
  toolName: string;
  scopeRequired: string;
  allowed: boolean;
  summary?: string;
  ipAddress?: string | null;
}) {
  try {
    await prisma.aiConnectorLog.create({
      data: {
        tokenId: params.ctx?.tokenId || null,
        userId: params.ctx?.user.id || null,
        platform: params.ctx?.platform || null,
        toolName: params.toolName,
        scopeRequired: params.scopeRequired,
        allowed: params.allowed,
        summary: params.summary ? params.summary.slice(0, 240) : null,
        ipAddress: params.ipAddress || null,
      },
    });

    if (params.ctx?.tokenId && params.allowed) {
      await prisma.aiConnectorToken.update({
        where: { id: params.ctx.tokenId },
        data: {
          lastUsedAt: new Date(),
          lastToolUsed: params.toolName,
        },
      });
    }
  } catch (err) {
    console.error('[AiConnectorLog] Failed to record access log:', err);
  }
}
