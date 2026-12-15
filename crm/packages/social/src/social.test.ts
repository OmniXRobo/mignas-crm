import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { facebook, instagram } from './adapters/meta.js';
import type { AdapterContext } from './adapters/types.js';
import { x } from './adapters/x.js';
import {
  AiQuotaError,
  aiView,
  cutImage,
  draftPrompt,
  drawImage,
  generationSize,
  parseDraft,
  aiDefaults,
  readOwnPhoto,
  writeDraft,
} from './ai.js';
import { encryptField, parseKeyring } from '@flydesk/db';
import { socialAiSettingsSchema } from '@flydesk/shared';
import { isOwnPhotoKey, ownPhotoKey } from './posts.js';
import { AI_KEY_CONTEXT } from './types.js';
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
  it('never blocks Messenger replies itself; after 24 hours it says they go as human agent replies', () => {
    const thread = {
      id: 't',
      kind: 'dm',
      externalId: 'PSID',
      postExternalId: null,
      participantId: 'PSID',
      lastInboundAt: new Date('2026-12-01T00:00:00Z'),
    };
    expect('dmBlocked' in facebook).toBe(false);
    expect(facebook.dmNote?.(thread, new Date('2026-12-01T23:00:00Z'))).toBeNull();
    expect(facebook.dmNote?.(thread, new Date('2026-12-02T01:00:00Z'))).toBe('human_agent');
    expect(facebook.dmNote?.(thread, new Date('2026-12-08T01:00:00Z'))).toBe('human_agent_expired');
    expect(instagram.dmNote?.({ ...thread, lastInboundAt: null }, new Date())).toBe('not_written');
  });

  it('sends a reply after 24 hours with the HUMAN_AGENT tag and explains a refusal', async () => {
    const thread = {
      id: 't',
      kind: 'dm',
      externalId: 'PSID',
      postExternalId: null,
      participantId: 'PSID',
      lastInboundAt: new Date(Date.now() - 30 * 3_600_000),
    };
    const seen: Seen[] = [];
    const ok = ctx('facebook', fakeFetch([() => ({ message_id: 'mid.2' })], seen));
    await facebook.replyDm?.(ok, thread, 'Following up');
    expect(JSON.parse(seen[0]?.init?.body as string)).toEqual({
      recipient: { id: 'PSID' },
      messaging_type: 'MESSAGE_TAG',
      tag: 'HUMAN_AGENT',
      message: { text: 'Following up' },
    });
    const refused = ctx(
      'instagram',
      fakeFetch(
        [() => new SocialApiError('(#10) This message is sent outside of allowed window.')],
        [],
      ),
    );
    await expect(instagram.replyDm?.(refused, thread, 'Hi')).rejects.toThrow(
      /Meta refused this reply: .*outside of allowed window.*Human Agent permission/,
    );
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
        lastInboundAt: new Date(),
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

describe('Gemini (free tier)', () => {
  const keyring = parseKeyring(`1:${Buffer.alloc(32, 7).toString('base64')}`, 1);
  const GEMINI_KEY = 'AIzaSyTEST-gemini-key-1234567890';
  const settings = {
    ...aiDefaults(),
    textProvider: 'gemini' as const,
    textModel: 'gemini-3.8-flash',
    geminiKeyEnc: Buffer.from(encryptField(keyring, GEMINI_KEY, AI_KEY_CONTEXT('gemini'))).toString(
      'base64',
    ),
  };

  function answer(status: number, body: unknown, seen: Seen[]): typeof fetch {
    return ((url: string, init?: RequestInit) => {
      seen.push({ url, init });
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    }) as typeof fetch;
  }

  it('drafts captions with generateContent, sending the key only in its header', async () => {
    const seen: Seen[] = [];
    const f = answer(
      200,
      {
        candidates: [
          {
            content: {
              parts: [
                { text: 'thinking...', thought: true },
                {
                  text: '{"imagePrompt":"A cafe","captions":{"facebook":"Hi FB","instagram":"Hi IG"}}',
                },
              ],
            },
          },
        ],
      },
      seen,
    );
    const d = await writeDraft(f, keyring, settings, 'Cafe for sale', ['facebook', 'instagram']);
    expect(d.captions).toEqual({ facebook: 'Hi FB', instagram: 'Hi IG' });
    expect(seen[0]?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent',
    );
    const headers = seen[0]?.init?.headers as Record<string, string>;
    expect(headers['x-goog-api-key']).toBe(GEMINI_KEY);
    expect(seen[0]?.url).not.toContain(GEMINI_KEY);
    const body = JSON.parse(seen[0]?.init?.body as string) as Record<string, unknown>;
    expect(body.generationConfig).toEqual({ responseMimeType: 'application/json' });
  });

  it('says the daily free quota ran out, without trying anything else', async () => {
    const seen: Seen[] = [];
    const f = answer(
      429,
      {
        error: {
          code: 429,
          status: 'RESOURCE_EXHAUSTED',
          message: 'You exceeded your current quota.',
          details: [
            {
              '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
              violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }],
            },
          ],
        },
      },
      seen,
    );
    const e = await writeDraft(f, keyring, settings, 'Cafe', ['facebook']).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AiQuotaError);
    expect((e as AiQuotaError).daily).toBe(true);
    expect((e as AiQuotaError).message).toContain('Your draft is kept');
    expect((e as AiQuotaError).message).toContain('Nothing was sent to a paid service');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toContain('generativelanguage.googleapis.com');
  });

  it('treats a per-minute limit as worth trying again', async () => {
    const f = answer(
      429,
      {
        error: {
          status: 'RESOURCE_EXHAUSTED',
          details: [
            { violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] },
          ],
        },
      },
      [],
    );
    const e = await writeDraft(f, keyring, settings, 'Cafe', ['facebook']).catch((x: unknown) => x);
    expect((e as AiQuotaError).daily).toBe(false);
  });

  it('refuses models outside the free tier, in settings and when drafting', async () => {
    const base = { textModel: 'gemini-3.8-flash', imageModel: 'gpt-image-2' };
    expect(socialAiSettingsSchema.safeParse({ ...base, textProvider: 'gemini' }).success).toBe(
      true,
    );
    const paid = socialAiSettingsSchema.safeParse({
      ...base,
      textProvider: 'gemini',
      textModel: 'gemini-3.1-pro-preview',
    });
    expect(paid.success).toBe(false);
    expect(paid.error?.issues[0]?.path).toEqual(['textModel']);
    const seen: Seen[] = [];
    await expect(
      writeDraft(
        answer(200, {}, seen),
        keyring,
        { ...settings, textModel: 'gemini-3.1-pro-preview' },
        'Cafe',
        ['facebook'],
      ),
    ).rejects.toThrow('not a Gemini free-tier model');
    expect(seen).toHaveLength(0);
    expect(aiView({ ...settings, textModel: 'gemini-3.1-pro-preview' }).ready.text).toBe(false);
  });

  it('uses AI photos (paid) only when the admin turned them on', async () => {
    expect(aiView({ ...settings, openaiKeyEnc: 'x', imageProvider: 'none' }).ready).toEqual({
      text: true,
      image: false,
    });
    expect(aiView({ ...settings, openaiKeyEnc: 'x', imageProvider: 'openai' }).ready.image).toBe(
      true,
    );
    const seen: Seen[] = [];
    await expect(
      drawImage(answer(200, {}, seen), keyring, settings, 'a cafe', '1024x1024'),
    ).rejects.toThrow('AI photos are off');
    expect(seen).toHaveLength(0);
  });
});

describe('Own photos', () => {
  it('accepts JPEG, PNG and WebP pictures, turned upright, and nothing else', async () => {
    const png = await sharp({
      create: { width: 40, height: 20, channels: 3, background: '#aa3300' },
    })
      .png()
      .toBuffer();
    const out = await readOwnPhoto(new Uint8Array(png));
    expect((await sharp(out).metadata()).width).toBe(40);
    await expect(readOwnPhoto(new TextEncoder().encode('<svg></svg>'))).rejects.toThrow(
      SocialApiError,
    );
    await expect(readOwnPhoto(new TextEncoder().encode('%PDF-1.7 hello'))).rejects.toThrow(
      'not a picture',
    );
  });

  it('marks uploaded photos so the AI never replaces them', () => {
    const key = ownPhotoKey('org', 'post', 1080, 1350, '0190abcd');
    expect(key).toBe('social/org/post/own-1080x1350-0190abcd.jpg');
    expect(isOwnPhotoKey(key)).toBe(true);
    expect(isOwnPhotoKey('social/org/post/1080x1350-0.jpg')).toBe(false);
    expect(isOwnPhotoKey(null)).toBe(false);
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
