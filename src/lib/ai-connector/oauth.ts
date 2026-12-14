import prisma from '@/lib/db';
import {
  generateOpaqueToken,
  sha256Hex,
} from './auth';

export function isSafeRedirectUri(rawUri: string): boolean {
  try {
    const u = new URL(rawUri);
    if (u.protocol === 'https:') return true;
    if (
      u.protocol === 'http:' &&
      (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isAllowedRedirectForClient(
  client: ResolvedOAuthClient,
  redirectUri: string
): boolean {
  if (!redirectUri || !isSafeRedirectUri(redirectUri)) return false;
  if (client.redirectUris.includes(redirectUri)) return true;

  // Support ChatGPT dynamic per-connection callback URLs when platform callback is registered
  if (
    redirectUri.startsWith('https://chatgpt.com/connector/oauth/') &&
    client.redirectUris.includes('https://chatgpt.com/connector_platform_oauth_redirect')
  ) {
    return true;
  }
  return false;
}

export const DEFAULT_PLUGIN_REDIRECT_URIS = [
  'https://chatgpt.com/connector_platform_oauth_redirect',
  'https://claude.ai/api/mcp/auth_callback',
  'https://gemini.google.com/oauth2/callback',
];

export interface ResolvedOAuthClient {
  clientId: string;
  clientSecretHash: string | null;
  clientName: string;
  redirectUris: string[];
  grantTypes: string[];
  tokenEndpointAuthMethod: string;
}

export async function resolveOAuthClient(
  clientId: string,
  redirectUri?: string | null
): Promise<ResolvedOAuthClient | null> {
  if (!clientId) return null;

  const existing = await prisma.oAuthClient.findUnique({
    where: { clientId },
  });
  if (existing) {
    return existing;
  }

  // Support MCP Client ID Metadata Documents (https URL client_id)
  if (clientId.startsWith('https://')) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);
      const res = await fetch(clientId, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      }).finally(() => clearTimeout(timeout));

      if (res.ok) {
        const meta = await res.json();
        if (
          meta &&
          meta.client_id === clientId &&
          Array.isArray(meta.redirect_uris) &&
          meta.redirect_uris.every((u: unknown) => typeof u === 'string' && isSafeRedirectUri(u))
        ) {
          if (redirectUri && !meta.redirect_uris.includes(redirectUri)) {
            return null;
          }
          return {
            clientId,
            clientSecretHash: null,
            clientName: typeof meta.client_name === 'string' ? meta.client_name : new URL(clientId).hostname,
            redirectUris: meta.redirect_uris,
            grantTypes: Array.isArray(meta.grant_types) ? meta.grant_types : ['authorization_code', 'refresh_token'],
            tokenEndpointAuthMethod:
              typeof meta.token_endpoint_auth_method === 'string'
                ? meta.token_endpoint_auth_method
                : 'none',
          };
        }
      }
    } catch {
      return null;
    }
  }

  return null;
}

export async function registerDynamicClient(body: any) {
  const redirectUrisRaw = body?.redirect_uris;
  if (!Array.isArray(redirectUrisRaw) || redirectUrisRaw.length === 0) {
    throw new Error('redirect_uris must be a non-empty array of valid URIs.');
  }

  const redirectUris = redirectUrisRaw.filter(
    (u): u is string => typeof u === 'string' && isSafeRedirectUri(u)
  );
  if (redirectUris.length !== redirectUrisRaw.length) {
    throw new Error('All redirect_uris must use https:// (or http://localhost for local tools).');
  }

  const clientName =
    typeof body?.client_name === 'string' && body.client_name.trim()
      ? body.client_name.trim().slice(0, 120)
      : 'AI Assistant Client';

  const authMethod =
    typeof body?.token_endpoint_auth_method === 'string' &&
    ['none', 'client_secret_post', 'client_secret_basic'].includes(body.token_endpoint_auth_method)
      ? body.token_endpoint_auth_method
      : 'none';

  const grantTypes = Array.isArray(body?.grant_types)
    ? body.grant_types.filter((g: unknown): g is string => typeof g === 'string')
    : ['authorization_code', 'refresh_token'];

  const clientId = generateOpaqueToken('trp_cli', 18);
  const rawSecret = authMethod === 'none' ? null : generateOpaqueToken('trp_sec', 24);

  const created = await prisma.oAuthClient.create({
    data: {
      clientId,
      clientSecretHash: rawSecret ? sha256Hex(rawSecret) : null,
      clientName,
      redirectUris,
      grantTypes,
      tokenEndpointAuthMethod: authMethod,
    },
  });

  return {
    client_id: created.clientId,
    ...(rawSecret ? { client_secret: rawSecret, client_secret_expires_at: 0 } : {}),
    client_id_issued_at: Math.floor(created.createdAt.getTime() / 1000),
    client_name: created.clientName,
    redirect_uris: created.redirectUris,
    grant_types: created.grantTypes,
    response_types: ['code'],
    token_endpoint_auth_method: created.tokenEndpointAuthMethod,
  };
}

export async function createPresetOAuthApp(clientName = 'ChatGPT / Claude App Connector') {
  return registerDynamicClient({
    client_name: clientName,
    redirect_uris: DEFAULT_PLUGIN_REDIRECT_URIS,
    token_endpoint_auth_method: 'client_secret_post',
    grant_types: ['authorization_code', 'refresh_token'],
  });
}
