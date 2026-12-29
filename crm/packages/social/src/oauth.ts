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

/**
 * A sign-in route. `linkedin` signs in for company pages (Community Management API);
 * `linkedin_profile` signs in with a second LinkedIn app for the person's own profile (Share on
 * LinkedIn, ADR 0069). Both make `linkedin` accounts.
 */
export type OAuthPlatform = 'linkedin' | 'linkedin_profile' | 'x' | 'youtube';

/** `default` for most apps; `profile` for LinkedIn's personal-profile app. */
export type OAuthAppKind = 'default' | 'profile';

interface OAuthConfig {
  label: string;
  /** The accounts this sign-in makes, and the app it uses. */
  platform: SocialPlatform;
  appKind: OAuthAppKind;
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
    platform: 'linkedin',
    appKind: 'default',
    authorizeUrl: 'https://www.linkedin.com/oauth/v2/authorization',
    tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken',
    // Community Management API: post as and read comments of pages the person administers.
    scopes: ['r_organization_social', 'w_organization_social', 'rw_organization_admin'],
    pkce: false,
    basicAuth: false,
  },
  linkedin_profile: {
    label: 'LinkedIn',
    platform: 'linkedin',
    appKind: 'profile',
    authorizeUrl: 'https://www.linkedin.com/oauth/v2/authorization',
    tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken',
    // Sign In with LinkedIn using OpenID Connect (who signed in) + Share on LinkedIn (post as them).
    scopes: ['openid', 'profile', 'w_member_social'],
    pkce: false,
    basicAuth: false,
  },
  x: {
    label: 'X',
    platform: 'x',
    appKind: 'default',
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
    platform: 'youtube',
    appKind: 'default',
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

/** The account settings of a LinkedIn personal profile (company pages have none). */
export const LINKEDIN_PROFILE_SETTINGS = { kind: 'profile' } as const;

export function isLinkedInProfile(account: { platform: string; settings: unknown }): boolean {
  return (
    account.platform === 'linkedin' &&
    typeof account.settings === 'object' &&
    account.settings !== null &&
    (account.settings as { kind?: unknown }).kind === 'profile'
  );
}

/** The sign-in route an account was connected through. */
export function oauthRouteOf(account: {
  platform: string;
  settings: unknown;
}): OAuthPlatform | null {
  if (isLinkedInProfile(account)) return 'linkedin_profile';
  return isOAuthPlatform(account.platform) ? account.platform : null;
}

/** Where a sign-in route's client secret is encrypted. */
export const oauthSecretContext = (route: OAuthPlatform) =>
  route === 'linkedin_profile' ? 'social_app.linkedin_profile' : appSecretContext(route);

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
  /**
   * Seconds until the refresh token ends. Google sends it when access was granted for a limited
   * time, LinkedIn with its refresh tokens; X does not say (docs read 2026-12-29).
   */
  refresh_token_expires_in?: number;
}

function toCredentials(
  a: TokenAnswer,
  previousRefresh: string | null,
  previousEnd: string | null = null,
): Credentials {
  if (!a.access_token) throw new SocialApiError('The platform returned no access token.');
  return {
    accessToken: a.access_token,
    refreshToken: a.refresh_token ?? previousRefresh,
    expiresAt:
      typeof a.expires_in === 'number'
        ? new Date(Date.now() + a.expires_in * 1000).toISOString()
        : null,
    refreshExpiresAt:
      typeof a.refresh_token_expires_in === 'number' && a.refresh_token_expires_in > 0
        ? new Date(Date.now() + a.refresh_token_expires_in * 1000).toISOString()
        : // A new refresh token without an end does not keep the old one's.
          a.refresh_token && a.refresh_token !== previousRefresh
          ? null
          : previousEnd,
  };
}

/**
 * When a person must connect the account again, as far as the platform told us: the refresh
 * token's end, or the access token's when it cannot be renewed. Null: unknown, or never.
 */
export function signInExpiresAt(c: Credentials): Date | null {
  const end = c.refreshToken ? c.refreshExpiresAt : c.expiresAt;
  return end ? new Date(end) : null;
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
  previousEnd: string | null = null,
): Promise<Credentials> {
  let a: TokenAnswer;
  try {
    a = await tokenCall(fetcher, platform, app.clientId, app.clientSecret, {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
  } catch (e) {
    // The refresh token ended or was withdrawn (RFC 6749 "invalid_grant", sent with HTTP 400).
    const code = e instanceof SocialApiError ? (e.body as { error?: unknown } | null)?.error : null;
    if (e instanceof SocialApiError && code === 'invalid_grant')
      throw new SocialApiError(
        `The ${OAUTH[platform].label} sign-in for this account has ended. Connect it again in Settings → Social media.`,
        401,
        true,
      );
    throw e;
  }
  return toCredentials(a, refreshToken, previousEnd);
}

export function encryptCredentials(keyring: Keyring, c: Credentials): Uint8Array<ArrayBuffer> {
  return new Uint8Array(encryptField(keyring, JSON.stringify(c), ACCOUNT_CREDENTIALS_CONTEXT));
}

export function decryptCredentials(keyring: Keyring, blob: Uint8Array): Credentials {
  return JSON.parse(decryptField(keyring, blob, ACCOUNT_CREDENTIALS_CONTEXT)) as Credentials;
}

/** The business's developer app for a sign-in route. */
export async function loadOAuthApp(
  prisma: PrismaClient,
  keyring: Keyring,
  organizationId: string,
  route: OAuthPlatform,
): Promise<{ clientId: string; clientSecret: string } | null> {
  const { platform, appKind: kind } = OAUTH[route];
  const app = await prisma.socialOAuthApp.findUnique({
    where: { organizationId_platform_kind: { organizationId, platform, kind } },
  });
  if (!app) return null;
  return {
    clientId: app.clientId,
    clientSecret: decryptField(keyring, app.secretEnc, oauthSecretContext(route)),
  };
}

/** Refresh this long before the token runs out. */
const REFRESH_MARGIN_MS = 5 * 60_000;

/**
 * A working access token for an account: refreshed (and saved) when it is about to expire. An
 * Instagram account uses its Facebook Page's token.
 */
export async function accessToken(deps: SocialDeps, accountId: string): Promise<string> {
  const account = await deps.prisma.socialAccount.findUnique({ where: { id: accountId } });
  if (!account) throw new SocialApiError('The account is no longer connected.');
  if (account.parentId) return accessToken(deps, account.parentId);
  if (!account.credentialsEnc || !account.enabled)
    throw new SocialApiError('The account is disconnected. Connect it again in Settings.');
  const creds = decryptCredentials(deps.keyring, account.credentialsEnc);
  const expires = creds.expiresAt ? new Date(creds.expiresAt).getTime() : null;
  if (expires === null || expires - Date.now() > REFRESH_MARGIN_MS) return creds.accessToken;
  return renewToken(deps, accountId);
}

/** Gets and saves a new access token with the account's refresh token. */
export async function renewToken(deps: SocialDeps, accountId: string): Promise<string> {
  const fetcher = deps.fetch ?? fetch;
  const account = await deps.prisma.socialAccount.findUnique({ where: { id: accountId } });
  if (!account?.credentialsEnc) throw new SocialApiError('The account is no longer connected.');
  const creds = decryptCredentials(deps.keyring, account.credentialsEnc);
  const route = oauthRouteOf(account);
  // Share on LinkedIn gives no refresh token: a personal profile signs in again every 60 days.
  if (!route || !creds.refreshToken)
    throw new SocialApiError(
      'The sign-in for this account has expired. Connect it again in Settings.',
      401,
      true,
    );
  const app = await loadOAuthApp(deps.prisma, deps.keyring, account.organizationId, route);
  if (!app) throw new SocialApiError('The developer app for this platform was removed.');
  const fresh = await refreshCredentials(
    fetcher,
    route,
    app,
    creds.refreshToken,
    creds.refreshExpiresAt ?? null,
  );
  await deps.prisma.socialAccount.update({
    where: { id: account.id },
    data: {
      credentialsEnc: encryptCredentials(deps.keyring, fresh),
      tokenExpiresAt: fresh.expiresAt ? new Date(fresh.expiresAt) : null,
      signInExpiresAt: signInExpiresAt(fresh),
    },
  });
  return fresh.accessToken;
}
