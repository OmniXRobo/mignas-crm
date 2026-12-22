import {
  bufferLimits,
  protectedLimits,
  socialBufferLimitsSchema,
  usageLevel,
  xPostProblems,
  xWeightedLength,
  zonedTimeToUtc,
} from '@flydesk/shared';
import { describe, expect, it } from 'vitest';
import { BufferClient, BufferError, parseRateLimit, scrub } from './buffer/client.js';
import {
  backoffMs,
  contentHash,
  dayBounds,
  mapBufferStatus,
  mayRequest,
  nextCheckAt,
  readyToSubmit,
  shareMode,
  spamReason,
  windowUsage,
} from './buffer/rules.js';

/**
 * X through Buffer (ADR 0070): the GraphQL client against a recorded fetch (no request leaves the
 * test), and the queue's rules. The shapes follow developers.buffer.com (read 2026-12-21).
 */
type Seen = { url: string; init: RequestInit | undefined };
const KEY = 'buffer-test-key-0123456789abcdef';

function reply(seen: Seen[], answers: (() => Response)[]): typeof fetch {
  return ((url: string, init?: RequestInit) => {
    seen.push({ url, init });
    const next = answers.shift();
    if (!next) throw new Error('no more answers');
    return Promise.resolve(next());
  }) as typeof fetch;
}
const json =
  (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
const sent = (s: Seen | undefined) =>
  JSON.parse(typeof s?.init?.body === 'string' ? s.init.body : '{}') as {
    query: string;
    variables: Record<string, unknown>;
  };
const header = (s: Seen | undefined, name: string) =>
  (s?.init?.headers as Record<string, string> | undefined)?.[name];

describe('Buffer GraphQL client', () => {
  it('posts to api.buffer.com with the bearer key and records each request without the key', async () => {
    const seen: Seen[] = [];
    const log: unknown[] = [];
    const c = new BufferClient({
      apiKey: KEY,
      fetch: reply(seen, [
        json({
          data: {
            account: {
              id: 'acc1',
              name: 'Mignas',
              email: null,
              organizations: [{ id: 'org1', name: 'Mignas LLC' }],
            },
          },
        }),
      ]),
      onRequest: (r) => {
        log.push(r);
      },
    });
    const a = await c.account();
    expect(a.organizations).toEqual([{ id: 'org1', name: 'Mignas LLC' }]);
    expect(seen[0]?.url).toBe('https://api.buffer.com');
    expect(seen[0]?.init?.method).toBe('POST');
    expect(header(seen[0], 'Authorization')).toBe(`Bearer ${KEY}`);
    expect(header(seen[0], 'Content-Type')).toBe('application/json');
    expect(sent(seen[0]).query).toContain('account { id name email organizations { id name } }');
    expect(JSON.stringify(log)).not.toContain(KEY);
    expect(log).toMatchObject([{ operation: 'account', outcome: 'ok', httpStatus: 200 }]);
  });

  it('keeps user text in variables, never in the query', async () => {
    const seen: Seen[] = [];
    const c = new BufferClient({
      apiKey: KEY,
      fetch: reply(seen, [
        json({
          data: {
            createPost: {
              __typename: 'PostActionSuccess',
              post: { id: 'p1', status: 'scheduled', dueAt: '2026-12-22T05:00:00.000Z' },
            },
          },
        }),
      ]),
    });
    const evil = 'Hi" } mutation { deletePost(input:{id:"x"}) { __typename } } #';
    await c.createPost({
      channelId: 'ch1',
      text: evil,
      mode: 'customScheduled',
      dueAt: '2026-12-22T05:00:00.000Z',
      assets: [{ image: { id: 'asset1' } }],
    });
    const body = sent(seen[0]);
    expect(body.query).not.toContain('Hi"');
    expect(body.query).toContain('mutation CrmCreatePost($input: CreatePostInput!)');
    expect(body.variables).toEqual({
      input: {
        channelId: 'ch1',
        text: evil,
        schedulingType: 'automatic',
        mode: 'customScheduled',
        dueAt: '2026-12-22T05:00:00.000Z',
        assets: [{ image: { id: 'asset1' } }],
      },
    });
  });

  it('sends an X thread as metadata.twitter.thread with every post, the first included', async () => {
    const seen: Seen[] = [];
    const c = new BufferClient({
      apiKey: KEY,
      fetch: reply(seen, [
        json({
          data: {
            createPost: { __typename: 'PostActionSuccess', post: { id: 'p2', status: 'sent' } },
          },
        }),
      ]),
    });
    await c.createPost({
      channelId: 'ch1',
      text: 'One',
      mode: 'shareNow',
      thread: ['One', 'Two', 'Three'],
    });
    expect(sent(seen[0]).variables.input).toEqual({
      channelId: 'ch1',
      text: 'One',
      schedulingType: 'automatic',
      mode: 'shareNow',
      metadata: { twitter: { thread: [{ text: 'One' }, { text: 'Two' }, { text: 'Three' }] } },
    });
  });

  it('puts the photos of a thread on its first post, where X takes them from', async () => {
    const seen: Seen[] = [];
    const c = new BufferClient({
      apiKey: KEY,
      fetch: reply(seen, [
        json({
          data: {
            createPost: { __typename: 'PostActionSuccess', post: { id: 'p3', status: 'sent' } },
          },
        }),
      ]),
    });
    await c.createPost({
      channelId: 'ch1',
      text: 'One',
      mode: 'shareNow',
      assets: [{ image: { id: 'img1' } }],
      thread: ['One', 'Two'],
    });
    expect(sent(seen[0]).variables.input).toMatchObject({
      assets: [{ image: { id: 'img1' } }],
      metadata: {
        twitter: {
          thread: [{ text: 'One', assets: [{ image: { id: 'img1' } }] }, { text: 'Two' }],
        },
      },
    });
  });

  it('sends TikTok and Pinterest details as their own metadata', async () => {
    const seen: Seen[] = [];
    const ok = json({
      data: { createPost: { __typename: 'PostActionSuccess', post: { id: 'p4', status: 'sent' } } },
    });
    const c = new BufferClient({ apiKey: KEY, fetch: reply(seen, [ok, ok]) });
    const base = { channelId: 'ch', text: 'T', mode: 'shareNow' as const };
    await c.createPost({ ...base, tiktok: { title: 'Bakery', isAiGenerated: true } });
    await c.createPost({ ...base, pinterest: { boardServiceId: 'b1', url: 'https://a.test' } });
    expect(seen.map((s) => (sent(s).variables.input as { metadata: unknown }).metadata)).toEqual([
      { tiktok: { title: 'Bakery', isAiGenerated: true } },
      { pinterest: { boardServiceId: 'b1', url: 'https://a.test' } },
    ]);
  });

  it("reads a Pinterest channel's boards by Pinterest's id", async () => {
    const seen: Seen[] = [];
    const c = new BufferClient({
      apiKey: KEY,
      fetch: reply(seen, [
        json({
          data: {
            channel: { id: 'c', metadata: { boards: [{ serviceId: 'b1', name: 'Shops' }] } },
          },
        }),
        json({ data: { channel: { id: 'c', metadata: null } } }),
      ]),
    });
    expect(await c.boards('c')).toEqual([{ id: 'b1', name: 'Shops' }]);
    expect(sent(seen[0]).query).toContain('... on PinterestMetadata { boards { serviceId name } }');
    expect(await c.boards('c')).toEqual([]);
  });

  it('treats GraphQL errors and error unions sent with HTTP 200 as errors', async () => {
    const seen: Seen[] = [];
    const c = new BufferClient({
      apiKey: KEY,
      fetch: reply(seen, [
        json({
          data: null,
          errors: [{ message: 'Channel not found', extensions: { code: 'NOT_FOUND' } }],
        }),
        json({
          data: { createPost: { __typename: 'InvalidInputError', message: 'Text is too long' } },
        }),
        json({
          data: {
            createPost: {
              __typename: 'LimitReachedError',
              message: 'You have reached the limit of scheduled posts',
              usageLimit: { resetsAt: '2026-12-22T00:00:00.000Z' },
            },
          },
        }),
      ]),
    });
    await expect(c.channels('org1')).rejects.toMatchObject({
      kind: 'not_found',
      code: 'NOT_FOUND',
    });
    await expect(
      c.createPost({ channelId: 'c', text: 't', mode: 'shareNow' }),
    ).rejects.toMatchObject({
      kind: 'invalid_input',
      message: 'Text is too long',
    });
    const e = await c
      .createPost({ channelId: 'c', text: 't', mode: 'shareNow' })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(BufferError);
    expect((e as BufferError).kind).toBe('limit_reached');
    expect((e as BufferError).resetsAt?.toISOString()).toBe('2026-12-22T00:00:00.000Z');
  });

  it('reads 429 Retry-After and the RATE_LIMIT_EXCEEDED code, and refuses bad keys', async () => {
    const seen: Seen[] = [];
    const c = new BufferClient({
      apiKey: KEY,
      fetch: reply(seen, [
        json(
          {
            errors: [
              {
                message: 'Too many requests',
                extensions: { code: 'RATE_LIMIT_EXCEEDED', window: '24h' },
              },
            ],
          },
          429,
          { 'retry-after': '120' },
        ),
        json({ errors: [{ message: 'Unauthorized', extensions: { code: 'UNAUTHORIZED' } }] }),
        json({ errors: [{ message: 'boom' }] }, 502),
      ]),
    });
    const r = (await c.account().catch((x: unknown) => x)) as BufferError;
    expect(r.kind).toBe('rate_limited');
    expect(r.retryAfterSeconds).toBe(120);
    expect(r.message).toContain('24h');
    expect(r.ambiguous).toBe(false);
    await expect(c.account()).rejects.toMatchObject({ kind: 'unauthorized' });
    const s = (await c.account().catch((x: unknown) => x)) as BufferError;
    expect(s.kind).toBe('unexpected');
    expect(s.ambiguous).toBe(true);
  });

  it('calls a lost answer ambiguous, so a create is reconciled before it is retried', async () => {
    const c = new BufferClient({
      apiKey: KEY,
      fetch: () => Promise.reject(new TypeError('socket hang up')),
    });
    const e = (await c
      .createPost({ channelId: 'c', text: 't', mode: 'shareNow' })
      .catch((x: unknown) => x)) as BufferError;
    expect(e.kind).toBe('network');
    expect(e.ambiguous).toBe(true);
  });

  it('checks up to 25 posts in one request with aliased fields', async () => {
    const seen: Seen[] = [];
    const c = new BufferClient({
      apiKey: KEY,
      fetch: reply(seen, [
        json({
          data: {
            p0: { id: 'a', status: 'sent', externalLink: 'https://x.com/m/status/1' },
            p1: null,
          },
        }),
      ]),
    });
    const m = await c.postsById(['a', 'b']);
    expect(m.get('a')?.status).toBe('sent');
    expect(m.get('b')).toBeNull();
    const body = sent(seen[0]);
    expect(body.query).toContain('query CrmPostStatus($id0: PostId!, $id1: PostId!)');
    expect(body.query).toContain('p1: post(input: { id: $id1 })');
    expect(body.variables).toEqual({ id0: 'a', id1: 'b' });
  });

  it('uploads files to the tus service with the organization in Upload-Metadata', async () => {
    const seen: Seen[] = [];
    const c = new BufferClient({
      apiKey: KEY,
      fetch: reply(seen, [json({ id: 'asset9', status: 'ready', mimeType: 'image/jpeg' }, 201)]),
    });
    const bytes = new Uint8Array([1, 2, 3]);
    expect(await c.upload(bytes, 'post.jpg', 'org1')).toEqual({ id: 'asset9', status: 'ready' });
    expect(seen[0]?.url).toBe('https://uploads.buffer.com/uploads');
    expect(header(seen[0], 'Tus-Resumable')).toBe('1.0.0');
    expect(header(seen[0], 'Upload-Length')).toBe('3');
    expect(header(seen[0], 'Upload-Metadata')).toBe(
      `filename ${Buffer.from('post.jpg').toString('base64')},organizationId ${Buffer.from('org1').toString('base64')}`,
    );
    expect(seen[0]?.init?.body).toBe(bytes);
  });

  it('parses RateLimit headers per window and scrubs keys from messages', () => {
    const w = parseRateLimit(
      '"15m";r=149;t=800, "24h";r=590;t=80000, "30d";r=2990;t=2000000',
      '"15m";q=150;w=900, "24h";q=600;w=86400, "30d";q=3000;w=2592000;pk=:abc:',
    );
    expect(w['15m']).toEqual({ remaining: 149, resetSeconds: 800, quota: 150 });
    expect(w['30d']?.quota).toBe(3000);
    expect(scrub(`failed with Bearer ${KEY} and ${KEY}`, KEY)).toBe(
      'failed with Bearer [key] and [key]',
    );
  });
});

describe('Buffer queue rules', () => {
  const limits = bufferLimits({});

  it('defaults to the Buffer Free plan and five X posts a day, and protection caps raises', () => {
    expect(limits).toMatchObject({
      requestsPer15m: 150,
      requestsPer24h: 600,
      requestsPerChannel30d: 1000,
      requestsCap30d: 3000,
      pendingPerChannel: 10,
      postsPerDay: 5,
    });
    const raised = socialBufferLimitsSchema.parse({
      pendingPerChannel: 100,
      requestsPer24h: 5000,
      postsPerDay: 8,
    });
    expect(protectedLimits(raised, true)).toMatchObject({
      pendingPerChannel: 10,
      requestsPer24h: 600,
      postsPerDay: 8,
    });
    expect(protectedLimits(raised, false)).toMatchObject({
      pendingPerChannel: 100,
      requestsPer24h: 5000,
    });
  });

  it('converts a Dubai time to UTC for customScheduled', () => {
    const dubai = zonedTimeToUtc(2026, 12, 22, 9, 0, 'Asia/Dubai');
    expect(dubai.toISOString()).toBe('2026-12-22T05:00:00.000Z');
    const now = new Date('2026-12-22T04:00:00.000Z');
    expect(shareMode('exact', dubai, now)).toEqual({
      mode: 'customScheduled',
      dueAt: '2026-12-22T05:00:00.000Z',
    });
    // Due (or within a minute): shared now.
    expect(shareMode('exact', dubai, new Date('2026-12-22T04:59:30.000Z'))).toEqual({
      mode: 'shareNow',
      dueAt: null,
    });
    expect(shareMode('queue', dubai, now).mode).toBe('addToQueue');
    expect(shareMode('next', dubai, now).mode).toBe('shareNext');
    // A Dubai day runs 20:00 UTC to 20:00 UTC.
    expect(dayBounds(new Date('2026-12-22T21:00:00.000Z'), 'Asia/Dubai')).toEqual({
      start: new Date('2026-12-22T20:00:00.000Z'),
      end: new Date('2026-12-23T20:00:00.000Z'),
    });
  });

  it('hands exact-time posts over within the lookahead, queue posts only when due', () => {
    const now = new Date('2026-12-22T04:00:00.000Z');
    expect(readyToSubmit('exact', new Date('2026-12-22T04:59:00.000Z'), now, limits)).toBe(true);
    expect(readyToSubmit('exact', new Date('2026-12-22T05:01:00.000Z'), now, limits)).toBe(false);
    expect(readyToSubmit('queue', new Date('2026-12-22T04:30:00.000Z'), now, limits)).toBe(false);
    expect(readyToSubmit('queue', now, now, limits)).toBe(true);
  });

  it('keeps a reserve for status checks and warns at 70, 85 and 95 %', () => {
    const now = new Date('2026-12-22T04:00:00.000Z');
    const usage = (used30d: number) =>
      windowUsage({ '15m': 0, '24h': 0, '30d': used30d }, limits, 1, {}, now);
    expect(usage(0).find((w) => w.window === '30d')).toMatchObject({
      limit: 1000,
      remaining: 1000,
      level: 'ok',
    });
    expect(usageLevel(70)).toBe('notice');
    expect(usageLevel(85)).toBe('warning');
    expect(usageLevel(95)).toBe('critical');
    // 10 % of 1,000 is kept: sending stops at 899 used, status checks carry on.
    expect(mayRequest(usage(880), limits, 'submit').ok).toBe(true);
    expect(mayRequest(usage(900), limits, 'submit').ok).toBe(false);
    expect(mayRequest(usage(900), limits, 'essential').ok).toBe(true);
    expect(mayRequest(usage(999), limits, 'essential').ok).toBe(false);
    // Optional reads stop at 85 %.
    expect(mayRequest(usage(840), limits, 'optional').ok).toBe(true);
    expect(mayRequest(usage(850), limits, 'optional').ok).toBe(false);
    // Three channels triple the month, up to the 3,000 cap.
    const four = windowUsage({ '15m': 0, '24h': 0, '30d': 0 }, limits, 4, {}, now);
    expect(four.find((w) => w.window === '30d')?.limit).toBe(3000);
  });

  it('prefers what Buffer reports as left while that report is current', () => {
    const now = new Date('2026-12-22T04:00:00.000Z');
    const provider = {
      windows: { '24h': { remaining: 10, resetAt: '2026-12-22T10:00:00.000Z', quota: 600 } },
    };
    const w = windowUsage({ '15m': 0, '24h': 5, '30d': 5 }, limits, 1, provider, now);
    expect(w.find((x) => x.window === '24h')).toMatchObject({
      remaining: 10,
      providerRemaining: 10,
      percent: 98,
      level: 'critical',
    });
    const stale = windowUsage(
      { '15m': 0, '24h': 5, '30d': 5 },
      limits,
      1,
      provider,
      new Date('2026-12-22T11:00:00.000Z'),
    );
    expect(stale.find((x) => x.window === '24h')?.remaining).toBe(595);
  });

  it('checks Buffer rarely: right after a post’s time, then slower and slower', () => {
    const now = new Date('2026-12-22T04:00:00.000Z');
    const later = new Date('2026-12-22T06:00:00.000Z');
    expect(nextCheckAt(later, now, 0, false).toISOString()).toBe('2026-12-22T06:02:00.000Z');
    expect(nextCheckAt(now, now, 0, false).getTime() - now.getTime()).toBe(2 * 60_000);
    expect(nextCheckAt(now, now, 3, false).getTime() - now.getTime()).toBe(30 * 60_000);
    expect(nextCheckAt(now, now, 3, true).getTime() - now.getTime()).toBe(90 * 60_000);
    expect(backoffMs(1, () => 0)).toBe(2 * 60_000);
    expect(backoffMs(3, () => 0)).toBe(8 * 60_000);
    expect(backoffMs(10, () => 0)).toBe(60 * 60_000);
  });

  it('maps Buffer statuses, hashes content and spots spam-like posts', () => {
    expect(mapBufferStatus('sent')).toBe('published');
    expect(mapBufferStatus('error')).toBe('failed');
    expect(mapBufferStatus('scheduled')).toBe('pending');
    expect(mapBufferStatus('sending')).toBe('pending');
    expect(mapBufferStatus('draft')).toBe('review');
    expect(contentHash('Hello  Dubai', [], ['a.jpg'])).toBe(
      contentHash('hello dubai', [], ['a.jpg']),
    );
    expect(contentHash('Hello', [], ['a.jpg'])).not.toBe(contentHash('Hello', [], ['b.jpg']));
    expect(spamReason('#dubai #Dubai #DUBAI company setup')).toContain('repeated 3 times');
    expect(spamReason('Company setup in #Dubai')).toBeNull();
  });

  it('counts X characters the way X does and checks media', () => {
    expect(
      xWeightedLength(
        'Visit https://www.mignasllc.com/services/company-setup-in-dubai-mainland today',
      ),
    ).toBe('Visit '.length + 23 + ' today'.length);
    // Arabic counts once (X's light range runs to U+10FF); CJK counts twice.
    expect(xWeightedLength('مرحبا')).toBe(5);
    expect(xWeightedLength('日本')).toBe(4);
    expect(xPostProblems({ text: 'a'.repeat(281), thread: [], photos: 0, videos: 0 })[0]).toContain(
      '281',
    );
    expect(xPostProblems({ text: 'ok', thread: [], photos: 5, videos: 0 })).toEqual([
      'X allows at most 4 photos.',
    ]);
    expect(xPostProblems({ text: 'ok', thread: [], photos: 1, videos: 1 })).toEqual([
      'X does not mix photos and a video in one post.',
    ]);
    expect(
      xPostProblems({ text: 'ok', thread: ['b'.repeat(300)], photos: 0, videos: 0 })[0],
    ).toContain('Thread post 2');
    expect(
      xPostProblems({ text: 'ok #Dubai https://mignasllc.com', thread: [], photos: 4, videos: 0 }),
    ).toEqual([]);
  });
});
