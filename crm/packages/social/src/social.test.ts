import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { facebook, instagram } from './adapters/meta.js';
import type { AdapterContext } from './adapters/types.js';
import { x } from './adapters/x.js';
import { cutImage, draftPrompt, generationSize, parseDraft, aiDefaults } from './ai.js';
import { errorText, SocialApiError } from './http.js';
import { metaEvents } from './meta-webhook.js';
import { authorizeUrl } from './oauth.js';
import type { SocialDeps } from './types.js';

type Seen = { url: string; init: RequestInit | undefined };

function fakeFetch(answers: ((url: string) => unknown)[], seen: Seen[]): typeof fetch {
  let i = 0;
  return ((url: string, init?: RequestInit) => {
    seen.push({ url, init });
    const answer = answers[Math.min(i++, answers.length - 1)];
    const body = answer ? answer(url) : {};
    const status = body instanceof SocialApiError ? 400 : 200;
    const payload = body instanceof SocialApiError ? { error: { message: body.message } } : body;
    return Promise.resolve(
      new Response(JSON.stringify(payload), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }) as typeof fetch;
}

function ctx(platform: 'facebook' | 'instagram' | 'x', f: typeof fetch): AdapterContext {
  const deps = {
    graphBase: 'https://graph.test',
    graphVersion: 'v25.0',
    linkedinVersion: '202605',
  } as SocialDeps;
  const account = {
    id: 'a1',
    organizationId: 'o',
    platform,
    externalId: platform === 'instagram' ? 'IG1' : platform === 'x' ? '42' : 'PAGE1',
    name: 'Biz',
    handle: platform === 'x' ? 'biz' : null,
    parentId: null,
    settings: {},
    pollState: {},
  };
  return {
    deps,
    fetch: f,
    account,
    parent:
      platform === 'instagram' ? { ...account, externalId: 'PAGE1', platform: 'facebook' } : null,
    token: 'T',
  };
}

describe('metaEvents', () => {
  it('files a Messenger message as inbound and our echo as outbound in the same thread', () => {
    const events = metaEvents('page', {
      id: 'PAGE1',
      messaging: [
        {
          sender: { id: 'PSID9' },
          recipient: { id: 'PAGE1' },
          timestamp: 1_765_000_000_000,
          message: { mid: 'm1', text: 'Is the cafe still for sale?' },
        },
        {
          sender: { id: 'PAGE1' },
          recipient: { id: 'PSID9' },
          timestamp: 1_765_000_060_000,
          message: { mid: 'm2', text: 'Yes!', is_echo: true },
        },
      ],
    });
    expect(events.map((e) => [e.kind, e.threadExternalId, e.direction])).toEqual([
      ['dm', 'PSID9', 'inbound'],
      ['dm', 'PSID9', 'outbound'],
    ]);
  });

  it('groups Page comment replies under their top comment', () => {
    const [top, reply] = metaEvents('page', {
      id: 'PAGE1',
      changes: [
        {
          field: 'feed',
          value: {
            item: 'comment',
            verb: 'add',
            comment_id: 'P_C1',
            post_id: 'P_1',
            parent_id: 'P_1',
            message: 'Price?',
            from: { id: 'U1', name: 'Sara' },
            created_time: 1_765_000_000,
          },
        },
        {
          field: 'feed',
          value: {
            item: 'comment',
            verb: 'add',
            comment_id: 'P_C2',
            post_id: 'P_1',
            parent_id: 'P_C1',
            message: 'Sent you a message',
            from: { id: 'PAGE1', name: 'Biz' },
          },
        },
      ],
    });
    expect(top).toMatchObject({
      threadExternalId: 'P_C1',
      direction: 'inbound',
      participantName: 'Sara',
    });
    expect(reply).toMatchObject({ threadExternalId: 'P_C1', direction: 'outbound' });
  });

  it('ignores reactions, edits and removals on the feed', () => {
    expect(
      metaEvents('page', {
        id: 'PAGE1',
        changes: [{ field: 'feed', value: { item: 'reaction', verb: 'add' } }],
      }),
    ).toEqual([]);
  });

  it('reads Instagram comments with their username', () => {
    const [c] = metaEvents('instagram', {
      id: 'IG1',
      changes: [
        {
          field: 'comments',
          value: {
            id: 'C9',
            text: 'Info pls',
            from: { id: 'U7', username: 'ali' },
            media: { id: 'M1' },
          },
        },
      ],
    });
    expect(c).toMatchObject({
      kind: 'comment',
      threadExternalId: 'C9',
      participantHandle: '@ali',
      postExternalId: 'M1',
    });
  });
});

describe('Meta adapters', () => {
  it('blocks Messenger replies after 24 hours', () => {
    const thread = {
      id: 't',
      kind: 'dm',
      externalId: 'PSID',
      postExternalId: null,
      participantId: 'PSID',
      lastInboundAt: new Date('2026-12-01T00:00:00Z'),
    };
    expect(facebook.dmBlocked?.(thread, new Date('2026-12-01T23:00:00Z'))).toBeNull();
    expect(facebook.dmBlocked?.(thread, new Date('2026-12-02T01:00:00Z'))).toMatch(/24 hours/);
  });

  it('sends a Messenger reply with the Send API', async () => {
    const seen: Seen[] = [];
    const c = ctx('facebook', fakeFetch([() => ({ message_id: 'mid.1' })], seen));
    const r = await facebook.replyDm?.(
      c,
      {
        id: 't',
        kind: 'dm',
        externalId: 'PSID',
        postExternalId: null,
        participantId: null,
        lastInboundAt: null,
      },
      'Hello',
    );
    expect(r?.externalId).toBe('mid.1');
    expect(seen[0]?.url).toBe('https://graph.test/v25.0/PAGE1/messages');
    expect(JSON.parse(seen[0]?.init?.body as string)).toEqual({
      recipient: { id: 'PSID' },
      messaging_type: 'RESPONSE',
      message: { text: 'Hello' },
    });
  });

  it('publishes to Instagram through a media container', async () => {
    const seen: Seen[] = [];
    const c = ctx(
      'instagram',
      fakeFetch(
        [
          () => ({ id: 'CONT' }),
          () => ({ status_code: 'FINISHED' }),
          () => ({ id: 'MEDIA' }),
          () => ({ permalink: 'https://instagram.com/p/x' }),
        ],
        seen,
      ),
    );
    const r = await instagram.publish?.(c, {
      caption: 'Hi',
      image: {
        bytes: new Uint8Array([1]),
        publicUrl: 'https://crm.test/api/v1/social/media/a.jpg',
      },
    });
    expect(r).toEqual({ externalId: 'MEDIA', url: 'https://instagram.com/p/x' });
    expect(seen.map((s) => s.url)).toEqual([
      'https://graph.test/v25.0/IG1/media',
      'https://graph.test/v25.0/CONT?fields=status_code,status',
      'https://graph.test/v25.0/IG1/media_publish',
      'https://graph.test/v25.0/MEDIA?fields=permalink',
    ]);
  });

  it('refuses Instagram posts without a public image address', async () => {
    const c = ctx('instagram', fakeFetch([], []));
    await expect(
      instagram.publish?.(c, {
        caption: 'Hi',
        image: { bytes: new Uint8Array([1]), publicUrl: null },
      }),
    ).rejects.toThrow(/PUBLIC_API_URL/);
  });

  it('turns Meta errors into a readable reason and flags expired tokens', async () => {
    const f = (() =>
      Promise.resolve(
        new Response(JSON.stringify({ error: { message: 'Session expired', code: 190 } }), {
          status: 400,
        }),
      )) as typeof fetch;
    const err = await facebook
      .replyComment?.(
        ctx('facebook', f),
        {
          id: 't',
          kind: 'comment',
          externalId: 'C1',
          postExternalId: null,
          participantId: null,
          lastInboundAt: null,
        },
        null,
        'x',
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SocialApiError);
    expect((err as SocialApiError).authExpired).toBe(true);
    expect((err as SocialApiError).message).toMatch(/Session expired/);
  });
});

describe('X adapter', () => {
  it('reads mentions and DMs into threads and remembers where it got to', async () => {
    const seen: Seen[] = [];
    const f = fakeFetch(
      [
        () => ({
          data: [
            {
              id: 't5',
              text: '@biz price?',
              author_id: '7',
              conversation_id: 'c1',
              created_at: '2026-12-01T10:00:00Z',
            },
          ],
          includes: { users: [{ id: '7', name: 'Omar', username: 'omar' }] },
          meta: { newest_id: 't5' },
        }),
        () => ({
          data: [
            {
              id: 'd2',
              text: 'Thanks',
              sender_id: '42',
              dm_conversation_id: '7-42',
              created_at: '2026-12-01T10:05:00Z',
            },
            {
              id: 'd1',
              text: 'Hi',
              sender_id: '7',
              dm_conversation_id: '7-42',
              created_at: '2026-12-01T10:01:00Z',
            },
          ],
          includes: { users: [{ id: '7', name: 'Omar', username: 'omar' }] },
        }),
      ],
      seen,
    );
    const r = await x.poll?.(ctx('x', f));
    expect(r?.events.map((e) => [e.kind, e.threadExternalId, e.direction])).toEqual([
      ['comment', 'c1:7', 'inbound'],
      ['dm', '7', 'outbound'],
      ['dm', '7', 'inbound'],
    ]);
    expect(r?.state).toEqual({ sinceId: 't5', lastDmId: 'd2' });
    expect(seen[0]?.url).toContain('/2/users/42/mentions');
  });
});

describe('AI drafts', () => {
  it('asks for one caption per platform within its limit', () => {
    const { user } = draftPrompt(aiDefaults(), 'Restaurant for sale', ['instagram', 'x']);
    expect(user).toContain('"x" (X (Twitter)): at most 280 characters');
    expect(user).toContain('"instagram" (Instagram): at most 2200 characters');
  });

  it('reads a fenced JSON answer and trims captions to the platform limit', () => {
    const d = parseDraft(
      '```json\n{"imagePrompt":"An office","captions":{"x":"' +
        'a'.repeat(400) +
        '","instagram":"Hi"}}\n```',
      ['x', 'instagram'],
    );
    expect(d.imagePrompt).toBe('An office');
    expect(d.captions.x?.length).toBe(280);
    expect(d.captions.instagram).toBe('Hi');
  });

  it('refuses an answer that is not a draft', () => {
    expect(() => parseDraft('Sorry, I cannot help', ['x'])).toThrow(SocialApiError);
  });

  it('asks gpt-image-2 for the platform shape in steps of 16, older models for a fixed size', () => {
    expect(generationSize('gpt-image-2', 1080, 1350)).toBe('1088x1344');
    expect(generationSize('gpt-image-2', 1600, 900)).toBe('1600x896');
    expect(generationSize('gpt-image-1.5', 1080, 1920)).toBe('1024x1536');
    expect(generationSize('gpt-image-1.5', 1600, 900)).toBe('1536x1024');
    expect(generationSize('gpt-image-1.5', 1200, 1200)).toBe('1024x1024');
  });

  it('cuts an image to exactly the platform size as JPEG', async () => {
    const src = await sharp({
      create: { width: 1024, height: 1536, channels: 3, background: '#336699' },
    })
      .png()
      .toBuffer();
    const out = await cutImage(new Uint8Array(src), 1080, 1350);
    const meta = await sharp(out).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 1080, 1350]);
  });
});

describe('OAuth', () => {
  it('adds PKCE for X and offline access for Google', () => {
    const xUrl = new URL(authorizeUrl('x', 'cid', 'https://crm.test/cb', 'S', 'CH'));
    expect(xUrl.searchParams.get('code_challenge')).toBe('CH');
    expect(xUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(xUrl.searchParams.get('scope')).toContain('offline.access');
    const g = new URL(authorizeUrl('youtube', 'cid', 'https://crm.test/cb', 'S', null));
    expect(g.searchParams.get('access_type')).toBe('offline');
    expect(g.searchParams.get('code_challenge')).toBeNull();
  });

  it('reads the error shapes platforms send', () => {
    expect(errorText({ error: 'invalid_grant', error_description: 'Code expired' })).toBe(
      'invalid_grant: Code expired',
    );
    expect(errorText({ errors: [{ message: 'Too many requests' }] })).toBe('Too many requests');
    expect(errorText({ detail: 'Unauthorized' })).toBe('Unauthorized');
  });
});
