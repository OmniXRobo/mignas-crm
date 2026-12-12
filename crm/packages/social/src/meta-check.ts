import type { MetaCheckStep, MetaCheckStepId, MetaCheckView } from '@flydesk/shared';
import { type FoundPage, findMetaPage, subscribeMetaPage } from './discover.js';
import { call, type Fetch, SocialApiError } from './http.js';

/**
 * Checks a Facebook Page access token before (and after) it is saved, one Graph call at a time, so
 * a 403 says which call failed and why (docs/integrations/social-media.md, "Checking the Page
 * token"). The token is used exactly as given (trimmed): it is never swapped for a System User,
 * User or App token, it travels only in the `Authorization: Bearer` header (and as `input_token`
 * to Meta's own debug_token), and it never appears in a result, an error or a log.
 */

/** Permission → what stops working without it (Meta permissions reference). */
export const META_PAGE_SCOPES: Record<string, string> = {
  pages_show_list: 'finding the Page',
  pages_manage_metadata: 'receiving messages and comments (webhook subscription)',
  pages_messaging: 'Messenger conversations and replies',
  pages_read_engagement: 'reading Page posts and comments',
  pages_read_user_content: "reading people's comments on the Page",
  pages_manage_engagement: 'replying to comments',
  pages_manage_posts: 'publishing posts',
};

export const META_INSTAGRAM_SCOPES: Record<string, string> = {
  instagram_basic: 'finding the Instagram account',
  instagram_manage_messages: 'Instagram direct messages',
  instagram_manage_comments: 'Instagram comments',
  instagram_content_publish: 'publishing Instagram posts',
};

const SOON_MS = 7 * 24 * 60 * 60_000;

export interface MetaCheckOptions {
  /** Subscribe the app to the Page's webhooks (connecting). Off when re-checking a saved Page. */
  subscribe?: { withLeads: boolean } | null;
  now?: Date;
}

export interface MetaCheckOutcome {
  report: MetaCheckView;
  page: FoundPage | null;
}

interface DebugTokenData {
  type?: string;
  is_valid?: boolean;
  expires_at?: number;
  data_access_expires_at?: number;
  scopes?: string[];
  profile_id?: string;
  error?: { message?: string; code?: number; subcode?: number };
}

const isoOrNever = (sec: number | undefined): string | null =>
  sec === undefined ? null : sec === 0 ? 'never' : new Date(sec * 1000).toISOString();

export async function checkMetaPageToken(
  fetcher: Fetch,
  graph: { base: string; version: string },
  pageId: string,
  rawToken: string,
  opts: MetaCheckOptions = {},
): Promise<MetaCheckOutcome> {
  const now = opts.now ?? new Date();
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
  const add = (
    id: MetaCheckStepId,
    request: string,
    result: MetaCheckStep['result'],
    message: string,
    e?: unknown,
  ) => {
    const err = e instanceof SocialApiError ? e : null;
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
  const done = (page: FoundPage | null): MetaCheckOutcome => {
    report.ok = !steps.some((s) => s.result === 'failed');
    return { report, page };
  };

  if (!token || /\s/.test(token)) {
    add(
      'me',
      'GET /me?fields=id,name',
      'failed',
      'The token is empty or has a space or line break inside it. Paste only the token.',
    );
    return done(null);
  }

  // 1. Whose token is it? A Page access token answers /me with the Page itself.
  const meReq = 'GET /me?fields=id,name';
  try {
    const r = await call<{ id?: string; name?: string }>(
      fetcher,
      'Meta',
      `${base}/me?fields=id,name`,
      { headers },
    );
    const id = r.data.id ?? '';
    const name = r.data.name ?? '';
    report.tokenSubject = id ? { id, name } : null;
    if (id !== pageId) {
      add(
        'me',
        meReq,
        'failed',
        `The token belongs to "${name || 'unknown'}" (id ${id || 'unknown'}), not to Page ${pageId}. ` +
          'It is a User or System User token, or the token of another Page. Get the Page access token ' +
          `for Page ${pageId}: in Graph API Explorer choose the Page under "User or Page", or call ` +
          'GET /me/accounts with the System User token and copy the access_token of this Page.',
      );
      return done(null);
    }
    report.tokenType = 'PAGE';
    add('me', meReq, 'passed', `The token belongs to Page "${name}" (${id}).`);
  } catch (e) {
    add('me', meReq, 'failed', said(e), e);
    return done(null);
  }

  // 2. Type, expiry and permissions. Meta may refuse debug_token without an app token: then the
  // /me answer above already proved it is this Page's token, and permissions are tested per call.
  const dbgReq = 'GET /debug_token?input_token=[token]';
  try {
    const r = await call<{ data?: DebugTokenData }>(
      fetcher,
      'Meta',
      `${base}/debug_token?input_token=${encodeURIComponent(token)}`,
      { headers },
    );
    const d = r.data.data ?? {};
    if (d.type) report.tokenType = d.type;
    report.expiresAt = isoOrNever(d.expires_at);
    report.dataAccessExpiresAt = isoOrNever(d.data_access_expires_at);
    report.scopes = Array.isArray(d.scopes) ? d.scopes : null;
    const problems: string[] = [];
    let blocking = false;
    if (d.is_valid === false) {
      blocking = true;
      problems.push(
        `Meta says the token is not valid${d.error?.message ? `: ${d.error.message}` : ''}.`,
      );
    }
    if (d.type && d.type !== 'PAGE') {
      blocking = true;
      problems.push(
        `The token type is ${d.type}, not PAGE. Use the Page access token for Page ${pageId}.`,
      );
    }
    if (d.expires_at && d.expires_at * 1000 <= now.getTime()) {
      blocking = true;
      problems.push(`The token expired on ${new Date(d.expires_at * 1000).toISOString()}.`);
    } else if (d.expires_at && d.expires_at * 1000 - now.getTime() < SOON_MS) {
      problems.push(
        `The token expires on ${new Date(d.expires_at * 1000).toISOString()}. It is a short-lived token: ` +
          'use a long-lived Page token (from a long-lived user token or a System User), which does not expire.',
      );
    }
    if (d.data_access_expires_at && d.data_access_expires_at * 1000 <= now.getTime()) {
      blocking = true;
      problems.push('Data access for this token has expired. The person must log in again.');
    }
    if (report.scopes) {
      report.missingScopes = Object.keys(META_PAGE_SCOPES).filter(
        (s) => !report.scopes?.includes(s),
      );
      if (report.missingScopes.length)
        problems.push(
          `Missing permissions: ${report.missingScopes
            .map((s) => `${s} (${META_PAGE_SCOPES[s] ?? ''})`)
            .join(', ')}.`,
        );
    }
    const summary = `Type ${report.tokenType}, expires ${
      report.expiresAt ?? 'unknown'
    }${report.scopes ? `, ${String(report.scopes.length)} permissions` : ''}.`;
    add(
      'token',
      dbgReq,
      blocking ? 'failed' : problems.length ? 'warning' : 'passed',
      problems.length ? `${problems.join(' ')} ${summary}` : summary,
    );
    if (blocking) return done(null);
  } catch (e) {
    add(
      'token',
      dbgReq,
      'warning',
      `Meta did not share the token's details (${said(e)}). The token answered as Page ${pageId}, so it is a Page token; each permission is tested by the calls below.`,
      e,
    );
  }

  // 3. The Page itself, and its Instagram account.
  const pageReq = `GET /${pageId}?fields=id,name,username,picture,instagram_business_account`;
  let page: FoundPage;
  try {
    page = await findMetaPage(fetcher, graph, pageId, token);
    add(
      'page',
      pageReq,
      'passed',
      page.instagram
        ? `Read the Page and its Instagram account ${page.instagram.handle ?? page.instagram.externalId}.`
        : 'Read the Page. No Instagram professional account is linked to it.',
    );
    if (page.instagram && report.scopes) {
      const igMissing = Object.keys(META_INSTAGRAM_SCOPES).filter(
        (s) => !report.scopes?.includes(s),
      );
      if (igMissing.length) {
        report.missingScopes.push(...igMissing);
        const tokenStep = steps.find((s) => s.id === 'token');
        if (tokenStep) {
          if (tokenStep.result === 'passed') tokenStep.result = 'warning';
          tokenStep.message += ` Missing Instagram permissions: ${igMissing
            .map((s) => `${s} (${META_INSTAGRAM_SCOPES[s] ?? ''})`)
            .join(', ')}.`;
        }
      }
    }
  } catch (e) {
    add('page', pageReq, 'failed', said(e), e);
    return done(null);
  }

  // 4. Webhooks: needs pages_manage_metadata and a Page token (code 210 otherwise).
  const subReq = `POST /${pageId}/subscribed_apps`;
  if (opts.subscribe) {
    try {
      await subscribeMetaPage(fetcher, graph, page.externalId, token, opts.subscribe.withLeads);
      add('subscribe', subReq, 'passed', 'Subscribed the app to messages, echoes and comments.');
    } catch (e) {
      add(
        'subscribe',
        subReq,
        'failed',
        `Could not subscribe the app to the Page, so messages and comments would not arrive. ${said(e)}`,
        e,
      );
    }
  } else {
    add('subscribe', subReq, 'skipped', 'Not changed when re-checking a saved Page.');
  }

  // 5–7. Each feature on its own, so one missing permission does not hide the others.
  const convReq = `GET /${pageId}/conversations?platform=messenger&fields=id&limit=1`;
  try {
    const r = await call<{ data?: unknown[] }>(
      fetcher,
      'Meta',
      `${base}/${pageId}/conversations?platform=messenger&fields=id&limit=1`,
      { headers },
    );
    add(
      'conversations',
      convReq,
      'passed',
      r.data.data?.length
        ? 'Read Messenger conversations.'
        : 'Messenger conversations can be read (none yet).',
    );
  } catch (e) {
    add(
      'conversations',
      convReq,
      'warning',
      `Messenger conversations cannot be read. ${said(e)}`,
      e,
    );
  }

  const postsReq = `GET /${pageId}/posts?fields=id&limit=1`;
  let firstPost: string | null = null;
  try {
    const r = await call<{ data?: { id?: string }[] }>(
      fetcher,
      'Meta',
      `${base}/${pageId}/posts?fields=id&limit=1`,
      { headers },
    );
    firstPost = r.data.data?.[0]?.id ?? null;
    add(
      'posts',
      postsReq,
      'passed',
      firstPost ? 'Read Page posts.' : 'Page posts can be read (none yet).',
    );
  } catch (e) {
    add('posts', postsReq, 'warning', `Page posts cannot be read. ${said(e)}`, e);
  }

  const comReq = firstPost
    ? `GET /${firstPost}/comments?fields=id&limit=1`
    : 'GET /{post-id}/comments?fields=id&limit=1';
  if (firstPost) {
    try {
      await call<{ data?: unknown[] }>(
        fetcher,
        'Meta',
        `${base}/${firstPost}/comments?fields=id&limit=1`,
        { headers },
      );
      add('comments', comReq, 'passed', 'Read comments on the latest post.');
    } catch (e) {
      add('comments', comReq, 'warning', `Comments cannot be read. ${said(e)}`, e);
    }
  } else {
    add('comments', comReq, 'skipped', 'No post to read comments from.');
  }

  return done(page);
}

/** The first blocking failure, for a field error. */
export function metaCheckReason(report: MetaCheckView): string {
  const f = report.steps.find((s) => s.result === 'failed');
  return f ? `${f.request}: ${f.message}` : '';
}
