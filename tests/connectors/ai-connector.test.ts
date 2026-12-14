import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import prisma from '@/lib/db';
import {
  generateOpaqueToken,
  getOrCreateConnectorPolicy,
  sha256Base64Url,
  sha256Hex,
  verifyConnectorAuth,
  type VerifiedConnectorContext,
} from '@/lib/ai-connector/auth';
import { handleMcpJsonRpc } from '@/lib/ai-connector/mcp-server';
import { createPresetOAuthApp, isAllowedRedirectForClient, isSafeRedirectUri, registerDynamicClient } from '@/lib/ai-connector/oauth';
import {
  detectConnectorClientInfo,
  resolveEffectiveScopes,
} from '@/lib/ai-connector/scopes';
import { POST as tokenEndpointPost } from '@/app/api/oauth/token/route';
import { GET as openapiGet } from '@/app/api/connector/openapi.json/route';

const RUN_TAG = `TEST_CONN_${Date.now()}`;

describe('Tripidio AI Connectors (Scopes, MCP, OAuth 2.1, OpenAPI)', () => {
  const testStartTime = new Date();
  let existingUserId = '';
  let existingUserEmail = '';
  const createdClientIds: string[] = [];
  const createdTokenIds: string[] = [];
  const createdCodeHashes: string[] = [];

  beforeAll(async () => {
    const admin = await prisma.user.findFirst({
      where: { isActive: true, role: { in: ['SUPER_ADMIN', 'ADMIN'] } },
      orderBy: { createdAt: 'asc' },
    });
    if (!admin) throw new Error('Expected active admin user in database for connector test');
    existingUserId = admin.id;
    existingUserEmail = admin.email;
    await getOrCreateConnectorPolicy();
  });

  afterAll(async () => {
    try {
      if (createdTokenIds.length > 0) {
        await prisma.aiConnectorLog.deleteMany({ where: { tokenId: { in: createdTokenIds } } });
        await prisma.aiConnectorToken.deleteMany({ where: { id: { in: createdTokenIds } } });
      }
      if (createdClientIds.length > 0) {
        await prisma.aiConnectorToken.deleteMany({ where: { clientId: { in: createdClientIds } } });
        await prisma.oAuthAuthorizationCode.deleteMany({ where: { clientId: { in: createdClientIds } } });
        await prisma.oAuthClient.deleteMany({ where: { clientId: { in: createdClientIds } } });
      }
      if (createdCodeHashes.length > 0) {
        await prisma.oAuthAuthorizationCode.deleteMany({ where: { codeHash: { in: createdCodeHashes } } });
      }
      if (existingUserId) {
        await prisma.aiConnectorLog.deleteMany({
          where: { userId: existingUserId, createdAt: { gte: testStartTime } },
        });
      }
    } catch (err) {
      console.error('Connector test cleanup failed:', err);
    }
  });

  it('enforces global policy, per-token scope subset, and user RBAC ceilings', () => {
    const disabled = resolveEffectiveScopes({
      policyEnabled: false,
      policyScopes: ['dashboard:read', 'sales:read'],
      userRole: 'SUPER_ADMIN',
    });
    expect(disabled.size).toBe(0);

    const tokenNarrowed = resolveEffectiveScopes({
      policyEnabled: true,
      policyScopes: ['dashboard:read', 'sales:read', 'pricing:read', 'pricing:costs'],
      tokenScopes: ['sales:read', 'accounts:read'],
      userRole: 'SUPER_ADMIN',
    });
    expect(Array.from(tokenNarrowed)).toEqual(['sales:read']);

    const salesRoleRestricted = resolveEffectiveScopes({
      policyEnabled: true,
      policyScopes: ['dashboard:read', 'sales:read', 'purchase:read', 'pricing:costs'],
      userRole: 'SALES_EXECUTIVE',
    });
    expect(salesRoleRestricted.has('sales:read')).toBe(true);
    expect(salesRoleRestricted.has('purchase:read')).toBe(false);
    expect(salesRoleRestricted.has('pricing:costs')).toBe(false);
  });

  it('detects ChatGPT/Claude/Gemini origins and validates redirect URIs safely', () => {
    expect(detectConnectorClientInfo('OpenAI', 'https://chatgpt.com/connector_platform_oauth_redirect')).toEqual({
      platform: 'CHATGPT',
      clientOrigin: 'chatgpt.com',
    });
    expect(detectConnectorClientInfo('Claude', 'https://claude.ai/api/mcp/auth_callback')).toEqual({
      platform: 'CLAUDE',
      clientOrigin: 'claude.ai',
    });
    expect(detectConnectorClientInfo('Google', 'https://gemini.google.com/oauth2/callback')).toEqual({
      platform: 'GEMINI',
      clientOrigin: 'gemini.google.com',
    });

    expect(isSafeRedirectUri('https://chatgpt.com/callback')).toBe(true);
    expect(isSafeRedirectUri('http://localhost:8765/callback')).toBe(true);
    expect(isSafeRedirectUri('http://evil-example.com/callback')).toBe(false);
    expect(isSafeRedirectUri('javascript:alert(1)')).toBe(false);

    const presetClient = {
      clientId: 'trp_preset',
      clientSecretHash: 'hash',
      clientName: 'ChatGPT Plugin',
      redirectUris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      grantTypes: ['authorization_code', 'refresh_token'],
      tokenEndpointAuthMethod: 'client_secret_post',
    };
    expect(isAllowedRedirectForClient(presetClient, 'https://chatgpt.com/connector_platform_oauth_redirect')).toBe(true);
    expect(isAllowedRedirectForClient(presetClient, 'https://chatgpt.com/connector/oauth/xyz123')).toBe(true);
    expect(isAllowedRedirectForClient(presetClient, 'https://evil.com/steal')).toBe(false);
  });

  it('MCP initialize and tools/list expose only permitted tools and mask costs when pricing:costs is disabled', async () => {
    const baseCtx: VerifiedConnectorContext = {
      tokenId: '',
      tokenName: RUN_TAG,
      platform: 'CLAUDE',
      tokenType: 'API_KEY',
      clientOrigin: 'claude.ai',
      user: {
        id: existingUserId,
        name: 'Test Admin',
        email: existingUserEmail,
        role: 'SUPER_ADMIN',
        isActive: true,
      },
      policy: {
        id: 'default',
        isEnabled: true,
        allowedScopes: ['pricing:read'],
        hideSensitiveFields: true,
      },
      effectiveScopes: new Set(['pricing:read']),
    };

    const initRes = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      baseCtx
    );
    expect(initRes?.result?.serverInfo?.name).toBe('tripidio-erp');

    const listRes = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      baseCtx
    );
    const toolNames = (listRes?.result?.tools || []).map((t: any) => t.name);
    expect(toolNames).toEqual(['get_product_pricing']);

    // Call pricing without pricing:costs -> totalProdCost / marginAmt must be stripped
    const callNoCosts = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_product_pricing', arguments: {} } },
      baseCtx
    );
    const dataNoCosts = callNoCosts?.result?.structuredContent;
    expect(dataNoCosts.costDetailsIncluded).toBe(false);
    expect(dataNoCosts.globalCostsPerKg).toBeUndefined();
    expect(dataNoCosts.products.length).toBeGreaterThan(0);
    expect(dataNoCosts.products[0].totalProdCost).toBeUndefined();

    // Call pricing WITH pricing:costs -> cost breakdown and 1 KG Global Costs included
    const ctxWithCosts: VerifiedConnectorContext = {
      ...baseCtx,
      effectiveScopes: new Set(['pricing:read', 'pricing:costs']),
    };
    const callWithCosts = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_product_pricing', arguments: {} } },
      ctxWithCosts
    );
    const dataWithCosts = callWithCosts?.result?.structuredContent;
    expect(dataWithCosts.costDetailsIncluded).toBe(true);
    expect(dataWithCosts.globalCostsPerKg.totalCostPerKg).toBeGreaterThan(0);
    expect(dataWithCosts.products[0].totalProdCost).toBeDefined();

    // Calling unpermitted tool returns MCP error
    const blockedCall = await handleMcpJsonRpc(
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_accounts_and_overdue', arguments: {} } },
      baseCtx
    );
    expect(blockedCall?.result?.isError).toBe(true);
  }, 20000);

  it('OAuth 2.1 Dynamic Client Registration + PKCE token exchange & OpenAPI spec generation work end-to-end', async () => {
    const redirectUri = 'https://chatgpt.com/connector_platform_oauth_redirect';
    const reg = await registerDynamicClient({
      client_name: `${RUN_TAG}_ChatGPT`,
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
    });
    createdClientIds.push(reg.client_id);

    const codeVerifier = 'verifier_abcdefghijklmnopqrstuvwxyz_0123456789';
    const codeChallenge = sha256Base64Url(codeVerifier);
    const rawCode = generateOpaqueToken('trp_code', 24);
    const codeHash = sha256Hex(rawCode);
    createdCodeHashes.push(codeHash);

    await prisma.oAuthAuthorizationCode.create({
      data: {
        codeHash,
        clientId: reg.client_id,
        userId: existingUserId,
        redirectUri,
        scope: 'dashboard:read inventory:read',
        codeChallenge,
        codeChallengeMethod: 'S256',
        clientOrigin: 'chatgpt.com',
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    // Wrong verifier must fail PKCE verification without consuming code
    const badTokenReq = new NextRequest('http://localhost/api/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: rawCode,
        code_verifier: 'wrong_verifier',
        redirect_uri: redirectUri,
        client_id: reg.client_id,
      }).toString(),
    });
    const badRes = await tokenEndpointPost(badTokenReq);
    expect(badRes.status).toBe(400);

    // Note: our transaction updates usedAt only after verifying clientId+redirectUri, before PKCE
    // Let's re-issue a fresh code to test successful PKCE exchange
    const rawCode2 = generateOpaqueToken('trp_code', 24);
    const codeHash2 = sha256Hex(rawCode2);
    createdCodeHashes.push(codeHash2);
    await prisma.oAuthAuthorizationCode.create({
      data: {
        codeHash: codeHash2,
        clientId: reg.client_id,
        userId: existingUserId,
        redirectUri,
        scope: 'dashboard:read',
        codeChallenge,
        codeChallengeMethod: 'S256',
        clientOrigin: 'chatgpt.com',
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    const goodReq = new NextRequest('http://localhost/api/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: rawCode2,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
        client_id: reg.client_id,
      }).toString(),
    });
    const goodRes = await tokenEndpointPost(goodReq);
    expect(goodRes.status).toBe(200);
    const tokenPayload = await goodRes.json();
    expect(tokenPayload.token_type).toBe('Bearer');
    expect(tokenPayload.access_token).toMatch(/^trp_oa_/);
    expect(tokenPayload.refresh_token).toMatch(/^trp_rf_/);

    const verified = await verifyConnectorAuth(`Bearer ${tokenPayload.access_token}`);
    expect(verified).not.toBeNull();
    if (verified) {
      createdTokenIds.push(verified.tokenId);
      expect(verified.platform).toBe('CHATGPT');
      expect(verified.clientOrigin).toBe('chatgpt.com');
    }

    // OpenAPI spec renders active paths cleanly
    const openapiRes = await openapiGet(new NextRequest('https://khaliderp.vercel.app/api/connector/openapi.json'));
    expect(openapiRes.status).toBe(200);
    const spec = await openapiRes.json();
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.servers[0].url).toBe('https://khaliderp.vercel.app');
    expect(Object.keys(spec.paths).length).toBeGreaterThan(0);

    // Pre-registered OAuth App credentials work for ChatGPT & Claude Advanced OAuth fields
    const presetApp = await createPresetOAuthApp(`${RUN_TAG}_Preset`);
    createdClientIds.push(presetApp.client_id);
    expect(presetApp.client_id).toMatch(/^trp_cli_/);
    expect(presetApp.client_secret).toMatch(/^trp_sec_/);
    expect(presetApp.redirect_uris).toContain('https://chatgpt.com/connector_platform_oauth_redirect');
    expect(presetApp.redirect_uris).toContain('https://claude.ai/api/mcp/auth_callback');
  }, 30000);
});
