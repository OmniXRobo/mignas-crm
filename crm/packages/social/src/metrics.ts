import {
  DEFAULT_SOCIAL_TIME_ZONE,
  isMetricReason,
  type MetricReason,
  POST_METRICS,
  type PostMetric,
  supportsMetric,
  zonedParts,
} from '@flydesk/shared';
import type { AdapterContext } from './adapters/types.js';
import { BufferError, type BufferPostMetrics, MAX_POSTS_PER_CHECK } from './buffer/client.js';
import { allowance, bufferClient, decryptBufferKey } from './buffer/queue.js';
import { mayRequest } from './buffer/rules.js';
import { call, SocialApiError } from './http.js';
import { loadPublishingSettings } from './library.js';
import { accessToken, isLinkedInProfile } from './oauth.js';
import type { SocialDeps } from './types.js';

/**
 * The hourly read of the platforms' own figures (ADR 0074): views, reach and engagement of the
 * posts the CRM published, and each account's followers. Only what an official API answers is
 * stored. A figure it does not give stays null with the reason; an error keeps the last figures
 * and their time. Sources: docs/integrations/social-metrics.md.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Slightly under an hour, so a sweep every five minutes reads each account once an hour. */
const EVERY = 55 * 60_000;
/** Posts older than this keep their last figures. */
const KEEP_DAYS = 90;
const PER_ACCOUNT = 100;

export type PostFigures = Partial<Record<PostMetric, number>>;

export interface PostReading {
  figures: PostFigures;
  /** Why the others are missing, when it is not simply that the platform has no such figure. */
  missing: MetricReason;
  error?: string | null;
}

interface PostRef {
  targetId: string;
  externalId: string;
  postType: string | null;
}

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0
    ? Math.round(v)
    : typeof v === 'string' && /^\d+$/.test(v)
      ? Number(v)
      : undefined;

function put(out: PostFigures, key: PostMetric, v: unknown): void {
  const n = num(v);
  if (n !== undefined) out[key] = n;
}

/** Likes, comments, shares and saves together, of those the platform gave. */
function withEngagement(f: PostFigures): PostFigures {
  if (f.engagement !== undefined) return f;
  const parts = [f.likes, f.comments, f.shares, f.saves].filter((v) => v !== undefined);
  return parts.length ? { ...f, engagement: parts.reduce((a, b) => a + b, 0) } : f;
}

const isPermission = (e: SocialApiError): boolean => {
  const c = e.meta?.code ?? null;
  return c === 10 || c === 3 || (c !== null && c >= 200 && c <= 299) || e.status === 403;
};

/** Errors that would meet every other post too: stop reading this account now. */
function stopsAccount(e: SocialApiError): boolean {
  const c = e.meta?.code ?? null;
  return (
    e.authExpired ||
    e.status === 429 ||
    e.status === 0 ||
    e.status >= 500 ||
    (c !== null && [4, 17, 32, 613, 80001, 80002].includes(c))
  );
}

const auth = (ctx: AdapterContext) => ({ Authorization: `Bearer ${ctx.token}` });
const graph = (ctx: AdapterContext, path: string) =>
  `${ctx.deps.graphBase.replace(/\/$/, '')}/${ctx.deps.graphVersion}/${path}`;

interface Insights {
  data?: { name?: string; values?: { value?: unknown }[]; total_value?: { value?: unknown } }[];
}
const insight = (d: Insights, name: string): unknown => {
  const m = d.data?.find((x) => x.name === name);
  return m?.total_value?.value ?? m?.values?.at(-1)?.value;
};

interface Reader {
  followers(ctx: AdapterContext): Promise<number | null>;
  posts(ctx: AdapterContext, posts: PostRef[]): Promise<Map<string, PostReading>>;
}

/** One call a post; an error of one post does not stop the others. */
async function each(
  posts: PostRef[],
  read: (p: PostRef) => Promise<PostReading>,
): Promise<Map<string, PostReading>> {
  const out = new Map<string, PostReading>();
  for (const p of posts) {
    try {
      out.set(p.targetId, await read(p));
    } catch (e) {
      if (!(e instanceof SocialApiError) || stopsAccount(e)) {
        if (out.size && e instanceof SocialApiError) throw new PartialRead(e, out);
        throw e;
      }
      out.set(p.targetId, {
        figures: {},
        missing: isPermission(e) ? 'permission' : 'error',
        error: e.message,
      });
    }
  }
  return out;
}

/** The account stopped answering half way: what was read before is still kept. */
class PartialRead extends Error {
  constructor(
    readonly reason: SocialApiError,
    readonly read: Map<string, PostReading>,
  ) {
    super(reason.message);
  }
}

const count = (o: unknown): unknown =>
  (o as { summary?: { total_count?: unknown } } | undefined)?.summary?.total_count;

const facebook: Reader = {
  async followers(ctx) {
    const r = await call<{ followers_count?: unknown }>(
      ctx.fetch,
      'Meta',
      graph(ctx, `${ctx.account.externalId}?fields=followers_count`),
      { headers: auth(ctx) },
    );
    return num(r.data.followers_count) ?? null;
  },
  posts(ctx, posts) {
    return each(posts, async (p) => {
      if (p.postType === 'story') return { figures: {}, missing: 'not_supported' };
      const page = ctx.account.externalId;
      let id = p.externalId;
      // Videos and Reels come back with the video's id; insights belong to its Page post.
      if (!id.includes('_')) {
        const v = await call<{ post_id?: string }>(
          ctx.fetch,
          'Meta',
          graph(ctx, `${id}?fields=post_id`),
          { headers: auth(ctx) },
        );
        const post = v.data.post_id ?? id;
        id = post.includes('_') ? post : `${page}_${post}`;
      }
      const figures: PostFigures = {};
      const r = await call<Record<string, unknown>>(
        ctx.fetch,
        'Meta',
        graph(
          ctx,
          `${id}?fields=shares,reactions.limit(0).summary(total_count),comments.limit(0).summary(total_count)`,
        ),
        { headers: auth(ctx) },
      );
      put(figures, 'likes', count(r.data.reactions));
      put(figures, 'comments', count(r.data.comments));
      // Meta leaves `shares` out when there are none.
      put(figures, 'shares', (r.data.shares as { count?: unknown } | undefined)?.count ?? 0);
      try {
        const i = await call<Insights>(
          ctx.fetch,
          'Meta',
          graph(
            ctx,
            `${id}/insights?metric=post_media_view,post_total_media_view_unique&period=lifetime`,
          ),
          { headers: auth(ctx) },
        );
        put(figures, 'views', insight(i.data, 'post_media_view'));
        put(figures, 'reach', insight(i.data, 'post_total_media_view_unique'));
      } catch (e) {
        if (!(e instanceof SocialApiError) || stopsAccount(e)) throw e;
        return {
          figures: withEngagement(figures),
          missing: isPermission(e) ? 'permission' : 'error',
          error: e.message,
        };
      }
      return { figures: withEngagement(figures), missing: 'not_ready' };
    });
  },
};

const instagram: Reader = {
  async followers(ctx) {
    const r = await call<{ followers_count?: unknown }>(
      ctx.fetch,
      'Instagram',
      graph(ctx, `${ctx.account.externalId}?fields=followers_count`),
      { headers: auth(ctx) },
    );
    return num(r.data.followers_count) ?? null;
  },
  posts(ctx, posts) {
    return each(posts, async (p) => {
      const story = p.postType === 'story';
      const names = story
        ? 'views,reach,total_interactions,shares'
        : 'views,reach,total_interactions,likes,comments,saved,shares';
      const r = await call<Insights>(
        ctx.fetch,
        'Instagram',
        graph(ctx, `${p.externalId}/insights?metric=${names}`),
        { headers: auth(ctx) },
      );
      const figures: PostFigures = {};
      put(figures, 'views', insight(r.data, 'views'));
      put(figures, 'reach', insight(r.data, 'reach'));
      put(figures, 'engagement', insight(r.data, 'total_interactions'));
      put(figures, 'likes', insight(r.data, 'likes'));
      put(figures, 'comments', insight(r.data, 'comments'));
      put(figures, 'saves', insight(r.data, 'saved'));
      put(figures, 'shares', insight(r.data, 'shares'));
      return { figures: withEngagement(figures), missing: 'not_ready' };
    });
  },
};

const LINKEDIN = 'https://api.linkedin.com/rest';
const liHeaders = (ctx: AdapterContext) => ({
  Authorization: `Bearer ${ctx.token}`,
  'LinkedIn-Version': ctx.deps.linkedinVersion,
  'X-Restli-Protocol-Version': '2.0.0',
});

interface LiStats {
  elements?: {
    share?: string;
    ugcPost?: string;
    totalShareStatistics?: Record<string, unknown>;
  }[];
}

const linkedin: Reader = {
  async followers(ctx) {
    const urn = encodeURIComponent(`urn:li:organization:${ctx.account.externalId}`);
    const r = await call<{ firstDegreeSize?: unknown }>(
      ctx.fetch,
      'LinkedIn',
      `${LINKEDIN}/networkSizes/${urn}?edgeType=COMPANY_FOLLOWED_BY_MEMBER`,
      { headers: liHeaders(ctx) },
    );
    return num(r.data.firstDegreeSize) ?? null;
  },
  async posts(ctx, posts) {
    const org = encodeURIComponent(`urn:li:organization:${ctx.account.externalId}`);
    const out = new Map<string, PostReading>();
    for (const [kind, param] of [
      ['share', 'shares'],
      ['ugcPost', 'ugcPosts'],
    ] as const) {
      const mine = posts.filter((p) => p.externalId.startsWith(`urn:li:${kind}:`));
      for (let i = 0; i < mine.length; i += 20) {
        const batch = mine.slice(i, i + 20);
        const list = batch.map((p) => encodeURIComponent(p.externalId)).join(',');
        const r = await call<LiStats>(
          ctx.fetch,
          'LinkedIn',
          `${LINKEDIN}/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${org}&${param}=List(${list})`,
          { headers: liHeaders(ctx) },
        );
        if (!Array.isArray(r.data.elements))
          throw new SocialApiError('LinkedIn sent no statistics.');
        const by = new Map(r.data.elements.map((e) => [e[kind], e.totalShareStatistics ?? {}]));
        for (const p of batch) {
          // LinkedIn leaves out posts nobody saw or acted on: "assumed to have 0" (its docs).
          const s = by.get(p.externalId);
          const zero = s === undefined ? 0 : undefined;
          const figures: PostFigures = {};
          put(figures, 'views', s?.impressionCount ?? zero);
          put(figures, 'reach', s?.uniqueImpressionsCount ?? zero);
          put(figures, 'likes', s?.likeCount ?? zero);
          put(figures, 'comments', s?.commentCount ?? zero);
          put(figures, 'shares', s?.shareCount ?? zero);
          put(figures, 'clicks', s?.clickCount ?? zero);
          out.set(p.targetId, { figures: withEngagement(figures), missing: 'not_ready' });
        }
      }
    }
    return out;
  },
};

const x: Reader = {
  async followers(ctx) {
    const r = await call<{ data?: { public_metrics?: { followers_count?: unknown } } }>(
      ctx.fetch,
      'X',
      'https://api.x.com/2/users/me?user.fields=public_metrics',
      { headers: auth(ctx) },
    );
    return num(r.data.data?.public_metrics?.followers_count) ?? null;
  },
  async posts(ctx, posts) {
    const r = await call<{ data?: { id: string; public_metrics?: Record<string, unknown> }[] }>(
      ctx.fetch,
      'X',
      `https://api.x.com/2/tweets?ids=${posts.map((p) => encodeURIComponent(p.externalId)).join(',')}&tweet.fields=public_metrics`,
      { headers: auth(ctx) },
    );
    const by = new Map((r.data.data ?? []).map((t) => [t.id, t.public_metrics ?? {}]));
    return new Map(
      posts.map((p) => {
        const m = by.get(p.externalId);
        if (!m) return [p.targetId, gone('X')];
        const figures: PostFigures = {};
        put(figures, 'views', m.impression_count);
        put(figures, 'likes', m.like_count);
        put(figures, 'comments', m.reply_count);
        const shares = [num(m.retweet_count), num(m.quote_count)].filter((v) => v !== undefined);
        if (shares.length) figures.shares = shares.reduce((a, b) => a + b, 0);
        put(figures, 'saves', m.bookmark_count);
        return [p.targetId, { figures: withEngagement(figures), missing: 'not_ready' as const }];
      }),
    );
  },
};

const gone = (who: string): PostReading => ({
  figures: {},
  missing: 'error',
  error: `${who} no longer shows this post.`,
});

const youtube: Reader = {
  async followers(ctx) {
    const r = await call<{
      items?: { statistics?: { subscriberCount?: unknown; hiddenSubscriberCount?: boolean } }[];
    }>(
      ctx.fetch,
      'YouTube',
      `https://www.googleapis.com/youtube/v3/channels?part=statistics&id=${encodeURIComponent(ctx.account.externalId)}`,
      { headers: auth(ctx) },
    );
    const s = r.data.items?.[0]?.statistics;
    return s?.hiddenSubscriberCount ? null : (num(s?.subscriberCount) ?? null);
  },
  async posts(ctx, posts) {
    const out = new Map<string, PostReading>();
    for (let i = 0; i < posts.length; i += 50) {
      const batch = posts.slice(i, i + 50);
      const r = await call<{ items?: { id: string; statistics?: Record<string, unknown> }[] }>(
        ctx.fetch,
        'YouTube',
        `https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${batch.map((p) => encodeURIComponent(p.externalId)).join(',')}`,
        { headers: auth(ctx) },
      );
      const by = new Map((r.data.items ?? []).map((v) => [v.id, v.statistics ?? {}]));
      for (const p of batch) {
        const s = by.get(p.externalId);
        if (!s) {
          out.set(p.targetId, gone('YouTube'));
          continue;
        }
        const figures: PostFigures = {};
        put(figures, 'views', s.viewCount);
        put(figures, 'likes', s.likeCount);
        put(figures, 'comments', s.commentCount);
        out.set(p.targetId, { figures: withEngagement(figures), missing: 'not_ready' });
      }
    }
    return out;
  },
};

const READERS: Partial<Record<string, Reader>> = { facebook, instagram, linkedin, x, youtube };

/**
 * Buffer's metrics of one post. Buffer says a 0 can mean the network did not report the value, so
 * a 0 is not shown as a figure: it counts as not given yet.
 */
export function bufferFigures(m: BufferPostMetrics): PostReading {
  const got = new Map<string, number>();
  for (const x of m.metrics) {
    const n = num(x.value);
    if (n !== undefined && n > 0) got.set(x.type.toLowerCase(), n);
  }
  const figures: PostFigures = {};
  put(figures, 'views', got.get('views') ?? got.get('impressions'));
  put(figures, 'reach', got.get('reach'));
  put(figures, 'likes', got.get('reactions'));
  put(figures, 'comments', got.get('comments'));
  const shares = [got.get('shares'), got.get('reposts')].filter((v) => v !== undefined);
  if (shares.length) figures.shares = shares.reduce((a, b) => a + b, 0);
  put(figures, 'saves', got.get('saves'));
  put(figures, 'clicks', got.get('clicks'));
  return { figures: withEngagement(figures), missing: 'not_ready' };
}

type Account = Awaited<ReturnType<SocialDeps['prisma']['socialAccount']['findMany']>>[number];

/** Which published posts to read now: new ones every hour, older ones once a day. */
async function duePosts(deps: SocialDeps, a: Account, now: Date) {
  // X bills every post it returns, so its posts go to once a day after two days.
  const fresh = a.platform === 'x' && a.publishVia === 'direct' ? 2 * DAY : 30 * DAY;
  const rows = await deps.prisma.socialPostTarget.findMany({
    where: {
      accountId: a.id,
      status: 'published',
      externalId: { not: null },
      publishedAt: { gt: new Date(now.getTime() - KEEP_DAYS * DAY) },
      OR: [
        { metrics: null },
        { publishedAt: { gt: new Date(now.getTime() - fresh) } },
        { metrics: { triedAt: { lte: new Date(now.getTime() - DAY + 30 * 60_000) } } },
      ],
    },
    orderBy: { publishedAt: 'desc' },
    take: 2000,
    select: {
      id: true,
      externalId: true,
      postType: true,
      bufferJob: { select: { bufferPostId: true } },
      metrics: { select: { triedAt: true } },
    },
  });
  // Never read first, then the longest ago, so a busy account gets round to every post.
  const last = (r: (typeof rows)[number]) => r.metrics?.triedAt.getTime() ?? 0;
  return rows.sort((x, y) => last(x) - last(y)).slice(0, PER_ACCOUNT);
}

async function saveReading(
  deps: SocialDeps,
  a: Account,
  targetId: string,
  r: PostReading,
  now: Date,
): Promise<void> {
  const via = { buffer: a.publishVia === 'buffer', profile: isLinkedInProfile(a) };
  const answered = Object.keys(r.figures).length > 0 || !r.error;
  const reasonFor = (m: PostMetric): MetricReason =>
    supportsMetric(a.platform, m, via) ? r.missing : 'not_supported';
  const error = r.error?.slice(0, 500) ?? null;
  const before = await deps.prisma.socialPostMetric.findUnique({ where: { targetId } });
  // After an error the last figures stay; without one, a figure left out is not known any more.
  const value = (m: PostMetric): bigint | null => {
    const got = r.figures[m];
    return got !== undefined ? BigInt(got) : error ? (before?.[m] ?? null) : null;
  };
  const values = Object.fromEntries(POST_METRICS.map((m) => [m, value(m)])) as Record<
    PostMetric,
    bigint | null
  >;
  const data = {
    ...values,
    unavailable: Object.fromEntries(
      POST_METRICS.filter((m) => values[m] === null).map((m) => [m, reasonFor(m)]),
    ),
    triedAt: now,
    error,
    ...(answered ? { syncedAt: now } : {}),
  };
  await deps.prisma.socialPostMetric.upsert({
    where: { targetId },
    create: {
      targetId,
      organizationId: a.organizationId,
      accountId: a.id,
      platform: a.platform,
      ...data,
    },
    update: data,
  });
}

async function saveFollowers(
  deps: SocialDeps,
  a: Account,
  followers: number,
  timeZone: string,
  now: Date,
): Promise<void> {
  const p = zonedParts(now, timeZone);
  const day = new Date(Date.UTC(p.year, p.month - 1, p.day));
  await deps.prisma.socialAccountMetricDaily.upsert({
    where: { accountId_day: { accountId: a.id, day } },
    create: { accountId: a.id, day, organizationId: a.organizationId, followers, syncedAt: now },
    update: { followers, syncedAt: now },
  });
}

async function readThroughBuffer(
  deps: SocialDeps,
  a: Account,
  posts: Awaited<ReturnType<typeof duePosts>>,
  now: Date,
): Promise<Map<string, PostReading>> {
  const out = new Map<string, PostReading>();
  const mine = posts.filter((p) => p.bufferJob?.bufferPostId);
  const i = await deps.prisma.socialBufferIntegration.findUnique({
    where: { organizationId: a.organizationId },
  });
  if (!i?.enabled || !i.apiKeyEnc || i.status === 'invalid_key' || i.status === 'expired')
    throw new SocialApiError('Buffer is not connected.');
  if (i.blockedUntil && i.blockedUntil > now)
    throw new SocialApiError('Buffer asked us to slow down; the figures are read later.');
  const client = bufferClient(deps, a.organizationId, decryptBufferKey(deps.keyring, i.apiKeyEnc));
  for (let at = 0; at < mine.length; at += MAX_POSTS_PER_CHECK) {
    const batch = mine.slice(at, at + MAX_POSTS_PER_CHECK);
    const { limits, windows } = await allowance(deps.prisma, i, now);
    const may = mayRequest(windows, limits, 'optional');
    if (!may.ok) {
      const e = new SocialApiError(may.reason ?? 'Buffer’s allowance is nearly used.');
      if (out.size) throw new PartialRead(e, out);
      throw e;
    }
    const got = await client.metrics(batch.map((p) => p.bufferJob?.bufferPostId ?? ''));
    for (const p of batch) {
      const m = got.get(p.bufferJob?.bufferPostId ?? '');
      out.set(p.id, m ? bufferFigures(m) : gone('Buffer'));
    }
  }
  return out;
}

/** Reads one account's followers and its posts' figures, and keeps what was answered. */
export async function syncAccountMetrics(
  deps: SocialDeps,
  a: Account,
  timeZone: string,
  now = new Date(),
): Promise<{ posts: number; error: string | null }> {
  const buffer = a.publishVia === 'buffer';
  const problems: string[] = [];
  let answered = false;
  let saved = 0;
  const keep = async (read: Map<string, PostReading>) => {
    for (const [id, r] of read) {
      await saveReading(deps, a, id, r, now);
      saved++;
      if (r.error) problems.push(r.error);
      else answered = true;
    }
  };
  const failed = (e: unknown) => {
    if (e instanceof SocialApiError || e instanceof BufferError) problems.push(e.message);
    else throw e;
  };
  try {
    const due = await duePosts(deps, a, now);
    if (buffer) {
      if (due.length) await keep(await readThroughBuffer(deps, a, due, now));
      else answered = true;
    } else {
      const reader = READERS[a.platform];
      if (reader) {
        const parent = a.parentId
          ? await deps.prisma.socialAccount.findUnique({ where: { id: a.parentId } })
          : null;
        const ctx: AdapterContext = {
          deps,
          fetch: deps.fetch ?? fetch,
          account: a,
          parent,
          token: await accessToken(deps, a.id),
        };
        try {
          const n = await reader.followers(ctx);
          answered = true;
          if (n !== null) await saveFollowers(deps, a, n, timeZone, now);
        } catch (e) {
          failed(e);
        }
        const refs = due.map((p) => ({
          targetId: p.id,
          externalId: p.externalId ?? '',
          postType: p.postType,
        }));
        if (refs.length) await keep(await reader.posts(ctx, refs));
      }
    }
  } catch (e) {
    if (e instanceof PartialRead) {
      await keep(e.read);
      problems.push(e.reason.message);
    } else failed(e);
  }
  const error = problems[0]?.slice(0, 500) ?? null;
  await deps.prisma.socialAccount.update({
    where: { id: a.id },
    data: { metricsError: error, ...(answered ? { metricsSyncedAt: now } : {}) },
  });
  return { posts: saved, error };
}

/** Every connected account whose last read is an hour old. */
export async function sweepMetrics(
  deps: SocialDeps,
  now = new Date(),
): Promise<{ accounts: number; posts: number; errors: number }> {
  const result = { accounts: 0, posts: 0, errors: 0 };
  const accounts = await deps.prisma.socialAccount.findMany({
    where: {
      enabled: true,
      AND: [
        {
          OR: [
            { publishVia: 'buffer' },
            {
              platform: { in: ['facebook', 'instagram', 'linkedin', 'x', 'youtube'] },
              OR: [{ credentialsEnc: { not: null } }, { parentId: { not: null } }],
            },
          ],
        },
        {
          OR: [
            { metricsTriedAt: null },
            { metricsTriedAt: { lte: new Date(now.getTime() - EVERY) } },
          ],
        },
      ],
    },
    orderBy: { metricsTriedAt: { sort: 'asc', nulls: 'first' } },
  });
  const zones = new Map<string, string>();
  for (const a of accounts) {
    // LinkedIn gives no figures for personal profiles.
    if (isLinkedInProfile(a)) continue;
    const claim = await deps.prisma.socialAccount.updateMany({
      where: { id: a.id, metricsTriedAt: a.metricsTriedAt },
      data: { metricsTriedAt: now },
    });
    if (!claim.count) continue;
    let zone = zones.get(a.organizationId);
    if (!zone) {
      zone =
        (await loadPublishingSettings(deps.prisma, a.organizationId)).timeZone ||
        DEFAULT_SOCIAL_TIME_ZONE;
      zones.set(a.organizationId, zone);
    }
    const r = await syncAccountMetrics(deps, a, zone, now);
    result.accounts++;
    result.posts += r.posts;
    if (r.error) result.errors++;
  }
  return result;
}

/** The stored reasons, checked: anything unknown is dropped. */
export function storedReasons(v: unknown): Partial<Record<PostMetric, MetricReason>> {
  if (!v || typeof v !== 'object') return {};
  return Object.fromEntries(Object.entries(v).filter(([, r]) => isMetricReason(r)));
}
