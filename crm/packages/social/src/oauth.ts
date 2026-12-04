import { createHash, randomBytes } from 'node:crypto';
import { decryptField, encryptField, type Keyring, type PrismaClient } from '@flydesk/db';
import type { SocialPlatform } from '@flydesk/shared';
import { call, type Fetch, SocialApiError } from './http.js';
import {
  ACCOUNT_CREDENTIALS_CONTEXT,
  appSecretContext,
  type Credentials,
  type SocialDeps,
} from './types.js';

export type OAuthPlatform = 'linkedin' | 'x' | 'youtube';

interface OAuthConfig {
  label: string;
  authorizeUrl: string;
  tokenUrl: string;
  scopes: string[];
  /** X requires PKCE; the others accept the plain code flow. */
  pkce: boolean;
  /** X wants the client id and secret as HTTP Basic auth; the others in the form body. */
  basicAuth: boolean;
  extra?: Record<string, string>;
}

/**
 * OAuth 2.0 (authorization code) for the platforms that sign in that way. Endpoints and scopes from
 * each platform's docs, read 2026-12-04 (docs/integrations/social-media.md).
 */
export const OAUTH: Record<OAuthPlatform, OAuthConfig> = {
  linkedin: {
    label: 'LinkedIn',
    authorizeUrl: 'https://www.linkedin.com/oauth/v2/authorization',
    tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken',
    // Community Management API: post as and read comments of pages the person administers.
    scopes: ['r_organization_social', 'w_organization_social', 'rw_organization_admin'],
    pkce: false,
    basicAuth: false,
  },
  x: {
    label: 'X',
    authorizeUrl: 'https://x.com/i/oauth2/authorize',
    tokenUrl: 'https://api.x.com/2/oauth2/token',
    scopes: [
      'tweet.read',
      'tweet.write',
      'users.read',
      'dm.read',
      'dm.write',
      'media.write',
      'offline.access',
    ],
    pkce: true,
    basicAuth: true,
  },
  youtube: {
    label: 'Google',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scopes: ['https://www.googleapis.com/auth/youtube.force-ssl'],
    pkce: false,
    basicAuth: false,
    // A refresh token is only returned with offline access, and again only on consent.
    extra: { access_type: 'offline', prompt: 'consent' },
  },
};

export function isOAuthPlatform(p: string): p is OAuthPlatform {
  return Object.hasOwn(OAUTH, p);
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function authorizeUrl(
  platform: OAuthPlatform,
  clientId: string,
  redirectUri: string,
  state: string,
  challenge: string | null,
): string {
  const c = OAUTH[platform];
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: c.scopes.join(' '),
    state,
    ...c.extra,
  });
  if (c.pkce && challenge) {
    q.set('code_challenge', challenge);
    q.set('code_challenge_method', 'S256');
  }
  return `${c.authorizeUrl}?${q.toString()}`;
}

interface TokenAnswer {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

function toCredentials(a: TokenAnswer, previousRefresh: string | null): Credentials {
  if (!a.access_token) throw new SocialApiError('The platform returned no access token.');
  return {
    accessToken: a.access_token,
    refreshToken: a.refresh_token ?? previousRefresh,
    expiresAt:
      typeof a.expires_in === 'number'
        ? new Date(Date.now() + a.expires_in * 1000).toISOString()
        : null,
  };
}

async function tokenCall(
  fetcher: Fetch,
  platform: OAuthPlatform,
  clientId: string,
  clientSecret: string,
  params: Record<string, string>,
): Promise<TokenAnswer> {
  const c = OAUTH[platform];
  const form = new URLSearchParams(params);
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  if (c.basicAuth) {
    headers.Authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
    form.set('client_id', clientId);
  } else {
    form.set('client_id', clientId);
    form.set('client_secret', clientSecret);
  }
  const r = await call<TokenAnswer>(fetcher, c.label, c.tokenUrl, {
    method: 'POST',
    headers,
    body: form.toString(),
  });
  return r.data;
}

export async function exchangeCode(
  fetcher: Fetch,
  platform: OAuthPlatform,
  app: { clientId: string; clientSecret: string },
  code: string,
  redirectUri: string,
  verifier: string | null,
): Promise<Credentials> {
  const params: Record<string, string> = {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  };
  if (OAUTH[platform].pkce && verifier) params.code_verifier = verifier;
  const a = await tokenCall(fetcher, platform, app.clientId, app.clientSecret, params);
  return toCredentials(a, null);
}

export async function refreshCredentials(
  fetcher: Fetch,
  platform: OAuthPlatform,
  app: { clientId: string; clientSecret: string },
  refreshToken: string,
): Promise<Credentials> {
  const a = await tokenCall(fetcher, platform, app.clientId, app.clientSecret, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
  return toCredentials(a, refreshToken);
}

export function encryptCredentials(keyring: Keyring, c: Credentials): Uint8Array<ArrayBuffer> {
  return new Uint8Array(encryptField(keyring, JSON.stringify(c), ACCOUNT_CREDENTIALS_CONTEXT));
}

export function decryptCredentials(keyring: Keyring, blob: Uint8Array): Credentials {
  return JSON.parse(decryptField(keyring, blob, ACCOUNT_CREDENTIALS_CONTEXT)) as Credentials;
}

export async function loadOAuthApp(
  prisma: PrismaClient,
  keyring: Keyring,
  organizationId: string,
  platform: SocialPlatform,
): Promise<{ clientId: string; clientSecret: string } | null> {
  const app = await prisma.socialOAuthApp.findUnique({
    where: { organizationId_platform: { organizationId, platform } },
  });
  if (!app) return null;
  return {
    clientId: app.clientId,
    clientSecret: decryptField(keyring, app.secretEnc, appSecretContext(platform)),
  };
}

/** Refresh this long before the token runs out. */
const REFRESH_MARGIN_MS = 5 * 60_000;

/**
 * A working access token for an account: refreshed (and saved) when it is about to expire. An
 * Instagram account uses its Facebook Page's token.
 */
export async function accessToken(deps: SocialDeps, accountId: string): Promise<string> {
  const fetcher = deps.fetch ?? fetch;
  const account = await deps.prisma.socialAccount.findUnique({ where: { id: accountId } });
  if (!account) throw new SocialApiError('The account is no longer connected.');
  if (account.parentId) return accessToken(deps, account.parentId);
  if (!account.credentialsEnc || !account.enabled)
    throw new SocialApiError('The account is disconnected. Connect it again in Settings.');
  const creds = decryptCredentials(deps.keyring, account.credentialsEnc);
  const expires = creds.expiresAt ? new Date(creds.expiresAt).getTime() : null;
  if (expires === null || expires - Date.now() > REFRESH_MARGIN_MS) return creds.accessToken;
  if (!isOAuthPlatform(account.platform) || !creds.refreshToken)
    throw new SocialApiError(
      'The sign-in for this account has expired. Connect it again in Settings.',
      401,
      true,
    );
  const app = await loadOAuthApp(
    deps.prisma,
    deps.keyring,
    account.organizationId,
    account.platform,
  );
  if (!app) throw new SocialApiError('The developer app for this platform was removed.');
  const fresh = await refreshCredentials(fetcher, account.platform, app, creds.refreshToken);
  await deps.prisma.socialAccount.update({
    where: { id: account.id },
    data: {
      credentialsEnc: encryptCredentials(deps.keyring, fresh),
      tokenExpiresAt: fresh.expiresAt ? new Date(fresh.expiresAt) : null,
    },
  });
  return fresh.accessToken;
}
