import { describe, expect, it } from 'vitest';
import { facebook, instagram } from './adapters/meta.js';
import type { AdapterContext } from './adapters/types.js';
import { SocialApiError } from './http.js';
import type { SocialDeps } from './types.js';

type Answer = (url: string) => unknown;

function fakeFetch(answer: Answer, seen: string[]): typeof fetch {
  return ((url: string) => {
    seen.push(url);
    const body = answer(url);
    const failed = body instanceof SocialApiError;
    return Promise.resolve(
      new Response(JSON.stringify(failed ? { error: { message: body.message } } : body), {
        status: failed ? 400 : 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }) as typeof fetch;
}

function ctx(platform: 'facebook' | 'instagram', f: typeof fetch): AdapterContext {
  const account = {
    id: 'a1',
    organizationId: 'o',
    platform,
    externalId: platform === 'instagram' ? 'IG1' : 'PAGE1',
    name: 'Biz',
    handle: null,
    parentId: platform === 'instagram' ? 'p1' : null,
    settings: {},
    pollState: {},
  };
  return {
    deps: { graphBase: 'https://graph.test', graphVersion: 'v25.0' } as SocialDeps,
    fetch: f,
    account,
    parent:
      platform === 'instagram'
        ? { ...account, id: 'p1', externalId: 'PAGE1', platform: 'facebook', parentId: null }
        : null,
    token: 'T',
  };
}

describe('Facebook poll', () => {
  it('reads Messenger conversations and Page comments into the same threads webhooks use', async () => {
    const seen: string[] = [];
    const f = fakeFetch((url) => {
      if (url.includes('/PAGE1/conversations'))
        return {
          data: [
            {
              id: 't_1',
              participants: {
                data: [
                  { id: 'PAGE1', name: 'Biz' },
                  { id: 'PSID9', name: 'Sara Ali' },
                ],
              },
              messages: {
                data: [
                  {
                    id: 'm_2',
                    message: 'Welcome!',
                    created_time: '2026-12-14T10:01:00+0000',
                    from: { id: 'PAGE1', name: 'Biz' },
                  },
                  {
                    id: 'm_1',
                    message: 'Hi, I want a licence',
                    created_time: '2026-12-14T10:00:00+0000',
                    from: { id: 'PSID9', name: 'Sara Ali' },
                  },
                ],
              },
            },
          ],
        };
      if (url.includes('/PAGE1/posts'))
        return {
          data: [
            {
              id: 'PAGE1_55',
              message: 'Set up your company in Dubai',
              permalink_url: 'https://www.facebook.com/biz/posts/55',
              comments: {
                data: [
                  {
                    id: 'c1',
                    message: 'Price?',
                    created_time: '2026-12-14T09:00:00+0000',
                    from: { id: 'U7', name: 'Omar' },
                    comments: {
                      data: [
                        {
                          id: 'c2',
                          message: 'Sent you a message',
                          created_time: '2026-12-14T09:05:00+0000',
                          from: { id: 'PAGE1', name: 'Biz' },
                        },
                      ],
                    },
                  },
                ],
              },
            },
          ],
        };
      return { data: [] };
    }, seen);
    const r = await facebook.poll?.(ctx('facebook', f));
    expect(seen[0]).toContain('platform=messenger');
    expect(seen[0]).toContain('/v25.0/PAGE1/conversations?');
    const dms = r?.events.filter((e) => e.kind === 'dm') ?? [];
    expect(dms.map((e) => [e.externalId, e.threadExternalId, e.direction])).toEqual([
      ['m_2', 'PSID9', 'outbound'],
      ['m_1', 'PSID9', 'inbound'],
    ]);
    expect(dms[1]?.participantName).toBe('Sara Ali');
    const comments = r?.events.filter((e) => e.kind === 'comment') ?? [];
    expect(comments.map((e) => [e.externalId, e.threadExternalId, e.direction])).toEqual([
      ['c1', 'c1', 'inbound'],
      ['c2', 'c1', 'outbound'],
    ]);
    expect(comments[0]).toMatchObject({
      participantId: 'U7',
      participantName: 'Omar',
      postExternalId: 'PAGE1_55',
      postUrl: 'https://www.facebook.com/biz/posts/55',
      postPreview: 'Set up your company in Dubai',
    });
    expect(r?.problem).toBeNull();
  });

  it('keeps comments when Messenger cannot be read, and reports why', async () => {
    const f = fakeFetch((url) => {
      if (url.includes('/conversations'))
        return new SocialApiError('(#10) Requires pages_messaging permission');
      return {
        data: [
          {
            id: 'P_1',
            comments: { data: [{ id: 'c9', message: 'Hello', from: { id: 'U1', name: 'A' } }] },
          },
        ],
      };
    }, []);
    const r = await facebook.poll?.(ctx('facebook', f));
    expect(r?.events.map((e) => e.externalId)).toEqual(['c9']);
    expect(r?.problem).toContain('pages_messaging');
  });

  it('fails the poll when nothing at all can be read', async () => {
    const f = fakeFetch(() => new SocialApiError('Invalid OAuth access token'), []);
    await expect(facebook.poll?.(ctx('facebook', f))).rejects.toThrow('Invalid OAuth');
  });
});

describe('Instagram poll', () => {
  it('reads DMs through the linked Page and comments on the account media', async () => {
    const seen: string[] = [];
    const f = fakeFetch((url) => {
      if (url.includes('/PAGE1/conversations'))
        return {
          data: [
            {
              id: 'aWdf',
              participants: {
                data: [
                  { id: 'IG1', username: 'biz' },
                  { id: 'IGSID5', username: 'layla.d' },
                ],
              },
              messages: {
                data: [
                  {
                    id: 'aWdm1',
                    message: 'Do you help with visas?',
                    created_time: '2026-12-14T08:00:00+0000',
                    from: { id: 'IGSID5', username: 'layla.d' },
                  },
                ],
              },
            },
          ],
        };
      if (url.includes('/IG1/media'))
        return {
          data: [
            {
              id: 'M1',
              caption: 'New office',
              permalink: 'https://www.instagram.com/p/abc/',
              comments: {
                data: [
                  {
                    id: 'ic1',
                    text: 'Nice',
                    timestamp: '2026-12-14T07:00:00+0000',
                    username: 'khaled',
                    from: { id: 'IGU2', username: 'khaled' },
                    replies: {
                      data: [
                        {
                          id: 'ic2',
                          text: 'Thanks!',
                          timestamp: '2026-12-14T07:10:00+0000',
                          username: 'biz',
                          from: { id: 'IG1', username: 'biz' },
                        },
                      ],
                    },
                  },
                ],
              },
            },
          ],
        };
      return { data: [] };
    }, seen);
    const r = await instagram.poll?.(ctx('instagram', f));
    expect(
      seen.some((u) => u.includes('PAGE1/conversations') && u.includes('platform=instagram')),
    ).toBe(true);
    expect(r?.events.map((e) => [e.kind, e.externalId, e.threadExternalId, e.direction])).toEqual([
      ['dm', 'aWdm1', 'IGSID5', 'inbound'],
      ['comment', 'ic1', 'ic1', 'inbound'],
      ['comment', 'ic2', 'ic1', 'outbound'],
    ]);
    expect(r?.events[0]).toMatchObject({
      participantName: '@layla.d',
      participantHandle: '@layla.d',
    });
    expect(r?.events[1]).toMatchObject({
      participantHandle: '@khaled',
      postUrl: 'https://www.instagram.com/p/abc/',
    });
  });
});
