import { appendAudit, type Prisma, type PrismaClient } from '@flydesk/db';
import { type HoldKind, SELF_LIFTING_HOLDS, type SocialPublishingSettings } from '@flydesk/shared';
import { nextFreeSlot, targetTime } from './slots.js';

/**
 * Publishing pauses that end (ADR 0054, 0074). A pause never throws posts away: what waited is
 * sent afterwards one post at a time, unless it is too old, and then it is left out with the
 * reason so a person can send it again.
 */

type Tx = Prisma.TransactionClient;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The first wait of each pause that lifts by itself, in minutes; it doubles each time. */
const FIRST_WAIT: Partial<Record<HoldKind, number>> = { rate_limit: 15, failures: 30 };
const LONGEST_WAIT_MINUTES = 12 * 60;

/** The start of the reason on targets left out because their account was paused. */
export const PAUSED_PREFIX = 'Publishing on this account is paused:';
export const NOT_SENT_PAUSED = 'Not sent: publishing on the account was paused at the time.';

/** How long the n-th pause of this kind within a day lasts (n from 0), or null for a person. */
export function holdWaitMinutes(kind: HoldKind, earlier: number): number | null {
  const first = FIRST_WAIT[kind];
  if (first === undefined || !SELF_LIFTING_HOLDS.includes(kind)) return null;
  return Math.min(first * 2 ** Math.min(earlier, 10), LONGEST_WAIT_MINUTES);
}

/** When a new pause on this account is lifted by itself, or null when a person must do it. */
export async function holdRetryAt(
  tx: Tx,
  accountId: string,
  kind: HoldKind,
  now: Date,
): Promise<Date | null> {
  if (!SELF_LIFTING_HOLDS.includes(kind)) return null;
  const earlier = await tx.socialPublishingHold.count({
    where: { accountId, kind, createdAt: { gt: new Date(now.getTime() - DAY) } },
  });
  const minutes = holdWaitMinutes(kind, earlier);
  return minutes === null ? null : new Date(now.getTime() + minutes * 60_000);
}

export interface ReleaseResult {
  /** Posts that waited and now go out, spaced. */
  released: number;
  skipped: number;
  /** Posts whose targets were left out: their status must be worked out again (settlePost). */
  postIds: string[];
}

/**
 * Ends a pause on an account. `waiting`: `send` sends everything that waited (and what was left
 * out because of this pause); `skip` leaves out what is older than the catch-up time; `recent`
 * (pauses lifted by the CRM) sends what waited up to a day. Returns null when already ended.
 */
export async function releaseAccountHold(
  tx: Tx,
  hold: { id: string; accountId: string; organizationId: string; createdAt: Date },
  opts: {
    by: string | null;
    note: string;
    waiting: 'send' | 'skip' | 'recent';
    settings: SocialPublishingSettings;
    now: Date;
  },
): Promise<ReleaseResult | null> {
  const { now, settings } = opts;
  const done = await tx.socialPublishingHold.updateMany({
    where: { id: hold.id, resolvedAt: null },
    data: { resolvedAt: now, resolvedBy: opts.by, resolveNote: opts.note },
  });
  if (!done.count) return null;
  await tx.socialAccount.update({
    where: { id: hold.accountId },
    data: { lastError: null, lastErrorAt: null },
  });
  if (opts.waiting === 'send') {
    const left = await tx.socialPostTarget.findMany({
      where: {
        accountId: hold.accountId,
        status: 'skipped',
        updatedAt: { gte: hold.createdAt },
        error: { startsWith: PAUSED_PREFIX },
        post: { status: { not: 'rejected' } },
      },
      select: { id: true, postId: true },
      take: 200,
    });
    if (left.length) {
      await tx.socialPostTarget.updateMany({
        where: { id: { in: left.map((t) => t.id) } },
        data: { status: 'pending', error: null },
      });
      await tx.socialPost.updateMany({
        where: { id: { in: left.map((t) => t.postId) } },
        data: { status: 'scheduled', version: { increment: 1 } },
      });
    }
  }
  const waited = (
    await tx.socialPostTarget.findMany({
      where: {
        accountId: hold.accountId,
        status: 'pending',
        post: { status: { in: ['scheduled', 'publishing'] }, scheduledFor: { lte: now } },
      },
      select: { id: true, postId: true, notBefore: true, post: { select: { scheduledFor: true } } },
      orderBy: { post: { scheduledFor: 'asc' } },
    })
  ).filter((t) => targetTime(t) <= now);
  const keepSince =
    opts.waiting === 'send'
      ? 0
      : now.getTime() - (opts.waiting === 'skip' ? settings.catchUpMinutes * 60_000 : DAY);
  const old = waited.filter((t) => t.post.scheduledFor.getTime() < keepSince);
  const send = waited.filter((t) => t.post.scheduledFor.getTime() >= keepSince);
  if (old.length)
    await tx.socialPostTarget.updateMany({
      where: { id: { in: old.map((t) => t.id) } },
      data: { status: 'skipped', error: NOT_SENT_PAUSED, notBefore: null },
    });
  // One after another: a burst right after a pause is what gets an account limited again.
  const gap = Math.max(settings.minIntervalMinutes, 1) * 60_000;
  const mine = new Set(send.map((t) => t.id));
  const taken = send.length
    ? (
        await tx.socialPostTarget.findMany({
          where: {
            accountId: hold.accountId,
            status: 'pending',
            post: {
              status: { in: ['scheduled', 'publishing'] },
              scheduledFor: { gt: now, lt: new Date(now.getTime() + 14 * DAY) },
            },
          },
          select: { id: true, notBefore: true, post: { select: { scheduledFor: true } } },
        })
      )
        .filter((t) => !mine.has(t.id))
        .map((t) => targetTime(t).getTime())
    : [];
  for (const t of send) {
    const at = nextFreeSlot(now.getTime(), taken, gap, Number.MAX_SAFE_INTEGER) ?? now.getTime();
    taken.push(at);
    await tx.socialPostTarget.update({
      where: { id: t.id },
      data: { attempts: 0, notBefore: at > now.getTime() ? new Date(at) : null },
    });
  }
  return {
    released: send.length,
    skipped: old.length,
    postIds: [...new Set(old.map((t) => t.postId))],
  };
}

/** Pauses whose wait is over, with the account they are on. */
export async function dueHolds(prisma: PrismaClient, now: Date) {
  return prisma.socialPublishingHold.findMany({
    where: { scope: 'account', resolvedAt: null, retryAt: { lte: now }, accountId: { not: null } },
    orderBy: { retryAt: 'asc' },
    take: 50,
  });
}

/** Posts waiting for, and left out by, each open pause on an account. */
export async function holdCounts(
  db: Tx | PrismaClient,
  hold: { accountId: string | null; createdAt: Date; resolvedAt: Date | null },
): Promise<{ waiting: number; skipped: number }> {
  if (!hold.accountId || hold.resolvedAt) return { waiting: 0, skipped: 0 };
  const [waiting, skipped] = await Promise.all([
    db.socialPostTarget.count({
      where: {
        accountId: hold.accountId,
        status: 'pending',
        post: { status: { in: ['scheduled', 'publishing'] }, scheduledFor: { lte: new Date() } },
      },
    }),
    db.socialPostTarget.count({
      where: {
        accountId: hold.accountId,
        status: 'skipped',
        updatedAt: { gte: hold.createdAt },
        error: { startsWith: PAUSED_PREFIX },
      },
    }),
  ]);
  return { waiting, skipped };
}

export async function auditRelease(
  tx: Tx,
  hold: { id: string; organizationId: string; scope: string; kind: string },
  r: ReleaseResult,
  note: string,
): Promise<void> {
  await appendAudit(tx, {
    organizationId: hold.organizationId,
    actorType: 'system',
    action: 'social_hold.resolved',
    entityType: 'social_publishing_hold',
    entityId: hold.id,
    metadata: {
      scope: hold.scope,
      kind: hold.kind,
      automatic: true,
      note,
      released: r.released,
      skipped: r.skipped,
    },
  });
}
