import { describe, expect, it } from 'vitest';
import { parseLibraryDraft } from './ai.js';
import { metaTokenPages } from './meta-pages.js';

const graph = { base: 'https://graph.test', version: 'v25.0' };
const json = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

function fakeMeta(calls: string[]): typeof fetch {
  return (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const auth = new Headers(init?.headers).get('authorization') ?? '';
    calls.push(`${url.pathname}${url.searchParams.has('after') ? '+after' : ''}`);
    if (url.pathname === '/v25.0/oauth/access_token')
      return url.searchParams.get('fb_exchange_token') === 'USER'
        ? json(200, { access_token: 'LONG' })
        : json(400, { error: { message: 'bad', code: 190 } });
    if (url.pathname === '/v25.0/me')
      return json(
        200,
        auth.endsWith('PAGE') ? { id: '111', name: 'Page' } : { id: '9', name: 'Me' },
      );
    if (url.pathname === '/v25.0/me/accounts') {
      if (auth.endsWith('PAGE'))
        return json(400, { error: { message: 'Tried accessing nonexisting field', code: 100 } });
      const long = auth.endsWith('LONG');
      return url.searchParams.has('after')
        ? json(200, { data: [{ id: '222', name: 'Two', access_token: long ? 'P2L' : 'P2' }] })
        : json(200, {
            data: [{ id: '111', name: 'One', access_token: long ? 'P1L' : 'P1' }],
            paging: { cursors: { after: 'c1' }, next: 'https://graph.test/next' },
          });
    }
    return json(404, { error: { message: 'Unknown', code: 100 } });
  };
}

describe('metaTokenPages (ADR 0056)', () => {
  it('uses a Page token as it is', async () => {
    const r = await metaTokenPages(fakeMeta([]), graph, ' PAGE ', { appId: '1', appSecret: 's' });
    expect(r).toEqual({
      kind: 'page',
      exchanged: false,
      subject: { id: '111', name: 'Page' },
      pages: [{ id: '111', name: 'Page', token: 'PAGE' }],
    });
  });

  it('makes a User token long-lived and returns every Page with its own token', async () => {
    const calls: string[] = [];
    const r = await metaTokenPages(fakeMeta(calls), graph, 'USER', { appId: '1', appSecret: 's' });
    expect(r.kind).toBe('user');
    expect(r.exchanged).toBe(true);
    expect(r.pages).toEqual([
      { id: '111', name: 'One', token: 'P1L' },
      { id: '222', name: 'Two', token: 'P2L' },
    ]);
    expect(calls).toContain('/v25.0/oauth/access_token');
    expect(calls.filter((c) => c === '/v25.0/me/accounts+after')).toHaveLength(2);
  });

  it('keeps the Page tokens when there is no Meta app or the exchange is refused', async () => {
    const none = await metaTokenPages(fakeMeta([]), graph, 'USER', null);
    expect(none.exchanged).toBe(false);
    expect(none.pages.map((p) => p.token)).toEqual(['P1', 'P2']);
    const sys = await metaTokenPages(fakeMeta([]), graph, 'SYSTEM', { appId: '1', appSecret: 's' });
    expect(sys).toMatchObject({ kind: 'user', exchanged: false });
  });
});

describe('parseLibraryDraft', () => {
  it('reads a fenced answer and cleans the hashtags', () => {
    const d = parseLibraryDraft(
      '```json\n{"title":"T","caption":" Hello ","hashtags":"#a, b ##c #a"}\n```',
    );
    expect(d).toEqual({ title: 'T', caption: 'Hello', hashtags: '#a #b #c' });
  });

  it('refuses an answer without a caption', () => {
    expect(() => parseLibraryDraft('{"title":"T"}')).toThrow('missing the caption');
  });
});
