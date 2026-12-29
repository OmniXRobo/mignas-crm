import { appendAudit, decryptField, encryptField, type Keyring, type Prisma } from '@flydesk/db';
import {
  BUFFER_PENDING_STATUSES,
  BUFFER_PLATFORM_LABEL,
  BUFFER_PLATFORMS,
  BUFFER_POST_LIMITS,
  BUFFER_SERVICES,
  type BufferBoard,
  bufferCaption,
  bufferLimits,
  type BufferPlatform,
  bufferPlatformOf,
  bufferPostProblems,
  bufferProviderOptionsSchema,
  type BufferJobStatus,
  type BufferMode,
  type SocialBufferLimits,
  type SocialBufferUsageView,
  protectedLimits,
  isBufferPlatform,
  usageLevel,
  X_MAX_PHOTOS,
  xThread,
} from '@flydesk/shared';
import { loadPublishingSettings } from '../library.js';
import { isOwnPhotoKey, settlePost } from '../posts.js';
import { targetTime } from '../slots.js';
import type { SocialDeps } from '../types.js';
import {
  BufferClient,
  BufferError,
  type BufferPost,
  type CreatePostInput,
  type BufferRateWindows,
  MAX_POSTS_PER_CHECK,
} from './client.js';
import {
  backoffMs,
  CONFIRM_DEADLINE_MS,
  contentHash,
  dayBounds,
  mapBufferStatus,
  mayRequest,
  nextCheckAt,
  nextWindowReset,
  readyToSubmit,
  shareMode,
  spamReason,
  type StoredProviderLimits,
  storeProviderLimits,
  WINDOW_MS,
  windowUsage,
} from './rules.js';

/**
 * The CRM's own queue for posts published through Buffer: X (ADR 0070), TikTok and Pinterest
 * (ADR 0071). Posts and recurring
 * schedules stay in the CRM's database; a post goes to Buffer only when it is nearly due, Buffer's
 * queue has room, the daily limit allows it and the API allowance has requests to spare. Every
 * state is a database row, so a restart or deployment picks up where it stopped, and a create
 * whose answer was lost is matched against Buffer's queue before it is sent again.
 *
 * Other platforms never come here, and nothing here ever falls back to X's own (paid) API, buys Buffer credits or changes a Buffer plan.
 */

export const BUFFER_KEY_CONTEXT = 'social_buffer.api_key';
export const MAX_SUBMIT_ATTEMPTS = 5;
const SUBMITS_PER_SWEEP = 5;
const CHANNEL_REFRESH_MS = 24 * 3_600_000;
const STUCK_MS = 10 * 60_000;
const REQUEST_LOG_DAYS = 45;

type Db = SocialDeps['prisma'];
type Integration = NonNullable<Awaited<ReturnType<Db['socialBufferIntegration']['findUnique']>>>;
type Job = NonNullable<Awaited<ReturnType<Db['socialBufferJob']['findUnique']>>>;

export function encryptBufferKey(keyring: Keyring, key: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(encryptField(keyring, key, BUFFER_KEY_CONTEXT));
}

export function decryptBufferKey(keyring: Keyring, blob: Uint8Array): string {
  return decryptField(keyring, blob, BUFFER_KEY_CONTEXT);
}

export function integrationLimits(
  i: Pick<Integration, 'limits' | 'freePlanProtection'>,
): SocialBufferLimits {
  return protectedLimits(bufferLimits(i.limits), i.freePlanProtection);
}

/** A client that records every request and Buffer's reported limits for this business. */
export function bufferClient(
  deps: Pick<SocialDeps, 'prisma' | 'fetch' | 'bufferApiUrl' | 'bufferUploadsUrl'>,
  organizationId: string,
  apiKey: string,
  jobId: string | null = null,
  /** Testing a key that is not saved yet: Buffer's limits are not stored against the business. */
  saveLimits = true,
): BufferClient {
  return new BufferClient({
    apiKey,
    fetch: deps.fetch,
    apiUrl: deps.bufferApiUrl,
    uploadsUrl: deps.bufferUploadsUrl,
    onRequest: async (r) => {
      await deps.prisma.socialBufferRequest.create({
        data: {
          organizationId,
          operation: r.operation,
          essential: r.essential,
          outcome: r.outcome,
          httpStatus: r.httpStatus,
          durationMs: r.durationMs,
          error: r.error,
          jobId,
        },
      });
    },
    onLimits: saveLimits
      ? async (w: BufferRateWindows) => {
          await deps.prisma.socialBufferIntegration.updateMany({
            where: { organizationId },
            data: {
              providerLimits: storeProviderLimits(w, new Date()) as Prisma.InputJsonObject,
            },
          });
        }
      : undefined,
  });
}

/** Requests in each window, from the CRM's own log. */
async function usedRequests(db: Db, organizationId: string, now: Date) {
  const since = (ms: number) => new Date(now.getTime() - ms);
  const [a, b, c] = await Promise.all([
    db.socialBufferRequest.count({
      where: { organizationId, createdAt: { gt: since(WINDOW_MS['15m']) } },
    }),
    db.socialBufferRequest.count({
      where: { organizationId, createdAt: { gt: since(WINDOW_MS['24h']) } },
    }),
    db.socialBufferRequest.count({
      where: { organizationId, createdAt: { gt: since(WINDOW_MS['30d']) } },
    }),
  ]);
  return { '15m': a, '24h': b, '30d': c };
}

/** Channels Buffer counts for the 30-day allowance (connected ones of the organization). */
async function connectedChannels(db: Db, organizationId: string): Promise<number> {
  return db.socialBufferChannel.count({ where: { organizationId, isDisconnected: false } });
}

export async function allowance(db: Db, i: Integration, now: Date) {
  const limits = integrationLimits(i);
  const windows = windowUsage(
    await usedRequests(db, i.organizationId, now),
    limits,
    await connectedChannels(db, i.organizationId),
    (i.providerLimits ?? {}) as StoredProviderLimits,
    now,
  );
  return { limits, windows };
}

/** The usage dashboard (Settings and the Buffer queue screen). */
export async function bufferUsage(
  db: Db,
  i: Integration | null,
  organizationId: string,
  now = new Date(),
): Promise<SocialBufferUsageView> {
  const settings = await loadPublishingSettings(db, organizationId);
  const today = dayBounds(now, settings.timeZone);
  const monthStart = (() => {
    const d = dayBounds(
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 12)),
      settings.timeZone,
    );
    return d.start;
  })();
  const { windows, limits } = i
    ? await allowance(db, i, now)
    : { windows: [], limits: bufferLimits({}) };
  const level = windows.reduce((acc, w) => (w.percent > acc ? w.percent : acc), 0);
  const [waiting, scheduled, delayed, review, publishedToday, publishedMonth, failed30d, next] =
    await Promise.all([
      db.socialBufferJob.count({
        where: {
          organizationId,
          status: { in: ['waiting_for_buffer', 'rate_limited', 'paused', 'connection_expired'] },
        },
      }),
      db.socialBufferJob.count({
        where: { organizationId, status: { in: [...BUFFER_PENDING_STATUSES] } },
      }),
      db.socialBufferJob.count({
        where: {
          organizationId,
          delayed: true,
          status: { notIn: ['published', 'failed', 'cancelled'] },
        },
      }),
      db.socialBufferJob.count({ where: { organizationId, status: 'requires_review' } }),
      db.socialBufferJob.count({
        where: {
          organizationId,
          status: 'published',
          publishedAt: { gte: today.start, lt: today.end },
        },
      }),
      db.socialBufferJob.count({
        where: { organizationId, status: 'published', publishedAt: { gte: monthStart } },
      }),
      db.socialBufferJob.count({
        where: {
          organizationId,
          status: 'failed',
          updatedAt: { gt: new Date(now.getTime() - WINDOW_MS['30d']) },
        },
      }),
      db.socialBufferJob.findFirst({
        where: { organizationId, status: { notIn: ['published', 'failed', 'cancelled'] } },
        orderBy: { dueAt: 'asc' },
        select: { dueAt: true, bufferDueAt: true },
      }),
    ]);
  return {
    windows,
    level: usageLevel(level),
    optionalPaused: windows.length > 0 && !mayRequest(windows, limits, 'optional').ok,
    sendingPaused: windows.length > 0 && !mayRequest(windows, limits, 'submit').ok,
    queue: { waiting, scheduled, delayed, review },
    publishedToday,
    publishedMonth,
    failed30d,
    nextPublication: next ? (next.bufferDueAt ?? next.dueAt).toISOString() : null,
  };
}

/** Why nothing can be sent for this business now, or null. */
export function blockedReason(
  i: Integration,
  now: Date,
): { status: BufferJobStatus; note: string } | null {
  if (!i.enabled)
    return { status: 'paused', note: 'Publishing through Buffer is switched off in Settings.' };
  if (!i.apiKeyEnc) return { status: 'connection_expired', note: 'No Buffer API key is saved.' };
  if (i.keyExpiresAt && i.keyExpiresAt.getTime() <= now.getTime())
    return {
      status: 'connection_expired',
      note: 'The Buffer API key has expired. Save a new key in Settings.',
    };
  if (i.status === 'invalid_key' || i.status === 'expired')
    return { status: 'connection_expired', note: i.statusMessage ?? 'Buffer refused the API key.' };
  if (i.paused)
    return {
      status: 'paused',
      note: i.pausedReason
        ? `Paused by an administrator: ${i.pausedReason}`
        : 'Paused by an administrator.',
    };
  if (i.blockedUntil && i.blockedUntil.getTime() > now.getTime())
    return { status: 'rate_limited', note: i.blockedReason ?? 'Buffer’s rate limit was reached.' };
  return null;
}

async function audit(
  db: Db,
  organizationId: string,
  action: string,
  entityId: string,
  metadata: Record<string, unknown>,
  outcome: 'success' | 'failure' = 'success',
) {
  await db.$transaction(async (tx) => {
    await appendAudit(tx, {
      organizationId,
      actorType: 'system',
      action,
      entityType: 'social_buffer_job',
      entityId,
      outcome,
      metadata: metadata as Prisma.InputJsonObject,
    });
  });
}

/** The boards stored on a Pinterest channel. */
export function channelBoards(raw: unknown): BufferBoard[] {
  return Array.isArray(raw)
    ? (raw as Partial<BufferBoard>[]).flatMap((b) =>
        typeof b.id === 'string' && typeof b.name === 'string' ? [{ id: b.id, name: b.name }] : [],
      )
    : [];
}

/** Everything about a job that is not on its own row: its platform, files and Pinterest board. */
async function jobDetails(db: Db, job: Job) {
  const t = await db.socialPostTarget.findUniqueOrThrow({
    where: { id: job.targetId },
    select: {
      platform: true,
      imageKey: true,
      extraImageKeys: true,
      videoKey: true,
      post: {
        select: {
          providerOptions: true,
          content: {
            select: {
              title: true,
              linkUrl: true,
              media: { select: { kind: true, name: true } },
            },
          },
        },
      },
    },
  });
  const platform: BufferPlatform = isBufferPlatform(t.platform) ? t.platform : 'x';
  const photoKeys = t.videoKey
    ? []
    : [t.imageKey, ...t.extraImageKeys].filter((k): k is string => Boolean(k));
  let board: string | null = null;
  if (platform === 'pinterest') {
    const channel = await db.socialBufferChannel.findFirst({
      where: { organizationId: job.organizationId, channelId: job.channelId },
      select: { boards: true, defaultBoardId: true },
    });
    const known = new Set(channelBoards(channel?.boards).map((b) => b.id));
    const asked = bufferProviderOptionsSchema.safeParse(t.post.providerOptions ?? {}).data
      ?.pinterestBoardId;
    // A post's own board counts only on the account that has it; a deleted board never does.
    board = [asked, channel?.defaultBoardId].find((b) => b && known.has(b)) ?? null;
  }
  // Pictures the CRM's AI drew carry TikTok's AI-generated label.
  const aiPicture =
    photoKeys.length > 0 &&
    (t.post.content
      ? t.post.content.media.some((m) => m.kind === 'image' && m.name.startsWith('AI picture'))
      : !isOwnPhotoKey(t.imageKey));
  return {
    platform,
    label: BUFFER_PLATFORM_LABEL[platform],
    photoKeys,
    videoKey: t.videoKey,
    board,
    aiPicture,
    title: t.post.content?.title.trim() ?? '',
    link: t.post.content?.linkUrl ?? null,
  };
}
type JobDetails = Awaited<ReturnType<typeof jobDetails>>;

/** What Buffer needs beside the text and files (`metadata.tiktok`, `metadata.pinterest`). */
function platformFields(j: JobDetails): Pick<CreatePostInput, 'tiktok' | 'pinterest'> {
  if (j.platform === 'tiktok') {
    const title = j.title.slice(0, BUFFER_POST_LIMITS.tiktok.title);
    return {
      tiktok: {
        ...(title && !j.videoKey ? { title } : {}),
        ...(j.aiPicture ? { isAiGenerated: true } : {}),
      },
    };
  }
  if (j.platform === 'pinterest' && j.board) {
    const title = j.title.slice(0, BUFFER_POST_LIMITS.pinterest.title);
    return {
      pinterest: {
        boardServiceId: j.board,
        ...(title ? { title } : {}),
        ...(j.link ? { url: j.link } : {}),
      },
    };
  }
  return {};
}

// ───────────── 1. Queue: approved posts become jobs ─────────────

/**
 * Pending targets on accounts that publish through Buffer, whose post is approved and within
 * the lookahead, become jobs (one per target, unique). Without a linked channel the job waits as
 * Connection Expired; it is never sent another way.
 */
export async function enqueueBufferJobs(
  deps: Pick<SocialDeps, 'prisma'>,
  i: Integration,
  now: Date,
): Promise<number> {
  const limits = integrationLimits(i);
  const horizon = new Date(now.getTime() + Math.max(limits.lookaheadMinutes, 0) * 60_000);
  const targets = await deps.prisma.socialPostTarget.findMany({
    where: {
      organizationId: i.organizationId,
      status: 'pending',
      platform: { in: BUFFER_PLATFORMS },
      bufferJob: null,
      account: { publishVia: 'buffer' },
      post: { status: { in: ['scheduled', 'publishing'] }, scheduledFor: { lte: horizon } },
      // Moved to keep the gap between posts (ADR 0074).
      OR: [{ notBefore: null }, { notBefore: { lte: horizon } }],
    },
    include: { post: { select: { id: true, scheduledFor: true, providerOptions: true } } },
    take: 50,
  });
  let made = 0;
  for (const t of targets) {
    const channel = await deps.prisma.socialBufferChannel.findFirst({
      where: { organizationId: i.organizationId, accountId: t.accountId, authorized: true },
    });
    const opts = bufferProviderOptionsSchema.safeParse(t.post.providerOptions ?? {});
    const o = opts.success ? opts.data : bufferProviderOptionsSchema.parse({});
    // A caption longer than one X post goes out as a thread only when a person chose that
    // (ADR 0074), unless one was written by hand; otherwise the queue holds it for review.
    // TikTok and Pinterest have no threads: a long caption is shortened to what they take.
    const [text = t.caption, ...more] =
      t.platform === 'tiktok' || t.platform === 'pinterest'
        ? [bufferCaption(t.platform, t.caption)]
        : o.thread.length || !o.longAsThread
          ? [t.caption]
          : xThread(t.caption);
    const thread = t.platform === 'x' && o.thread.length ? o.thread : more;
    const media = [t.imageKey, ...t.extraImageKeys, t.videoKey].filter((k): k is string =>
      Boolean(k),
    );
    try {
      await deps.prisma.socialBufferJob.create({
        data: {
          organizationId: i.organizationId,
          targetId: t.id,
          postId: t.postId,
          accountId: t.accountId,
          channelId: channel?.channelId ?? '',
          status: channel ? 'waiting_for_buffer' : 'connection_expired',
          note: channel ? null : 'No authorised Buffer channel is linked to this account.',
          mode: o.bufferMode,
          dueAt: targetTime(t),
          text,
          thread,
          contentHash: contentHash(text, thread, media),
          nextAttemptAt: now,
        },
      });
      made++;
    } catch (e) {
      // Unique target: another worker queued it first.
      if ((e as { code?: string }).code !== 'P2002') throw e;
    }
  }
  return made;
}

// ───────────── 2. Cancellations ─────────────

/**
 * Jobs whose post was cancelled or rejected in the CRM (or whose target was skipped) are cancelled
 * too; a post already in Buffer's queue is deleted there first.
 */
async function cancelWithdrawn(
  deps: Pick<SocialDeps, 'prisma' | 'fetch' | 'keyring' | 'bufferApiUrl' | 'bufferUploadsUrl'>,
  i: Integration,
  now: Date,
  key: string | null,
): Promise<number> {
  const jobs = await deps.prisma.socialBufferJob.findMany({
    where: {
      organizationId: i.organizationId,
      status: { notIn: ['published', 'failed', 'cancelled'] },
      OR: [
        { target: { status: { not: 'pending' } } },
        { target: { post: { status: 'rejected' } } },
      ],
    },
    take: 20,
  });
  let n = 0;
  for (const j of jobs) {
    if (j.bufferPostId && j.status !== 'requires_review') {
      if (!key) continue;
      const { windows, limits } = await allowance(deps.prisma, i, now);
      if (!mayRequest(windows, limits, 'essential').ok) continue;
      try {
        await bufferClient(deps, i.organizationId, key, j.id).deletePost(j.bufferPostId);
      } catch (e) {
        if (!(e instanceof BufferError && e.kind === 'not_found')) {
          await deps.prisma.socialBufferJob.update({
            where: { id: j.id },
            data: {
              lastError: e instanceof Error ? e.message : String(e),
              nextAttemptAt: new Date(now.getTime() + backoffMs(1)),
            },
          });
          continue;
        }
      }
    }
    await deps.prisma.socialBufferJob.update({
      where: { id: j.id },
      data: {
        status: 'cancelled',
        note: 'Cancelled in the CRM.',
        nextCheckAt: null,
        version: { increment: 1 },
      },
    });
    await audit(deps.prisma, i.organizationId, 'social_buffer.cancelled', j.id, {
      postId: j.postId,
      bufferPostId: j.bufferPostId,
    });
    n++;
  }
  return n;
}

// ───────────── 3. Sending ─────────────

async function markJob(db: Db, id: string, data: Prisma.SocialBufferJobUpdateInput) {
  await db.socialBufferJob.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
}

/** Finishes a target from its job and settles the post. */
async function finishTarget(
  deps: Pick<SocialDeps, 'prisma'>,
  job: Job,
  outcome: { published: true; url: string | null; at: Date } | { published: false; error: string },
) {
  await deps.prisma.socialPostTarget.update({
    where: { id: job.targetId },
    data: outcome.published
      ? {
          status: 'published',
          externalId: job.bufferPostId,
          url: outcome.url,
          error: null,
          publishedAt: outcome.at,
          attempts: { increment: 1 },
        }
      : { status: 'failed', error: outcome.error.slice(0, 1000), attempts: { increment: 1 } },
  });
  if (outcome.published) {
    const post = await deps.prisma.socialPost.findUnique({
      where: { id: job.postId },
      select: { contentId: true },
    });
    if (post?.contentId)
      await deps.prisma.socialContent.update({
        where: { id: post.contentId },
        data: { publishCount: { increment: 1 }, lastPublishedAt: outcome.at },
      });
  }
  await settlePost(deps.prisma, job.postId);
}

/**
 * Checks that only need the database: the daily limit, the gap between posts, Buffer's queue size
 * (the CRM's posts there plus the business's own), duplicates and spam-like text.
 */
async function localChecks(
  deps: Pick<SocialDeps, 'prisma'>,
  i: Integration,
  limits: SocialBufferLimits,
  job: Job,
  details: JobDetails,
  now: Date,
): Promise<{ wait: { until: Date; note: string } } | { review: string } | null> {
  const db = deps.prisma;
  const at = new Date(Math.max(job.dueAt.getTime(), now.getTime()));
  const { timeZone } = await loadPublishingSettings(db, i.organizationId);

  const { platform, label } = details;
  const problems = bufferPostProblems(platform, {
    text: job.text,
    thread: job.thread,
    photos: details.photoKeys.length,
    videos: details.videoKey ? 1 : 0,
    board: details.board,
  });
  if (problems.length) return { review: problems.join(' ') };

  if (!job.reviewedBy) {
    const spam = spamReason([job.text, ...job.thread].join('\n'), label);
    if (spam) return { review: `Looks like spam to ${label}: ${spam} Approve it to send anyway.` };
    if (limits.duplicateWindowHours > 0) {
      const dup = await db.socialBufferJob.findFirst({
        where: {
          channelId: job.channelId,
          contentHash: job.contentHash,
          id: { not: job.id },
          status: { notIn: ['cancelled', 'failed'] },
          dueAt: {
            gt: new Date(at.getTime() - limits.duplicateWindowHours * 3_600_000),
            lt: new Date(at.getTime() + limits.duplicateWindowHours * 3_600_000),
          },
        },
        select: { dueAt: true },
      });
      if (dup)
        return {
          review: `The same text goes to this ${label} account within ${String(limits.duplicateWindowHours)} hours${platform === 'x' ? ' (X refuses duplicates)' : ''}. Change the text, or approve it to send anyway.`,
        };
    }
  }

  const day = dayBounds(at, timeZone);
  const sameDay = await db.socialBufferJob.count({
    where: {
      accountId: job.accountId,
      id: { not: job.id },
      status: { in: ['scheduled', 'publishing', 'published'] },
      OR: [
        { bufferDueAt: { gte: day.start, lt: day.end } },
        { bufferDueAt: null, dueAt: { gte: day.start, lt: day.end } },
      ],
    },
  });
  if (sameDay >= limits.postsPerDay)
    return {
      wait: {
        until: day.end,
        note: `Delayed to the next day: ${String(limits.postsPerDay)} posts a day is the limit for this ${label} account.`,
      },
    };

  if (limits.minGapMinutes > 0 && job.mode === 'exact') {
    const gap = limits.minGapMinutes * 60_000;
    const close = await db.socialBufferJob.findFirst({
      where: {
        accountId: job.accountId,
        id: { not: job.id },
        status: { in: ['scheduled', 'publishing', 'published'] },
        OR: [
          { bufferDueAt: { gt: new Date(at.getTime() - gap), lt: new Date(at.getTime() + gap) } },
          {
            bufferDueAt: null,
            dueAt: { gt: new Date(at.getTime() - gap), lt: new Date(at.getTime() + gap) },
          },
        ],
      },
      orderBy: { dueAt: 'desc' },
      select: { dueAt: true, bufferDueAt: true },
    });
    if (close) {
      const other = (close.bufferDueAt ?? close.dueAt).getTime();
      return {
        wait: {
          until: new Date(Math.max(other + gap, now.getTime() + 60_000)),
          note: `Delayed to keep ${String(limits.minGapMinutes)} minutes between posts on this ${label} account.`,
        },
      };
    }
  }

  const channel = await db.socialBufferChannel.findFirst({
    where: { organizationId: i.organizationId, channelId: job.channelId },
  });
  if (!channel?.authorized || channel.isDisconnected || channel.isLocked)
    return {
      review: `The ${label} channel is no longer authorised or connected in Buffer. Reconnect it in Buffer, then Fetch Connected Accounts.`,
    };
  const ours = await db.socialBufferJob.count({
    where: {
      channelId: job.channelId,
      organizationId: i.organizationId,
      status: { in: [...BUFFER_PENDING_STATUSES] },
    },
  });
  const pending = ours + (channel.remotePending ?? 0);
  if (pending >= limits.pendingPerChannel)
    return {
      wait: {
        until: new Date(now.getTime() + 15 * 60_000),
        note: `Waiting for a free place: Buffer holds ${String(pending)} of ${String(limits.pendingPerChannel)} scheduled posts for this channel.`,
      },
    };
  return null;
}

/** Media of a target, uploaded to Buffer once (asset ids are kept for retries). */
async function uploadAssets(
  deps: Pick<SocialDeps, 'prisma' | 'store'>,
  client: BufferClient,
  bufferOrgId: string,
  job: Job,
  details: JobDetails,
): Promise<({ image: { id: string } } | { video: { id: string } })[]> {
  const saved = (job.assetIds ?? []) as { kind: 'image' | 'video'; id: string }[];
  const maxPhotos =
    details.platform === 'x' ? X_MAX_PHOTOS : BUFFER_POST_LIMITS[details.platform].photos;
  const files: { kind: 'image' | 'video'; key: string }[] = details.videoKey
    ? [{ kind: 'video', key: details.videoKey }]
    : details.photoKeys.slice(0, maxPhotos).map((key) => ({ kind: 'image' as const, key }));
  if (!files.length) return [];
  if (saved.length !== files.length) {
    if (!deps.store)
      throw new BufferError(
        'File storage (S3_*) is not configured on the server.',
        'invalid_input',
      );
    const ids: { kind: 'image' | 'video'; id: string }[] = [...saved];
    for (const f of files.slice(saved.length)) {
      const bytes = await deps.store.bytes(f.key);
      const up = await client.upload(
        bytes,
        f.kind === 'video' ? 'post.mp4' : 'post.jpg',
        bufferOrgId,
      );
      ids.push({ kind: f.kind, id: up.id });
      // Kept at once: a retry after a later failure does not upload the same file again.
      await deps.prisma.socialBufferJob.update({ where: { id: job.id }, data: { assetIds: ids } });
    }
    return ids.map((a) => (a.kind === 'video' ? { video: { id: a.id } } : { image: { id: a.id } }));
  }
  return saved.map((a) => (a.kind === 'video' ? { video: { id: a.id } } : { image: { id: a.id } }));
}

/**
 * After a create whose answer was lost: looks for the post in Buffer (same channel and text,
 * made since the attempt began). Found, it is adopted instead of being sent a second time.
 */
export async function reconcileJob(
  client: BufferClient,
  bufferOrgId: string,
  job: Job,
): Promise<BufferPost | null> {
  const since = (job.attemptStartedAt?.getTime() ?? job.createdAt.getTime()) - 2 * 60_000;
  const r = await client.posts(
    bufferOrgId,
    [job.channelId],
    ['scheduled', 'sending', 'sent', 'error'],
    20,
  );
  return (
    r.posts.find(
      (p) =>
        (p.text ?? '').trim() === job.text.trim() &&
        (!p.createdAt || new Date(p.createdAt).getTime() >= since),
    ) ?? null
  );
}

async function accepted(
  deps: Pick<SocialDeps, 'prisma'>,
  job: Job,
  p: BufferPost,
  now: Date,
  limits: SocialBufferLimits,
) {
  const due = p.dueAt ? new Date(p.dueAt) : job.mode === 'exact' ? job.dueAt : now;
  await markJob(deps.prisma, job.id, {
    status: 'scheduled',
    bufferPostId: p.id,
    bufferDueAt: due,
    submittedAt: now,
    nextCheckAt: nextCheckAt(due, now, 0, false),
    checks: 0,
    reconcile: false,
    note: null,
    delayed: false,
    lastError: null,
    errorCode: null,
    attempts: { increment: 1 },
  });
  await audit(deps.prisma, job.organizationId, 'social_buffer.submitted', job.id, {
    postId: job.postId,
    bufferPostId: p.id,
    mode: job.mode,
    dueAt: due.toISOString(),
    pendingLimit: limits.pendingPerChannel,
  });
  if (mapBufferStatus(p.status) === 'published') {
    const fresh = await deps.prisma.socialBufferJob.findUniqueOrThrow({ where: { id: job.id } });
    await markJob(deps.prisma, job.id, {
      status: 'published',
      publishedAt: p.sentAt ? new Date(p.sentAt) : now,
      externalUrl: p.externalLink,
      nextCheckAt: null,
    });
    await finishTarget(deps, fresh, {
      published: true,
      url: p.externalLink,
      at: p.sentAt ? new Date(p.sentAt) : now,
    });
  }
}

/** One job to Buffer. Returns false when the business must stop sending (key or limit). */
async function submitJob(
  deps: Pick<
    SocialDeps,
    'prisma' | 'fetch' | 'store' | 'keyring' | 'bufferApiUrl' | 'bufferUploadsUrl'
  >,
  i: Integration,
  key: string,
  job: Job,
  now: Date,
): Promise<boolean> {
  const db = deps.prisma;
  const { limits, windows } = await allowance(db, i, now);
  const details = await jobDetails(db, job);
  const check = await localChecks(deps, i, limits, job, details, now);
  if (check && 'review' in check) {
    if (job.status !== 'requires_review' || job.lastError !== check.review) {
      await markJob(db, job.id, {
        status: 'requires_review',
        lastError: check.review,
        note: null,
        delayed: false,
      });
      await audit(
        db,
        i.organizationId,
        'social_buffer.requires_review',
        job.id,
        { reason: check.review.slice(0, 300) },
        'failure',
      );
    }
    return true;
  }
  if (check && 'wait' in check) {
    await markJob(db, job.id, {
      status: 'waiting_for_buffer',
      nextAttemptAt: check.wait.until,
      note: check.wait.note,
      delayed: true,
    });
    return true;
  }
  const uploads = details.videoKey ? 1 : details.photoKeys.length;
  const cost =
    1 + (job.reconcile ? 1 : 0) + Math.max(0, uploads - ((job.assetIds as unknown[]).length || 0));
  const may = mayRequest(windows, limits, 'submit', cost);
  if (!may.ok) {
    await markJob(db, job.id, {
      status: 'paused',
      nextAttemptAt: nextWindowReset(windows, now),
      note: `${may.reason ?? 'Allowance used.'} It is sent when the allowance comes back.`,
      delayed: true,
    });
    return false;
  }
  // Claim it: one worker, one attempt.
  const claim = await db.socialBufferJob.updateMany({
    where: { id: job.id, version: job.version },
    data: {
      status: 'publishing',
      attemptStartedAt: job.reconcile ? job.attemptStartedAt : now,
      version: { increment: 1 },
    },
  });
  if (!claim.count) return true;
  const current = await db.socialBufferJob.findUniqueOrThrow({ where: { id: job.id } });
  const client = bufferClient(deps, i.organizationId, key, job.id);
  const bufferOrgId = i.bufferOrgId ?? '';
  try {
    if (current.reconcile) {
      const found = await reconcileJob(client, bufferOrgId, current);
      if (found) {
        await accepted(deps, current, found, now, limits);
        await audit(db, i.organizationId, 'social_buffer.reconciled', job.id, {
          bufferPostId: found.id,
        });
        return true;
      }
    }
    const assets = await uploadAssets(deps, client, bufferOrgId, current, details);
    const how = shareMode(current.mode as BufferMode, current.dueAt, now);
    const post = await client.createPost({
      channelId: current.channelId,
      text: current.text,
      mode: how.mode,
      ...(how.dueAt ? { dueAt: how.dueAt } : {}),
      assets,
      ...(current.thread.length ? { thread: [current.text, ...current.thread] } : {}),
      ...platformFields(details),
    });
    await accepted(deps, current, post, now, limits);
    return true;
  } catch (e) {
    return handleSubmitError(deps, i, current, e, now);
  }
}

async function handleSubmitError(
  deps: Pick<SocialDeps, 'prisma'>,
  i: Integration,
  job: Job,
  e: unknown,
  now: Date,
): Promise<boolean> {
  const db = deps.prisma;
  const err =
    e instanceof BufferError
      ? e
      : new BufferError(`Unexpected error: ${String(e).slice(0, 200)}`, 'unexpected');
  const base = { lastError: err.message, errorCode: err.code ?? err.kind };
  switch (err.kind) {
    case 'rate_limited': {
      const until = new Date(
        now.getTime() + (err.retryAfterSeconds ?? 900) * 1000 + Math.round(Math.random() * 30_000),
      );
      await db.socialBufferIntegration.update({
        where: { organizationId: i.organizationId },
        data: { blockedUntil: until, blockedReason: err.message },
      });
      await markJob(db, job.id, {
        ...base,
        status: 'rate_limited',
        nextAttemptAt: until,
        note: err.message,
        delayed: true,
      });
      return false;
    }
    case 'unauthorized': {
      await db.socialBufferIntegration.update({
        where: { organizationId: i.organizationId },
        data: { status: 'invalid_key', statusMessage: err.message },
      });
      await markJob(db, job.id, { ...base, status: 'connection_expired', note: err.message });
      await audit(db, i.organizationId, 'social_buffer.key_refused', job.id, {}, 'failure');
      return false;
    }
    case 'forbidden':
    case 'not_found': {
      await db.socialBufferChannel.updateMany({
        where: { organizationId: i.organizationId, channelId: job.channelId },
        data: { isDisconnected: true },
      });
      await markJob(db, job.id, {
        ...base,
        status: 'connection_expired',
        note: 'Buffer no longer gives access to this channel. Reconnect it in Buffer, then Fetch Connected Accounts.',
      });
      return true;
    }
    case 'limit_reached': {
      const until =
        err.resetsAt && err.resetsAt.getTime() > now.getTime()
          ? err.resetsAt
          : new Date(now.getTime() + 30 * 60_000);
      await markJob(db, job.id, {
        ...base,
        status: 'waiting_for_buffer',
        nextAttemptAt: until,
        note: `Buffer: ${err.message}`,
        delayed: true,
      });
      return true;
    }
    case 'invalid_input': {
      // A video Buffer is still processing is tried again shortly.
      if (/process|not ready|pending/i.test(err.message) && job.attempts < MAX_SUBMIT_ATTEMPTS) {
        await markJob(db, job.id, {
          ...base,
          status: 'waiting_for_buffer',
          attempts: { increment: 1 },
          nextAttemptAt: new Date(now.getTime() + 2 * 60_000),
          note: 'Buffer is still processing the media.',
        });
        return true;
      }
      await markJob(db, job.id, { ...base, status: 'requires_review' });
      await audit(
        db,
        i.organizationId,
        'social_buffer.requires_review',
        job.id,
        { reason: err.message.slice(0, 300) },
        'failure',
      );
      return true;
    }
    default: {
      const attempts = job.attempts + 1;
      if (attempts >= MAX_SUBMIT_ATTEMPTS) {
        await markJob(db, job.id, {
          ...base,
          status: 'failed',
          attempts,
          nextCheckAt: null,
          reconcile: err.ambiguous || job.reconcile,
        });
        const fresh = await db.socialBufferJob.findUniqueOrThrow({ where: { id: job.id } });
        await finishTarget(deps, fresh, { published: false, error: `Buffer: ${err.message}` });
        await audit(
          db,
          i.organizationId,
          'social_buffer.failed',
          job.id,
          { reason: err.message.slice(0, 300) },
          'failure',
        );
        return true;
      }
      await markJob(db, job.id, {
        ...base,
        status: 'waiting_for_buffer',
        attempts,
        // The answer was lost: look in Buffer's queue before sending again.
        reconcile: err.ambiguous || job.reconcile,
        nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)),
        note: 'Buffer could not be reached; it is tried again with a growing pause.',
      });
      return true;
    }
  }
}

// ───────────── 4. Status checks ─────────────

/** Asks Buffer about posts it holds, in batches of 25, only when each is due a check. */
async function syncStatuses(
  deps: Pick<SocialDeps, 'prisma' | 'fetch' | 'keyring' | 'bufferApiUrl' | 'bufferUploadsUrl'>,
  i: Integration,
  key: string,
  now: Date,
): Promise<{ published: number; failed: number }> {
  const db = deps.prisma;
  const out = { published: 0, failed: 0 };
  const jobs = await db.socialBufferJob.findMany({
    where: {
      organizationId: i.organizationId,
      status: 'scheduled',
      bufferPostId: { not: null },
      nextCheckAt: { lte: now },
    },
    orderBy: { nextCheckAt: 'asc' },
    take: MAX_POSTS_PER_CHECK,
  });
  if (!jobs.length) return out;
  const { limits, windows } = await allowance(db, i, now);
  if (!mayRequest(windows, limits, 'essential').ok) return out;
  const slow = !mayRequest(windows, limits, 'optional').ok;
  let found: Map<string, BufferPost | null>;
  try {
    found = await bufferClient(deps, i.organizationId, key).postsById(
      jobs.map((j) => j.bufferPostId ?? ''),
    );
  } catch (e) {
    if (e instanceof BufferError && e.kind === 'rate_limited') {
      await db.socialBufferIntegration.update({
        where: { organizationId: i.organizationId },
        data: {
          blockedUntil: new Date(now.getTime() + (e.retryAfterSeconds ?? 900) * 1000),
          blockedReason: e.message,
        },
      });
    } else if (e instanceof BufferError && e.kind === 'unauthorized') {
      await db.socialBufferIntegration.update({
        where: { organizationId: i.organizationId },
        data: { status: 'invalid_key', statusMessage: e.message },
      });
    }
    for (const j of jobs)
      await db.socialBufferJob.update({
        where: { id: j.id },
        data: { nextCheckAt: nextCheckAt(j.bufferDueAt ?? j.dueAt, now, j.checks + 1, true) },
      });
    return out;
  }
  for (const j of jobs) {
    const p = found.get(j.bufferPostId ?? '');
    const due = j.bufferDueAt ?? j.dueAt;
    if (!p) {
      await markJob(db, j.id, {
        status: 'requires_review',
        lastError:
          'Buffer no longer has this post (deleted in Buffer?). Retry sends it again; Cancel ends it.',
        nextCheckAt: null,
      });
      continue;
    }
    const state = mapBufferStatus(p.status);
    if (state === 'published') {
      const at = p.sentAt ? new Date(p.sentAt) : now;
      await markJob(db, j.id, {
        status: 'published',
        publishedAt: at,
        externalUrl: p.externalLink,
        nextCheckAt: null,
        lastError: null,
      });
      await finishTarget(deps, j, { published: true, url: p.externalLink, at });
      await audit(db, i.organizationId, 'social_buffer.published', j.id, {
        postId: j.postId,
        url: p.externalLink,
      });
      out.published++;
    } else if (state === 'failed') {
      const reason = p.error ?? 'Buffer could not publish the post.';
      await markJob(db, j.id, { status: 'failed', lastError: reason, nextCheckAt: null });
      await finishTarget(deps, j, { published: false, error: `Buffer: ${reason}` });
      await audit(
        db,
        i.organizationId,
        'social_buffer.failed',
        j.id,
        { reason: reason.slice(0, 300) },
        'failure',
      );
      out.failed++;
    } else if (state === 'review') {
      await markJob(db, j.id, {
        status: 'requires_review',
        lastError: `In Buffer the post is “${p.status ?? ''}”, so it will not go out by itself.`,
        nextCheckAt: null,
      });
    } else if (now.getTime() - due.getTime() > CONFIRM_DEADLINE_MS) {
      await markJob(db, j.id, {
        status: 'requires_review',
        lastError: 'Buffer has not confirmed this post a day after its time.',
        nextCheckAt: null,
      });
    } else {
      const bufferDue = p.dueAt ? new Date(p.dueAt) : due;
      await db.socialBufferJob.update({
        where: { id: j.id },
        data: {
          checks: { increment: 1 },
          bufferDueAt: bufferDue,
          nextCheckAt: nextCheckAt(bufferDue, now, j.checks, slow),
        },
      });
    }
  }
  return out;
}

// ───────────── 5. Channel refresh ─────────────

/**
 * Reads the organization's channels, the boards of Pinterest ones, and how many posts Buffer
 * holds for the authorised channels (theirs and the CRM's). Optional: skipped near the allowance.
 */
export async function refreshChannels(
  deps: Pick<SocialDeps, 'prisma' | 'fetch' | 'bufferApiUrl' | 'bufferUploadsUrl'>,
  i: Integration,
  key: string,
  now: Date,
  essential = false,
): Promise<number> {
  const db = deps.prisma;
  if (!i.bufferOrgId) return 0;
  const client = bufferClient(deps, i.organizationId, key);
  const channels = await client.channels(i.bufferOrgId, essential);
  for (const c of channels) {
    await db.socialBufferChannel.upsert({
      where: { organizationId_channelId: { organizationId: i.organizationId, channelId: c.id } },
      create: {
        organizationId: i.organizationId,
        channelId: c.id,
        service: c.service,
        name: c.name,
        displayName: c.displayName,
        avatar: c.avatar,
        isDisconnected: c.isDisconnected,
        isLocked: c.isLocked,
        isQueuePaused: c.isQueuePaused,
        fetchedAt: now,
      },
      update: {
        service: c.service,
        name: c.name,
        displayName: c.displayName,
        avatar: c.avatar,
        isDisconnected: c.isDisconnected,
        isLocked: c.isLocked,
        isQueuePaused: c.isQueuePaused,
        fetchedAt: now,
      },
    });
  }
  // Pinterest's boards are read on their own: if that fails, the channels still refresh and the
  // boards stay as they were.
  for (const c of channels.filter(
    (x) => x.service === BUFFER_SERVICES.pinterest && !x.isDisconnected && !x.isLocked,
  )) {
    let boards: BufferBoard[];
    try {
      boards = await client.boards(c.id, essential);
    } catch (e) {
      if (!(e instanceof BufferError) || e.kind === 'unauthorized' || e.kind === 'rate_limited')
        throw e;
      continue;
    }
    const where = {
      organizationId_channelId: { organizationId: i.organizationId, channelId: c.id },
    };
    const row = await db.socialBufferChannel.findUniqueOrThrow({ where });
    const kept = boards.some((b) => b.id === row.defaultBoardId) ? row.defaultBoardId : null;
    await db.socialBufferChannel.update({
      where,
      data: {
        boards: boards as unknown as Prisma.InputJsonArray,
        // With a single board there is nothing to choose.
        defaultBoardId: kept ?? (boards.length === 1 ? (boards[0]?.id ?? null) : null),
      },
    });
  }
  // Channels gone from Buffer are disconnected (kept for history).
  await db.socialBufferChannel.updateMany({
    where: { organizationId: i.organizationId, channelId: { notIn: channels.map((c) => c.id) } },
    data: { isDisconnected: true, authorized: false },
  });
  // Keep the linked accounts' names and pictures current.
  for (const c of channels.filter((x) => bufferPlatformOf(x.service))) {
    const row = await db.socialBufferChannel.findUnique({
      where: { organizationId_channelId: { organizationId: i.organizationId, channelId: c.id } },
    });
    if (row?.accountId)
      await db.socialAccount.update({
        where: { id: row.accountId },
        data: { pictureUrl: c.avatar ?? undefined },
      });
  }
  const authorized = await db.socialBufferChannel.findMany({
    where: {
      organizationId: i.organizationId,
      authorized: true,
      isDisconnected: false,
      service: { in: Object.values(BUFFER_SERVICES) },
    },
  });
  if (authorized.length) {
    try {
      const r = await client.posts(
        i.bufferOrgId,
        authorized.map((c) => c.channelId),
        ['scheduled'],
        100,
        essential,
      );
      const ours = new Set(
        (
          await db.socialBufferJob.findMany({
            where: {
              organizationId: i.organizationId,
              bufferPostId: { in: r.posts.map((p) => p.id) },
            },
            select: { bufferPostId: true },
          })
        ).map((j) => j.bufferPostId),
      );
      for (const c of authorized) {
        const others = r.posts.filter((p) => p.channelId === c.channelId && !ours.has(p.id)).length;
        await db.socialBufferChannel.update({
          where: { id: c.id },
          data: { remotePending: others, remoteCountedAt: now },
        });
      }
    } catch (e) {
      if (!(e instanceof BufferError) || e.kind === 'unauthorized') throw e;
    }
  }
  await db.socialBufferIntegration.update({
    where: { organizationId: i.organizationId },
    data: { channelsFetchedAt: now },
  });
  return channels.length;
}

// ───────────── The sweep ─────────────

export type BufferSweepResult = {
  queued: number;
  submitted: number;
  published: number;
  failed: number;
  cancelled: number;
  recovered: number;
};

/**
 * The worker's Buffer step (every minute, but it calls Buffer only for work that is due: posts to
 * send, posts whose time has passed, and a channel refresh once a day). Organizations are handled
 * one by one with their own key.
 */
export async function sweepBuffer(deps: SocialDeps, now = new Date()): Promise<BufferSweepResult> {
  const out: BufferSweepResult = {
    queued: 0,
    submitted: 0,
    published: 0,
    failed: 0,
    cancelled: 0,
    recovered: 0,
  };
  // A worker that stopped mid-create: the job is reconciled before it is sent again.
  const stuck = await deps.prisma.socialBufferJob.updateMany({
    where: { status: 'publishing', updatedAt: { lt: new Date(now.getTime() - STUCK_MS) } },
    data: { status: 'waiting_for_buffer', reconcile: true, nextAttemptAt: now },
  });
  out.recovered = stuck.count;

  const integrations = await deps.prisma.socialBufferIntegration.findMany({});
  for (let i of integrations) {
    out.queued += await enqueueBufferJobs(deps, i, now);
    const key = i.apiKeyEnc ? decryptBufferKey(deps.keyring, i.apiKeyEnc) : null;
    // A rate limit that has passed is lifted.
    if (i.blockedUntil && i.blockedUntil.getTime() <= now.getTime())
      i = await deps.prisma.socialBufferIntegration.update({
        where: { organizationId: i.organizationId },
        data: { blockedUntil: null, blockedReason: null },
      });
    if (i.keyExpiresAt && i.keyExpiresAt.getTime() <= now.getTime() && i.status === 'connected')
      i = await deps.prisma.socialBufferIntegration.update({
        where: { organizationId: i.organizationId },
        data: {
          status: 'expired',
          statusMessage:
            'The Buffer API key has expired. Create a new key in Buffer and save it here.',
        },
      });
    out.cancelled += await cancelWithdrawn(
      deps,
      i,
      now,
      blockedReason(i, now)?.status === 'connection_expired' ? null : key,
    );

    const blocked = blockedReason(i, now);
    if (blocked || !key) {
      const b = blocked ?? {
        status: 'connection_expired' as const,
        note: 'No Buffer API key is saved.',
      };
      // Due posts say why they wait; nothing is sent another way.
      await deps.prisma.socialBufferJob.updateMany({
        where: {
          organizationId: i.organizationId,
          status: { in: ['waiting_for_buffer', 'rate_limited', 'paused', 'connection_expired'] },
          dueAt: { lte: new Date(now.getTime() + integrationLimits(i).lookaheadMinutes * 60_000) },
          channelId: { not: '' },
        },
        data: { status: b.status, note: b.note, delayed: true },
      });
      continue;
    }
    // Back from a pause, a limit or a new key: everything waiting is eligible again.
    await deps.prisma.socialBufferJob.updateMany({
      where: {
        organizationId: i.organizationId,
        OR: [
          { status: { in: ['paused', 'rate_limited'] } },
          { status: 'connection_expired', channelId: { not: '' } },
        ],
      },
      data: { status: 'waiting_for_buffer' },
    });
    // Jobs made before a channel was linked find it now.
    const unlinked = await deps.prisma.socialBufferJob.findMany({
      where: { organizationId: i.organizationId, channelId: '', status: 'connection_expired' },
      take: 50,
    });
    for (const j of unlinked) {
      const c = await deps.prisma.socialBufferChannel.findFirst({
        where: { organizationId: i.organizationId, accountId: j.accountId, authorized: true },
      });
      if (c)
        await markJob(deps.prisma, j.id, {
          channelId: c.channelId,
          status: 'waiting_for_buffer',
          note: null,
        });
    }

    // Status checks first: posts Buffer has published free their places for waiting ones.
    const s = await syncStatuses(deps, i, key, now);
    out.published += s.published;
    out.failed += s.failed;

    const limits = integrationLimits(i);
    const due = await deps.prisma.socialBufferJob.findMany({
      where: {
        organizationId: i.organizationId,
        status: 'waiting_for_buffer',
        nextAttemptAt: { lte: now },
      },
      orderBy: [{ dueAt: 'asc' }, { createdAt: 'asc' }],
      take: 50,
    });
    let sent = 0;
    for (const j of due) {
      if (sent >= SUBMITS_PER_SWEEP) break;
      if (!readyToSubmit(j.mode as BufferMode, j.dueAt, now, limits)) continue;
      const before = j.status;
      const go = await submitJob(deps, i, key, j, now);
      const after = await deps.prisma.socialBufferJob.findUnique({
        where: { id: j.id },
        select: { status: true },
      });
      if (
        after &&
        after.status !== before &&
        (after.status === 'scheduled' || after.status === 'published')
      ) {
        sent++;
        out.submitted++;
      }
      if (!go) break;
      i =
        (await deps.prisma.socialBufferIntegration.findUnique({
          where: { organizationId: i.organizationId },
        })) ?? i;
    }

    if (
      !i.channelsFetchedAt ||
      now.getTime() - i.channelsFetchedAt.getTime() > CHANNEL_REFRESH_MS
    ) {
      const { windows } = await allowance(deps.prisma, i, now);
      if (mayRequest(windows, limits, 'optional').ok) {
        try {
          await refreshChannels(deps, i, key, now);
        } catch (e) {
          if (e instanceof BufferError && e.kind === 'unauthorized')
            await deps.prisma.socialBufferIntegration.update({
              where: { organizationId: i.organizationId },
              data: { status: 'invalid_key', statusMessage: e.message },
            });
        }
      }
    }
  }
  return out;
}

/** Request logs older than 45 days are removed (the 30-day window needs 30). */
export async function pruneBufferRequests(
  deps: Pick<SocialDeps, 'prisma'>,
  now = new Date(),
): Promise<number> {
  const r = await deps.prisma.socialBufferRequest.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - REQUEST_LOG_DAYS * 86_400_000) } },
  });
  return r.count;
}

/**
 * Phone alerts for administrators (`social_account.manage`): the API key expiring in 14, 7 or 1
 * days or expired, and usage passing 70, 85 or 95 % of an allowance. Each level is told once.
 */
export async function claimBufferAlerts(
  deps: Pick<SocialDeps, 'prisma'>,
  now = new Date(),
): Promise<{ id: string; title: string; body: string; userIds: string[] }[]> {
  const out: { id: string; title: string; body: string; userIds: string[] }[] = [];
  const rows = await deps.prisma.socialBufferIntegration.findMany({ where: { enabled: true } });
  for (const i of rows) {
    const state = (i.alertState ?? {}) as { expiry?: string; usage?: string; usageDay?: string };
    const next = { ...state };
    const msgs: { id: string; title: string; body: string }[] = [];
    if (i.keyExpiresAt) {
      const days = Math.ceil((i.keyExpiresAt.getTime() - now.getTime()) / 86_400_000);
      const level =
        days <= 0 ? 'expired' : days <= 1 ? '1' : days <= 7 ? '7' : days <= 14 ? '14' : null;
      if (level && level !== state.expiry) {
        next.expiry = level;
        msgs.push({
          id: `buffer-key-${level}-${i.organizationId}`,
          title: level === 'expired' ? 'Buffer API key expired' : 'Buffer API key expires soon',
          body:
            level === 'expired'
              ? 'Posts through Buffer are waiting. Create a new key in Buffer and save it in Settings → Social media.'
              : `The key stops working in ${String(days)} day${days === 1 ? '' : 's'}. Rotate it in Settings → Social media.`,
        });
      }
      if (!level) delete next.expiry;
    }
    const usage = await bufferUsage(deps.prisma, i, i.organizationId, now);
    const day = now.toISOString().slice(0, 10);
    const rank = { ok: 0, notice: 1, warning: 2, critical: 3 } as const;
    if (state.usageDay !== day) {
      next.usageDay = day;
      next.usage = 'ok';
    }
    if (rank[usage.level] > rank[(next.usage as keyof typeof rank | undefined) ?? 'ok']) {
      next.usage = usage.level;
      const worst = usage.windows.reduce(
        (a, w) => (w.percent > a.percent ? w : a),
        usage.windows[0] ?? { percent: 0, window: '30d' as const },
      );
      msgs.push({
        id: `buffer-usage-${usage.level}-${i.organizationId}-${day}`,
        title: `Buffer API usage at ${String(worst.percent)} %`,
        body:
          usage.level === 'critical'
            ? 'New posts through Buffer wait until the allowance resets. Nothing is bought or upgraded.'
            : usage.level === 'warning'
              ? 'Optional Buffer reads are paused to keep requests for publishing.'
              : `${String(worst.percent)} % of the ${worst.window} allowance is used.`,
      });
    }
    if (JSON.stringify(next) !== JSON.stringify(state))
      await deps.prisma.socialBufferIntegration.update({
        where: { organizationId: i.organizationId },
        data: { alertState: next },
      });
    if (!msgs.length) continue;
    const users = await deps.prisma.user.findMany({
      where: {
        organizationId: i.organizationId,
        status: 'active',
        deletedAt: null,
        roles: {
          some: { role: { permissions: { some: { permissionKey: 'social_account.manage' } } } },
        },
      },
      select: { id: true },
    });
    for (const m of msgs) out.push({ ...m, userIds: users.map((u) => u.id) });
  }
  return out;
}

// ───────────── Actions from the Buffer queue screen ─────────────

export class BufferActionError extends Error {
  constructor(
    message: string,
    readonly kind: 'conflict' | 'not_found' | 'validation' | 'provider',
  ) {
    super(message);
  }
}

/**
 * Retry, approve (send a post held for review), cancel or edit one job. Each is audited with
 * the person who did it; a post already in Buffer is changed or deleted there too.
 */
export async function applyBufferJobAction(
  deps: Pick<SocialDeps, 'prisma' | 'fetch' | 'keyring' | 'bufferApiUrl' | 'bufferUploadsUrl'>,
  input: {
    organizationId: string;
    actorId: string;
    jobId: string;
    action: 'retry' | 'cancel' | 'approve' | 'edit';
    version: number;
    text?: string;
    dueAt?: string;
  },
  now = new Date(),
): Promise<void> {
  const db = deps.prisma;
  const job = await db.socialBufferJob.findFirst({
    where: { id: input.jobId, organizationId: input.organizationId },
  });
  if (!job) throw new BufferActionError('This post is not in the Buffer queue.', 'not_found');
  if (job.version !== input.version)
    throw new BufferActionError('The post changed meanwhile; reload and try again.', 'conflict');
  const i = await db.socialBufferIntegration.findUnique({
    where: { organizationId: input.organizationId },
  });
  const key = i?.apiKeyEnc ? decryptBufferKey(deps.keyring, i.apiKeyEnc) : null;
  const client = () => {
    if (!i || !key) throw new BufferActionError('Buffer is not connected.', 'provider');
    return bufferClient(deps, input.organizationId, key, job.id);
  };
  const inBuffer =
    Boolean(job.bufferPostId) && (job.status === 'scheduled' || job.status === 'requires_review');
  const final = job.status === 'published' || job.status === 'cancelled';
  const meta: Record<string, unknown> = { from: job.status };

  if (input.action === 'retry') {
    if (final || job.status === 'scheduled' || job.status === 'publishing')
      throw new BufferActionError('Only waiting, held or failed posts can be retried.', 'conflict');
    await db.$transaction(async (tx) => {
      await tx.socialBufferJob.update({
        where: { id: job.id },
        data: {
          status: 'waiting_for_buffer',
          nextAttemptAt: now,
          attempts: 0,
          lastError: null,
          errorCode: null,
          note: null,
          delayed: false,
          // A post Buffer lost or refused is created again; the old id no longer counts.
          ...(job.status === 'failed' || job.status === 'requires_review'
            ? { bufferPostId: null, nextCheckAt: null }
            : {}),
          version: { increment: 1 },
        },
      });
      if (job.status === 'failed') {
        await tx.socialPostTarget.update({
          where: { id: job.targetId },
          data: { status: 'pending', error: null },
        });
        await tx.socialPost.update({ where: { id: job.postId }, data: { status: 'scheduled' } });
      }
    });
  } else if (input.action === 'approve') {
    if (job.status !== 'requires_review')
      throw new BufferActionError('Only posts held for review can be approved.', 'conflict');
    await markJob(db, job.id, {
      status: job.bufferPostId ? 'scheduled' : 'waiting_for_buffer',
      reviewedBy: input.actorId,
      nextAttemptAt: now,
      nextCheckAt: job.bufferPostId ? now : null,
      lastError: null,
    });
  } else if (input.action === 'cancel') {
    if (final) throw new BufferActionError('This post is already finished.', 'conflict');
    if (inBuffer && job.bufferPostId) {
      try {
        await client().deletePost(job.bufferPostId);
      } catch (e) {
        if (!(e instanceof BufferError && e.kind === 'not_found'))
          throw new BufferActionError(e instanceof Error ? e.message : String(e), 'provider');
      }
    }
    await markJob(db, job.id, {
      status: 'cancelled',
      nextCheckAt: null,
      note: 'Cancelled by a person.',
    });
    if (job.status !== 'failed') {
      await db.socialPostTarget.update({
        where: { id: job.targetId },
        data: { status: 'skipped', error: 'Cancelled in the Buffer queue.' },
      });
      await settlePost(db, job.postId);
    }
  } else {
    if (final || job.status === 'publishing' || job.status === 'failed')
      throw new BufferActionError('Only posts that have not gone out can be changed.', 'conflict');
    const text = input.text ?? job.text;
    const dueAt = input.dueAt ? new Date(input.dueAt) : null;
    if (dueAt && job.mode !== 'exact')
      throw new BufferActionError(
        'Posts in Buffer’s queue take their time from Buffer.',
        'validation',
      );
    if (dueAt && dueAt.getTime() < now.getTime() - 60_000)
      throw new BufferActionError('Choose a time in the future.', 'validation');
    const details = await jobDetails(db, job);
    const problems = bufferPostProblems(details.platform, {
      text,
      thread: job.thread,
      photos: details.photoKeys.length,
      videos: details.videoKey ? 1 : 0,
      // The board is not part of an edit; a missing one is asked for when the post is sent.
      board: 'unchanged',
    });
    if (problems.length) throw new BufferActionError(problems.join(' '), 'validation');
    if (inBuffer && job.bufferPostId) {
      try {
        const p = await client().editPost({
          id: job.bufferPostId,
          ...(input.text !== undefined ? { text } : {}),
          ...(dueAt ? { dueAt: dueAt.toISOString() } : {}),
          ...(job.thread.length && input.text !== undefined
            ? { thread: [text, ...job.thread] }
            : {}),
        });
        if (p.dueAt) meta.bufferDueAt = p.dueAt;
      } catch (e) {
        throw new BufferActionError(e instanceof Error ? e.message : String(e), 'provider');
      }
    }
    const assets = ((job.assetIds ?? []) as { id: string }[]).map((a) => a.id);
    await db.$transaction(async (tx) => {
      await tx.socialBufferJob.update({
        where: { id: job.id },
        data: {
          text,
          contentHash: contentHash(text, job.thread, assets),
          ...(dueAt
            ? {
                dueAt,
                bufferDueAt: inBuffer ? dueAt : null,
                nextCheckAt: inBuffer ? nextCheckAt(dueAt, now, 0, false) : null,
              }
            : {}),
          ...(job.status === 'requires_review' && !inBuffer
            ? { status: 'waiting_for_buffer', nextAttemptAt: now, lastError: null }
            : {}),
          version: { increment: 1 },
        },
      });
      await tx.socialPostTarget.update({ where: { id: job.targetId }, data: { caption: text } });
    });
    meta.textChanged = input.text !== undefined;
    meta.dueAt = dueAt?.toISOString() ?? null;
  }
  await db.$transaction(async (tx) => {
    await appendAudit(tx, {
      organizationId: input.organizationId,
      actorType: 'user',
      actorId: input.actorId,
      action: `social_buffer.${input.action}`,
      entityType: 'social_buffer_job',
      entityId: job.id,
      metadata: meta as Prisma.InputJsonObject,
    });
  });
}
