import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/db';
import {
  connectorCorsHeaders,
  generateOpaqueToken,
  getOrCreateConnectorPolicy,
  sha256Base64Url,
  sha256Hex,
  timingSafeEqualStr,
} from '@/lib/ai-connector/auth';
import { resolveOAuthClient } from '@/lib/ai-connector/oauth';
import { detectConnectorClientInfo, resolveEffectiveScopes } from '@/lib/ai-connector/scopes';

export const dynamic = 'force-dynamic';

function oauthError(error: string, description: string, status = 400) {
  return NextResponse.json(
    { error, error_description: description },
    { status, headers: connectorCorsHeaders({ 'Cache-Control': 'no-store' }) }
  );
}

async function parseTokenBody(req: NextRequest): Promise<Record<string, string>> {
  const contentType = req.headers.get('content-type') || '';
  if (contentType.includes('application/x-www-form-urlencoded')) {
    const text = await req.text();
    const params = new URLSearchParams(text);
    const out: Record<string, string> = {};
    params.forEach((v, k) => {
      out[k] = v;
    });
    return out;
  }
  const json = await req.json().catch(() => ({}));
  return json && typeof json === 'object' ? json : {};
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: connectorCorsHeaders() });
}

export async function POST(req: NextRequest) {
  const body = await parseTokenBody(req);

  // Support Basic client auth if present
  let clientId = String(body.client_id || '');
  let clientSecret = body.client_secret ? String(body.client_secret) : undefined;
  const authHeader = req.headers.get('authorization');
  if (authHeader && authHeader.startsWith('Basic ')) {
    const decoded = Buffer.from(authHeader.slice(6), 'base64').toString('utf8');
    const idx = decoded.indexOf(':');
    if (idx !== -1) {
      if (!clientId) clientId = decoded.slice(0, idx);
      if (!clientSecret) clientSecret = decoded.slice(idx + 1);
    }
  }

  const grantType = String(body.grant_type || '');
  const ACCESS_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

  if (grantType === 'authorization_code') {
    const rawCode = String(body.code || '');
    const codeVerifier = String(body.code_verifier || '');
    const redirectUri = String(body.redirect_uri || '');

    if (!rawCode || !codeVerifier || !redirectUri || !clientId) {
      return oauthError('invalid_request', 'Missing code, code_verifier, redirect_uri, or client_id.');
    }

    const client = await resolveOAuthClient(clientId, redirectUri);
    if (!client) {
      return oauthError('invalid_client', 'Unknown OAuth client.', 401);
    }

    if (client.clientSecretHash) {
      if (!clientSecret || !timingSafeEqualStr(sha256Hex(clientSecret), client.clientSecretHash)) {
        return oauthError('invalid_client', 'Invalid client_secret.', 401);
      }
    }

    const codeHash = sha256Hex(rawCode);
    const claimed = await prisma.$transaction(async (tx) => {
      const existing = await tx.oAuthAuthorizationCode.findUnique({ where: { codeHash } });
      if (!existing || existing.usedAt || existing.expiresAt.getTime() <= Date.now()) {
        return null;
      }
      if (existing.clientId !== clientId || existing.redirectUri !== redirectUri) {
        return null;
      }
      const updated = await tx.oAuthAuthorizationCode.updateMany({
        where: { id: existing.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (updated.count === 0) return null;
      return existing;
    });

    if (!claimed) {
      return oauthError('invalid_grant', 'Authorization code is invalid, expired, or already used.');
    }

    if (claimed.codeChallengeMethod !== 'S256') {
      return oauthError('invalid_grant', 'Unsupported code_challenge_method.');
    }
    const computedChallenge = sha256Base64Url(codeVerifier);
    if (!timingSafeEqualStr(computedChallenge, claimed.codeChallenge)) {
      return oauthError('invalid_grant', 'PKCE code_verifier mismatch.');
    }

    const user = await prisma.user.findUnique({
      where: { id: claimed.userId },
      select: { id: true, role: true, isActive: true },
    });
    if (!user || !user.isActive) {
      return oauthError('access_denied', 'User account is inactive.', 403);
    }

    const policy = await getOrCreateConnectorPolicy();
    if (!policy.isEnabled) {
      return oauthError('access_denied', 'External AI Connectors are disabled in Tripidio Settings.', 403);
    }

    const { platform, clientOrigin } = detectConnectorClientInfo(client.clientName, redirectUri);
    const rawAccessToken = generateOpaqueToken('trp_oa', 32);
    const rawRefreshToken = generateOpaqueToken('trp_rf', 32);

    await prisma.aiConnectorToken.create({
      data: {
        name: `${clientOrigin} (${client.clientName})`,
        platform,
        tokenType: 'OAUTH',
        tokenHash: sha256Hex(rawAccessToken),
        refreshTokenHash: sha256Hex(rawRefreshToken),
        tokenPrefix: rawAccessToken.slice(0, 14),
        userId: user.id,
        clientId: client.clientId,
        clientOrigin,
        expiresAt: new Date(Date.now() + ACCESS_TTL_SECONDS * 1000),
      },
    });

    const activeScopes = Array.from(
      resolveEffectiveScopes({
        policyEnabled: policy.isEnabled,
        policyScopes: policy.allowedScopes,
        userRole: user.role,
      })
    );

    return NextResponse.json(
      {
        access_token: rawAccessToken,
        token_type: 'Bearer',
        expires_in: ACCESS_TTL_SECONDS,
        refresh_token: rawRefreshToken,
        scope: activeScopes.join(' '),
      },
      {
        status: 200,
        headers: connectorCorsHeaders({ 'Cache-Control': 'no-store' }),
      }
    );
  }

  if (grantType === 'refresh_token') {
    const rawRefresh = String(body.refresh_token || '');
    if (!rawRefresh) {
      return oauthError('invalid_request', 'Missing refresh_token.');
    }

    const existingToken = await prisma.aiConnectorToken.findUnique({
      where: { refreshTokenHash: sha256Hex(rawRefresh) },
      include: { user: { select: { id: true, role: true, isActive: true } } },
    });

    if (
      !existingToken ||
      !existingToken.isActive ||
      existingToken.revokedAt ||
      !existingToken.user.isActive
    ) {
      return oauthError('invalid_grant', 'Refresh token is invalid or revoked.', 401);
    }

    if (existingToken.clientId && clientId && existingToken.clientId !== clientId) {
      return oauthError('invalid_grant', 'client_id mismatch for refresh token.', 401);
    }

    const policy = await getOrCreateConnectorPolicy();
    if (!policy.isEnabled) {
      return oauthError('access_denied', 'External AI Connectors are disabled in Tripidio Settings.', 403);
    }

    const newAccess = generateOpaqueToken('trp_oa', 32);
    const newRefresh = generateOpaqueToken('trp_rf', 32);

    await prisma.aiConnectorToken.update({
      where: { id: existingToken.id },
      data: {
        tokenHash: sha256Hex(newAccess),
        refreshTokenHash: sha256Hex(newRefresh),
        tokenPrefix: newAccess.slice(0, 14),
        expiresAt: new Date(Date.now() + ACCESS_TTL_SECONDS * 1000),
        lastUsedAt: new Date(),
      },
    });

    const activeScopes = Array.from(
      resolveEffectiveScopes({
        policyEnabled: policy.isEnabled,
        policyScopes: policy.allowedScopes,
        tokenScopes: existingToken.allowedScopes,
        userRole: existingToken.user.role,
      })
    );

    return NextResponse.json(
      {
        access_token: newAccess,
        token_type: 'Bearer',
        expires_in: ACCESS_TTL_SECONDS,
        refresh_token: newRefresh,
        scope: activeScopes.join(' '),
      },
      {
        status: 200,
        headers: connectorCorsHeaders({ 'Cache-Control': 'no-store' }),
      }
    );
  }

  return oauthError('unsupported_grant_type', `Unsupported grant_type: ${grantType}`);
}
