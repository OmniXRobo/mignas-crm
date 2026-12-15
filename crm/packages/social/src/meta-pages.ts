import { call, type Fetch, SocialApiError } from './http.js';

/**
 * Turns whatever token an admin pasted into the Page access token of the chosen Page (ADR 0056,
 * docs/integrations/social-media.md "Connecting with any token"):
 *
 * - A Page token (`GET /me` answers with a Page) is used as is.
 * - A User or System User token that can list Pages (`GET /me/accounts`) gives each Page's own
 *   Page token. When the business's Meta app is saved, a User token is first exchanged for a
 *   long-lived one (`GET /oauth/access_token?grant_type=fb_exchange_token`), so the Page tokens it
 *   gives have no expiry date (Meta: "Long-Lived Access Tokens").
 *
 * Only the Page token is ever stored. Tokens and the app secret go to Meta only, never into a
 * result, an error or a log.
 */

export interface MetaPageChoice {
  id: string;
  name: string;
}

export interface MetaTokenPages {
  /** `page`: the pasted token is itself a Page token. `user`: a User or System User token. */
  kind: 'page' | 'user';
  /** The User token was exchanged for a long-lived one with the business's Meta app. */
  exchanged: boolean;
  subject: MetaPageChoice;
  pages: (MetaPageChoice & { token: string })[];
}

interface AccountsPage {
  data?: { id?: string; name?: string; access_token?: string }[];
  paging?: { cursors?: { after?: string }; next?: string };
}

const MAX_PAGES = 500;

export async function metaTokenPages(
  fetcher: Fetch,
  graph: { base: string; version: string },
  rawToken: string,
  app: { appId: string; appSecret: string } | null,
): Promise<MetaTokenPages> {
  const token = rawToken.trim();
  const base = `${graph.base.replace(/\/$/, '')}/${graph.version}`;
  const me = await call<{ id?: string; name?: string }>(
    fetcher,
    'Meta',
    `${base}/me?fields=id,name`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  const subject = { id: me.data.id ?? '', name: me.data.name ?? '' };

  const list = async (t: string) => {
    const out: (MetaPageChoice & { token: string })[] = [];
    let after: string | undefined;
    do {
      const q = new URLSearchParams({ fields: 'id,name,access_token', limit: '100' });
      if (after) q.set('after', after);
      const r = await call<AccountsPage>(fetcher, 'Meta', `${base}/me/accounts?${q.toString()}`, {
        headers: { Authorization: `Bearer ${t}` },
      });
      for (const p of r.data.data ?? [])
        if (p.id && p.access_token)
          out.push({ id: p.id, name: p.name ?? p.id, token: p.access_token });
      after = r.data.paging?.next ? r.data.paging.cursors?.after : undefined;
    } while (after && out.length < MAX_PAGES);
    return out;
  };

  let pages: (MetaPageChoice & { token: string })[];
  try {
    pages = await list(token);
  } catch (e) {
    // A Page token has no Pages of its own to list: it is the Page.
    if (e instanceof SocialApiError && !e.authExpired && subject.id)
      return { kind: 'page', exchanged: false, subject, pages: [{ ...subject, token }] };
    throw e;
  }

  // An empty list most likely means the pasted token is a Page token; the Page check confirms it.
  if (!pages.length && subject.id)
    return { kind: 'page', exchanged: false, subject, pages: [{ ...subject, token }] };

  let exchanged = false;
  if (app) {
    try {
      const q = new URLSearchParams({
        grant_type: 'fb_exchange_token',
        client_id: app.appId,
        client_secret: app.appSecret,
        fb_exchange_token: token,
      });
      const r = await call<{ access_token?: string }>(
        fetcher,
        'Meta',
        `${base}/oauth/access_token?${q.toString()}`,
      );
      const long = r.data.access_token;
      if (long) {
        pages = await list(long);
        exchanged = true;
      }
    } catch {
      // System User tokens and tokens of another app cannot be exchanged: their own Page
      // tokens (listed above) are kept.
    }
  }
  return { kind: 'user', exchanged, subject, pages };
}
