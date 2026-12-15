import { describe, expect, it } from 'vitest';
import { checkInstagramAccount, isAuthError } from './instagram-check.js';

const PAGE = '851903054677760';
const IG = '17841400000000001';
const TOKEN = 'EAAPageTokenForInstagramTests1234567890';
const graph = { base: 'https://graph.test', version: 'v25.0' };

const json = (status: number, body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );

function fakeFetch(expired = false, seen: string[] = []): typeof fetch {
  return ((url: string, init?: RequestInit) => {
    seen.push(String((init?.headers as Record<string, string>).Authorization));
    if (expired)
      return json(401, {
        error: {
          message: 'Error validating access token: Session has expired',
          type: 'OAuthException',
          code: 190,
          error_subcode: 463,
        },
      });
    const u = new URL(url);
    if (u.pathname === `/v25.0/${PAGE}`)
      return json(200, {
        id: PAGE,
        name: 'Mignas Business Investment',
        instagram_business_account: { id: IG, username: 'mignas.business.investment' },
      });
    if (u.pathname === `/v25.0/${IG}`)
      return json(200, { id: IG, username: 'mignas.business.investment', name: 'Mignas' });
    if (u.pathname === `/v25.0/${IG}/media`) return json(200, { data: [] });
    return json(200, { data: [] });
  }) as typeof fetch;
}

describe('checkInstagramAccount', () => {
  it('rediscovers the linked account and tests each feature with the Page token only', async () => {
    const seen: string[] = [];
    const r = await checkInstagramAccount(fakeFetch(false, seen), graph, PAGE, ` ${TOKEN} `);
    expect(r.report.ok).toBe(true);
    expect(r.authFailed).toBe(false);
    expect(r.instagram).toMatchObject({ externalId: IG, handle: '@mignas.business.investment' });
    expect(r.report.steps.map((s) => [s.id, s.result])).toEqual([
      ['ig_link', 'passed'],
      ['ig_profile', 'passed'],
      ['ig_publish', 'passed'],
      ['ig_messages', 'passed'],
      ['ig_comments', 'skipped'],
    ]);
    expect(new Set(seen)).toEqual(new Set([`Bearer ${TOKEN}`]));
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  it('reports an expired token as a refused sign-in with Meta’s code and subcode', async () => {
    const r = await checkInstagramAccount(fakeFetch(true), graph, PAGE, TOKEN);
    expect(r.report.ok).toBe(false);
    expect(r.authFailed).toBe(true);
    expect(r.report.steps[0]).toMatchObject({ id: 'ig_link', code: 190, subcode: 463 });
  });
});

describe('isAuthError', () => {
  it('tells a refused sign-in from an ordinary failure', () => {
    expect(
      isAuthError(
        'Instagram answered 401 (code 190, subcode 463): Error validating access token: Session has expired.',
      ),
    ).toBe(true);
    expect(
      isAuthError('The sign-in for this account has expired. Connect it again in Settings.'),
    ).toBe(true);
    expect(isAuthError('Meta answered 500 (code 2): An unexpected error has occurred')).toBe(false);
    expect(isAuthError(null)).toBe(false);
  });
});
