import { call, type Fetch, SocialApiError } from './http.js';
import type { OAuthPlatform } from './oauth.js';

/** An account found behind a token, ready to save. */
export interface FoundAccount {
  externalId: string;
  name: string;
  handle: string | null;
  pictureUrl: string | null;
}

export interface FoundPage extends FoundAccount {
  instagram: FoundAccount | null;
}

/**
 * Reads a Facebook Page and its linked Instagram professional account with the Page token
 * (`GET /{page-id}?fields=id,name,picture,instagram_business_account{…}`).
 */
export async function findMetaPage(
  fetcher: Fetch,
  graph: { base: string; version: string },
  pageId: string,
  token: string,
): Promise<FoundPage> {
  const base = `${graph.base.replace(/\/$/, '')}/${graph.version}`;
  const fields =
    'id,name,username,picture{url},instagram_business_account{id,username,name,profile_picture_url}';
  const r = await call<{
    id?: string;
    name?: string;
    username?: string;
    picture?: { data?: { url?: string } };
    instagram_business_account?: {
      id?: string;
      username?: string;
      name?: string;
      profile_picture_url?: string;
    };
  }>(fetcher, 'Meta', `${base}/${pageId}?fields=${encodeURIComponent(fields)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!r.data.id) throw new SocialApiError('Meta did not find this Page with that token.');
  const ig = r.data.instagram_business_account;
  return {
    externalId: r.data.id,
    name: r.data.name?.trim() || `Page ${pageId}`,
    handle: r.data.username ? `@${r.data.username}` : null,
    pictureUrl: r.data.picture?.data?.url ?? null,
    instagram: ig?.id
      ? {
          externalId: ig.id,
          name: ig.name?.trim() || (ig.username ? `@${ig.username}` : 'Instagram'),
          handle: ig.username ? `@${ig.username}` : null,
          pictureUrl: ig.profile_picture_url ?? null,
        }
      : null,
  };
}

/**
 * Subscribes our Meta app to the Page's messages and comments
 * (`POST /{page-id}/subscribed_apps?subscribed_fields=…`). The list replaces the Page's fields for
 * our app, so lead forms (`leadgen`) are kept when the Page is also connected for leads.
 */
export async function subscribeMetaPage(
  fetcher: Fetch,
  graph: { base: string; version: string },
  pageId: string,
  token: string,
  withLeads: boolean,
): Promise<void> {
  const base = `${graph.base.replace(/\/$/, '')}/${graph.version}`;
  const fields = ['messages', 'message_echoes', 'feed', ...(withLeads ? ['leadgen'] : [])];
  const r = await call<{ success?: boolean | string }>(
    fetcher,
    'Meta',
    `${base}/${pageId}/subscribed_apps?subscribed_fields=${fields.join(',')}`,
    { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
  );
  if (r.data.success === false || r.data.success === 'false')
    throw new SocialApiError('Meta did not subscribe the app to this Page.');
}

/** The pages, profile or channels a fresh OAuth token can act for. */
export async function findOAuthAccounts(
  fetcher: Fetch,
  platform: OAuthPlatform,
  token: string,
  linkedinVersion: string,
): Promise<FoundAccount[]> {
  const bearer = { Authorization: `Bearer ${token}` };
  if (platform === 'x') {
    const r = await call<{
      data?: { id: string; name?: string; username?: string; profile_image_url?: string };
    }>(fetcher, 'X', 'https://api.x.com/2/users/me?user.fields=profile_image_url', {
      headers: bearer,
    });
    const u = r.data.data;
    if (!u) throw new SocialApiError('X did not say which account signed in.');
    return [
      {
        externalId: u.id,
        name: u.name ?? u.username ?? 'X account',
        handle: u.username ? `@${u.username}` : null,
        pictureUrl: u.profile_image_url ?? null,
      },
    ];
  }
  if (platform === 'youtube') {
    const r = await call<{
      items?: {
        id: string;
        snippet?: {
          title?: string;
          customUrl?: string;
          thumbnails?: { default?: { url?: string } };
        };
      }[];
    }>(
      fetcher,
      'YouTube',
      'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
      {
        headers: bearer,
      },
    );
    return (r.data.items ?? []).map((c) => ({
      externalId: c.id,
      name: c.snippet?.title ?? 'YouTube channel',
      handle: c.snippet?.customUrl ?? null,
      pictureUrl: c.snippet?.thumbnails?.default?.url ?? null,
    }));
  }
  if (platform === 'linkedin_profile') {
    // OpenID Connect userinfo: `sub` is the member id of urn:li:person:{sub}.
    const r = await call<{ sub?: string; name?: string; picture?: string }>(
      fetcher,
      'LinkedIn',
      'https://api.linkedin.com/v2/userinfo',
      { headers: bearer },
    );
    if (!r.data.sub) throw new SocialApiError('LinkedIn did not say who signed in.');
    return [
      {
        externalId: r.data.sub,
        name: r.data.name?.trim() || 'LinkedIn profile',
        handle: null,
        pictureUrl: r.data.picture ?? null,
      },
    ];
  }
  // LinkedIn: pages the person administers (organizationAcls), then each page's name.
  const headers = {
    ...bearer,
    'LinkedIn-Version': linkedinVersion,
    'X-Restli-Protocol-Version': '2.0.0',
  };
  const acl = await call<{ elements?: { organization?: string }[] }>(
    fetcher,
    'LinkedIn',
    'https://api.linkedin.com/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED',
    { headers },
  );
  const out: FoundAccount[] = [];
  for (const e of acl.data.elements ?? []) {
    const id = e.organization?.split(':').pop();
    if (!id) continue;
    let name = `LinkedIn page ${id}`;
    let handle: string | null = null;
    try {
      const o = await call<{ localizedName?: string; vanityName?: string }>(
        fetcher,
        'LinkedIn',
        `https://api.linkedin.com/rest/organizations/${id}`,
        { headers },
      );
      name = o.data.localizedName ?? name;
      handle = o.data.vanityName ?? null;
    } catch {
      // The page is still usable without its name.
    }
    out.push({ externalId: id, name, handle, pictureUrl: null });
  }
  return out;
}
