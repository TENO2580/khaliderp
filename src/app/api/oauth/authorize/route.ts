import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import prisma from '@/lib/db';
import {
  connectorCorsHeaders,
  generateOpaqueToken,
  getOrCreateConnectorPolicy,
  sha256Hex,
} from '@/lib/ai-connector/auth';
import { isAllowedRedirectForClient, resolveOAuthClient } from '@/lib/ai-connector/oauth';
import {
  AI_CONNECTOR_SCOPES,
  detectConnectorClientInfo,
  resolveEffectiveScopes,
} from '@/lib/ai-connector/scopes';

export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: connectorCorsHeaders() });
}

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const clientId = url.searchParams.get('client_id') || '';
  const redirectUri = url.searchParams.get('redirect_uri') || '';

  const client = await resolveOAuthClient(clientId, redirectUri);
  if (!client || !isAllowedRedirectForClient(client, redirectUri)) {
    return NextResponse.json(
      {
        valid: false,
        error: 'Unknown OAuth client or redirect_uri mismatch. Please reconnect from your AI app.',
      },
      { status: 400 }
    );
  }

  const policy = await getOrCreateConnectorPolicy();
  const { platform, clientOrigin } = detectConnectorClientInfo(client.clientName, redirectUri);
  const effectiveDefault = resolveEffectiveScopes({
    policyEnabled: policy.isEnabled,
    policyScopes: policy.allowedScopes,
    userRole: 'SUPER_ADMIN',
  });

  const permittedItems = AI_CONNECTOR_SCOPES.filter((s) => effectiveDefault.has(s.key)).map((s) => ({
    key: s.key,
    label: s.label,
    description: s.description,
    category: s.category,
  }));

  return NextResponse.json({
    valid: true,
    clientName: client.clientName,
    clientOrigin,
    platform,
    policyEnabled: policy.isEnabled,
    hideSensitiveFields: policy.hideSensitiveFields,
    permittedItems,
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const {
      clientId,
      redirectUri,
      state,
      codeChallenge,
      codeChallengeMethod = 'S256',
      scope,
      email,
      password,
      decision = 'approve',
    } = body;

    const client = await resolveOAuthClient(String(clientId || ''), String(redirectUri || ''));
    if (!client || !isAllowedRedirectForClient(client, String(redirectUri || ''))) {
      return NextResponse.json(
        { message: 'Invalid client_id or redirect_uri.' },
        { status: 400 }
      );
    }

    const redirectTarget = new URL(String(redirectUri));

    if (decision === 'deny') {
      redirectTarget.searchParams.set('error', 'access_denied');
      redirectTarget.searchParams.set('error_description', 'User denied AI connector authorization');
      if (state) redirectTarget.searchParams.set('state', String(state));
      return NextResponse.json({ redirectTo: redirectTarget.toString() });
    }

    if (!codeChallenge || codeChallengeMethod !== 'S256') {
      return NextResponse.json(
        { message: 'PKCE S256 code_challenge is required.' },
        { status: 400 }
      );
    }

    const policy = await getOrCreateConnectorPolicy();
    if (!policy.isEnabled) {
      return NextResponse.json(
        { message: 'External AI Connectors are currently disabled in Tripidio Settings.' },
        { status: 403 }
      );
    }

    if (!email || !password) {
      return NextResponse.json(
        { message: 'Tripidio Email and Password are required.' },
        { status: 400 }
      );
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const user = await prisma.user.findFirst({
      where: { email: { equals: normalizedEmail, mode: 'insensitive' } },
      select: { id: true, name: true, email: true, role: true, password: true, isActive: true },
    });

    if (!user || !user.password) {
      return NextResponse.json({ message: 'Invalid Tripidio email or password.' }, { status: 401 });
    }
    if (!user.isActive) {
      return NextResponse.json({ message: 'Your Tripidio account is deactivated.' }, { status: 403 });
    }

    const passwordMatch = await bcrypt.compare(String(password), user.password);
    if (!passwordMatch) {
      return NextResponse.json({ message: 'Invalid Tripidio email or password.' }, { status: 401 });
    }

    const effectiveScopes = resolveEffectiveScopes({
      policyEnabled: policy.isEnabled,
      policyScopes: policy.allowedScopes,
      userRole: user.role,
    });

    if (effectiveScopes.size === 0) {
      return NextResponse.json(
        { message: 'No permitted data scopes are enabled for your account in Tripidio Settings.' },
        { status: 403 }
      );
    }

    const { clientOrigin } = detectConnectorClientInfo(client.clientName, String(redirectUri));
    const grantedScopeStr =
      typeof scope === 'string' && scope.trim()
        ? scope.trim()
        : Array.from(effectiveScopes).join(' ');

    const rawCode = generateOpaqueToken('trp_code', 24);
    await prisma.oAuthAuthorizationCode.create({
      data: {
        codeHash: sha256Hex(rawCode),
        clientId: client.clientId,
        userId: user.id,
        redirectUri: String(redirectUri),
        scope: grantedScopeStr,
        codeChallenge: String(codeChallenge),
        codeChallengeMethod: 'S256',
        clientOrigin,
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      },
    });

    redirectTarget.searchParams.set('code', rawCode);
    if (state) redirectTarget.searchParams.set('state', String(state));

    return NextResponse.json({ redirectTo: redirectTarget.toString() });
  } catch (err: any) {
    return NextResponse.json(
      { message: err?.message || 'Failed to authorize AI connector.' },
      { status: 500 }
    );
  }
}
