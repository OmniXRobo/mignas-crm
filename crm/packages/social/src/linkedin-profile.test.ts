import { describe, expect, it } from 'vitest';
import { linkedin } from './adapters/linkedin.js';
import type { AdapterContext } from './adapters/types.js';
import { findOAuthAccounts } from './discover.js';
import {
  authorizeUrl,
  isLinkedInProfile,
  LINKEDIN_PROFILE_SETTINGS,
  OAUTH,
  oauthRouteOf,
  oauthSecretContext,
} from './oauth.js';
import type { SocialDeps } from './types.js';

type Seen = { url: string; body: unknown };

/** Answers every call with `answer`, and the post id header LinkedIn sends on /posts. */
function liFetch(seen: Seen[], answer: (url: string) => unknown = () => ({})): typeof fetch {
  return ((url: string, init?: RequestInit) => {
    seen.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    return Promise.resolve(
      new Response(JSON.stringify(answer(url)), {
        status: 201,
        headers: { 'content-type': 'application/json', 'x-restli-id': 'urn:li:share:9' },
      }),
    );
  }) as typeof fetch;
}

function ctx(settings: unknown, externalId: string, f: typeof fetch): AdapterContext {
  return {
    deps: { linkedinVersion: '202605' } as SocialDeps,
    fetch: f,
    account: {
      id: 'a1',
      organizationId: 'o',
      platform: 'linkedin',
      externalId,
      name: 'Me',
      handle: null,
      parentId: null,
      settings,
      pollState: { postUrns: ['urn:li:share:1'] },
    },
    parent: null,
    token: 'T',
  };
}

const { publish, poll } = linkedin as Required<typeof linkedin>;

describe('LinkedIn personal profile (ADR 0069)', () => {
  it('signs in with its own scopes and makes linkedin accounts from the profile app', () => {
    const u = new URL(authorizeUrl('linkedin_profile', 'cid', 'https://crm.test/cb', 'S', null));
    expect(u.searchParams.get('scope')).toBe('openid profile w_member_social');
    expect(OAUTH.linkedin_profile).toMatchObject({ platform: 'linkedin', appKind: 'profile' });
    // The company-page app keeps Community Management API scopes only.
    expect(OAUTH.linkedin.scopes).not.toContain('w_member_social');
    expect(oauthSecretContext('linkedin_profile')).toBe('social_app.linkedin_profile');
    expect(oauthSecretContext('linkedin')).toBe('social_app.linkedin');
  });

  it('tells profiles from company pages', () => {
    const profile = { platform: 'linkedin', settings: LINKEDIN_PROFILE_SETTINGS };
    const page = { platform: 'linkedin', settings: {} };
    expect(isLinkedInProfile(profile)).toBe(true);
    expect(isLinkedInProfile(page)).toBe(false);
    expect(oauthRouteOf(profile)).toBe('linkedin_profile');
    expect(oauthRouteOf(page)).toBe('linkedin');
    expect(oauthRouteOf({ platform: 'facebook', settings: {} })).toBeNull();
  });

  it('finds the member behind the token with OpenID userinfo', async () => {
    const seen: Seen[] = [];
    const found = await findOAuthAccounts(
      liFetch(seen, () => ({ sub: 'abc123', name: 'Mona Example', picture: 'https://p.test/x' })),
      'linkedin_profile',
      'T',
      '202605',
    );
    expect(seen[0]?.url).toBe('https://api.linkedin.com/v2/userinfo');
    expect(found).toEqual([
      { externalId: 'abc123', name: 'Mona Example', handle: null, pictureUrl: 'https://p.test/x' },
    ]);
  });

  it('posts as the member on a profile and as the organization on a page', async () => {
    const seen: Seen[] = [];
    const r = await publish(ctx(LINKEDIN_PROFILE_SETTINGS, 'abc123', liFetch(seen)), {
      caption: 'Hello',
      image: null,
      postType: 'text',
    });
    expect(r.externalId).toBe('urn:li:share:9');
    expect(seen[0]?.url).toBe('https://api.linkedin.com/rest/posts');
    expect(seen[0]?.body).toMatchObject({ author: 'urn:li:person:abc123', commentary: 'Hello' });

    const page: Seen[] = [];
    await publish(ctx({}, '555', liFetch(page)), {
      caption: 'Hi',
      image: null,
      postType: 'text',
    });
    expect(page[0]?.body).toMatchObject({ author: 'urn:li:organization:555' });
  });

  it('does not read comments on a profile', async () => {
    const seen: Seen[] = [];
    const r = await poll(ctx(LINKEDIN_PROFILE_SETTINGS, 'abc123', liFetch(seen)));
    expect(r.events).toEqual([]);
    expect(seen).toHaveLength(0);
  });
});
