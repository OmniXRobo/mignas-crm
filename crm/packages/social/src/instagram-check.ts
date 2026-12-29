import type { MetaCheckStep, MetaCheckStepId, MetaCheckView } from '@flydesk/shared';
import { type FoundAccount, findMetaPage } from './discover.js';
import { call, type Fetch, SocialApiError } from './http.js';

/**
 * Checks the Instagram professional account linked to a Facebook Page, with that Page's saved
 * access token: the same token every Instagram call uses (publishing, replies, comments), because
 * the CRM never stores a separate Instagram token (ADR 0057). One Graph call per feature, so a
 * failure names the call and Meta's code; the token is only sent in the `Authorization` header
 * and never appears in the result.
 *
 * Calls (Instagram Graph API with Facebook Login):
 * - `GET /{page-id}?fields=instagram_business_account{…}`: rediscovers which account is linked.
 * - `GET /{ig-user-id}?fields=id,username,name,profile_picture_url` (instagram_basic).
 * - `GET /{ig-user-id}/content_publishing_limit` (instagram_content_publish).
 * - `GET /{page-id}/conversations?platform=instagram` (instagram_manage_messages).
 * - `GET /{ig-user-id}/media` then `GET /{ig-media-id}/comments` (instagram_manage_comments).
 */
export interface InstagramCheckOutcome {
  report: MetaCheckView;
  /** The account the Page is linked to now, or null when Meta did not say. */
  instagram: FoundAccount | null;
  /** True when Meta refused the token itself (expired, revoked, code 190 or HTTP 401). */
  authFailed: boolean;
}

export async function checkInstagramAccount(
  fetcher: Fetch,
  graph: { base: string; version: string },
  pageId: string,
  rawToken: string,
): Promise<InstagramCheckOutcome> {
  const token = rawToken.trim();
  const base = `${graph.base.replace(/\/$/, '')}/${graph.version}`;
  const headers = { Authorization: `Bearer ${token}` };
  const steps: MetaCheckStep[] = [];
  const report: MetaCheckView = {
    ok: false,
    graphVersion: graph.version,
    pageId,
    tokenType: null,
    tokenSubject: null,
    expiresAt: null,
    dataAccessExpiresAt: null,
    scopes: null,
    missingScopes: [],
    steps,
  };
  let authFailed = false;
  const add = (
    id: MetaCheckStepId,
    request: string,
    result: MetaCheckStep['result'],
    message: string,
    e?: unknown,
  ) => {
    const err = e instanceof SocialApiError ? e : null;
    if (err?.authExpired) authFailed = true;
    steps.push({
      id,
      request,
      result,
      message,
      status: err?.status || null,
      code: err?.meta?.code ?? null,
      subcode: err?.meta?.subcode ?? null,
      fbtraceId: err?.meta?.fbtraceId ?? null,
    });
  };
  const said = (e: unknown) =>
    e instanceof SocialApiError ? e.message : 'Something went wrong. Try again.';
  const done = (instagram: FoundAccount | null): InstagramCheckOutcome => {
    report.ok = !steps.some((s) => s.result === 'failed');
    return { report, instagram, authFailed };
  };

  // 1. Which Instagram account the Page is linked to now (also proves the Page token works).
  const linkReq = `GET /${pageId}?fields=instagram_business_account{id,username,name,profile_picture_url}`;
  let ig: FoundAccount;
  try {
    const page = await findMetaPage(fetcher, graph, pageId, token);
    report.tokenSubject = { id: page.externalId, name: page.name };
    if (!page.instagram) {
      add(
        'ig_link',
        linkReq,
        'failed',
        'The Facebook Page has no Instagram professional account linked to it. Link the account to the Page in Meta Business Suite, then check again.',
      );
      return done(null);
    }
    ig = page.instagram;
    add(
      'ig_link',
      linkReq,
      'passed',
      `The Page is linked to Instagram ${ig.handle ?? ig.externalId} (${ig.externalId}).`,
    );
  } catch (e) {
    add('ig_link', linkReq, 'failed', said(e), e);
    return done(null);
  }

  // 2. The Instagram account itself.
  const profileReq = `GET /${ig.externalId}?fields=id,username,name,profile_picture_url`;
  try {
    const r = await call<{
      id?: string;
      username?: string;
      name?: string;
      profile_picture_url?: string;
    }>(
      fetcher,
      'Instagram',
      `${base}/${ig.externalId}?fields=${encodeURIComponent('id,username,name,profile_picture_url')}`,
      { headers },
    );
    if (r.data.username) ig = { ...ig, handle: `@${r.data.username}` };
    if (r.data.name?.trim()) ig = { ...ig, name: r.data.name.trim() };
    if (r.data.profile_picture_url) ig = { ...ig, pictureUrl: r.data.profile_picture_url };
    add('ig_profile', profileReq, 'passed', `Read Instagram ${ig.handle ?? ig.externalId}.`);
  } catch (e) {
    add('ig_profile', profileReq, 'failed', said(e), e);
    return done(ig);
  }

  // 3–5. Each feature on its own, so one missing permission does not hide the others.
  const limitReq = `GET /${ig.externalId}/content_publishing_limit`;
  try {
    await call(fetcher, 'Instagram', `${base}/${ig.externalId}/content_publishing_limit`, {
      headers,
    });
    add('ig_publish', limitReq, 'passed', 'Instagram posts can be published.');
  } catch (e) {
    add(
      'ig_publish',
      limitReq,
      e instanceof SocialApiError && e.authExpired ? 'failed' : 'warning',
      `Instagram posts cannot be published (instagram_content_publish). ${said(e)}`,
      e,
    );
  }

  const convReq = `GET /${pageId}/conversations?platform=instagram&fields=id&limit=1`;
  try {
    await call(
      fetcher,
      'Instagram',
      `${base}/${pageId}/conversations?platform=instagram&fields=id&limit=1`,
      { headers },
    );
    add('ig_messages', convReq, 'passed', 'Instagram direct messages can be read.');
  } catch (e) {
    add(
      'ig_messages',
      convReq,
      e instanceof SocialApiError && e.authExpired ? 'failed' : 'warning',
      `Instagram direct messages cannot be read (instagram_manage_messages). ${said(e)}`,
      e,
    );
  }

  const mediaReq = `GET /${ig.externalId}/media?fields=id&limit=1`;
  let firstMedia: string | null;
  try {
    const r = await call<{ data?: { id?: string }[] }>(
      fetcher,
      'Instagram',
      `${base}/${ig.externalId}/media?fields=id&limit=1`,
      { headers },
    );
    firstMedia = r.data.data?.[0]?.id ?? null;
  } catch (e) {
    add(
      'ig_comments',
      mediaReq,
      e instanceof SocialApiError && e.authExpired ? 'failed' : 'warning',
      `Instagram posts cannot be read. ${said(e)}`,
      e,
    );
    return done(ig);
  }
  if (!firstMedia) {
    add('ig_comments', mediaReq, 'skipped', 'No Instagram post to read comments from yet.');
    return done(ig);
  }
  const comReq = `GET /${firstMedia}/comments?fields=id&limit=1`;
  try {
    await call(fetcher, 'Instagram', `${base}/${firstMedia}/comments?fields=id&limit=1`, {
      headers,
    });
    add('ig_comments', comReq, 'passed', 'Read comments on the latest Instagram post.');
  } catch (e) {
    add(
      'ig_comments',
      comReq,
      e instanceof SocialApiError && e.authExpired ? 'failed' : 'warning',
      `Instagram comments cannot be read (instagram_manage_comments). ${said(e)}`,
      e,
    );
  }
  return done(ig);
}

/**
 * True when a saved account error says the platform refused the sign-in itself (Meta code 190,
 * HTTP 401, an expired or revoked token), as opposed to an ordinary failed post.
 */
export function isAuthError(text: string | null | undefined): boolean {
  if (!text) return false;
  return /\bcode 190\b|\banswered 401\b|access token|sign-in .*(?:expired|ended)|token .*expired|has expired/i.test(
    text,
  );
}
