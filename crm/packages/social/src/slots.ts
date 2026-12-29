import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@flydesk/db';
import {
  composeCaption,
  type SocialDuplicate,
  type SocialPlatform,
  type SocialPublishingSettings,
  occurrencesBetween,
  recurrenceSchema,
} from '@flydesk/shared';

/**
 * Free times and repeated posts (ADR 0074). Before a post is scheduled, and again when it is
 * about to be queued, the CRM looks at what already goes to the same accounts: a time that is
 * taken moves to the next free one, and the same post within the duplicate window is reported.
 */

type Db = Prisma.TransactionClient | PrismaClient;

const MINUTE = 60_000;
/** Two posts on one account are always at least this far apart, whatever the posting rules say. */
export const MIN_SLOT_GAP_MINUTES = 1;
/** A free time is looked for this far ahead. */
const SEARCH_DAYS = 14;

/** Post statuses that never reach the account: they take no time and repeat nothing. */
export const GONE_POST_STATUSES = ['rejected', 'failed', 'draft_failed'];

/**
 * The first time at or after `at` that is at least `gapMs` away from every taken time, or null
 * when there is none before `until`.
 */
export function nextFreeSlot(
  at: number,
  taken: number[],
  gapMs: number,
  until = at + SEARCH_DAYS * 86_400_000,
): number | null {
  const sorted = [...taken].sort((a, b) => a - b);
  let t = at;
  for (const x of sorted) {
    if (x <= t - gapMs) continue;
    if (x >= t + gapMs) break;
    t = x + gapMs;
  }
  return t <= until ? t : null;
}

/** Text compared without case, spacing or invisible characters. */
export function normalCaption(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** The same text with the same files, whichever library item it came from. */
export function postFingerprint(caption: string, mediaSha256: string[]): string {
  return createHash('sha256')
    .update(JSON.stringify([normalCaption(caption), [...mediaSha256].sort()]))
    .digest('hex');
}

export interface TakenTime {
  accountId: string;
  at: Date;
  title: string;
  contentId: string | null;
  fingerprint: string | null;
  published: boolean;
}

interface Ignore {
  scheduleId?: string | null;
  postId?: string | null;
}

/** When a target goes (or went) out: its own time when it was moved, else its post's. */
export const targetTime = (t: { notBefore: Date | null; post: { scheduledFor: Date } }): Date =>
  t.notBefore && t.notBefore > t.post.scheduledFor ? t.notBefore : t.post.scheduledFor;

/** Posts already on these accounts, or on their way to them, between two times. */
export async function takenByPosts(
  db: Db,
  organizationId: string,
  accountIds: string[],
  from: Date,
  to: Date,
  ignore: Ignore = {},
): Promise<TakenTime[]> {
  if (!accountIds.length) return [];
  const rows = await db.socialPostTarget.findMany({
    where: {
      organizationId,
      accountId: { in: accountIds },
      status: { in: ['pending', 'published'] },
      OR: [{ post: { scheduledFor: { gt: from, lt: to } } }, { notBefore: { gt: from, lt: to } }],
      post: {
        status: { notIn: GONE_POST_STATUSES },
        ...(ignore.postId ? { id: { not: ignore.postId } } : {}),
        ...(ignore.scheduleId
          ? { OR: [{ scheduleId: null }, { scheduleId: { not: ignore.scheduleId } }] }
          : {}),
      },
    },
    select: {
      accountId: true,
      status: true,
      notBefore: true,
      fingerprint: true,
      post: { select: { scheduledFor: true, contentId: true, brief: true } },
    },
    take: 5000,
  });
  return rows
    .map((r) => ({
      accountId: r.accountId,
      at: targetTime(r),
      title: r.post.brief,
      contentId: r.post.contentId,
      fingerprint: r.fingerprint,
      published: r.status === 'published',
    }))
    .filter((r) => r.at > from && r.at < to);
}

/** Runs of schedules that are not posts yet, on these accounts, between two times. */
export async function takenBySchedules(
  db: Db,
  organizationId: string,
  accountIds: string[],
  from: Date,
  to: Date,
  ignore: Ignore = {},
): Promise<TakenTime[]> {
  if (!accountIds.length) return [];
  const wanted = new Set(accountIds);
  const [schedules, groups] = await Promise.all([
    db.socialSchedule.findMany({
      where: {
        organizationId,
        status: { in: ['active', 'awaiting_approval'] },
        ...(ignore.scheduleId ? { id: { not: ignore.scheduleId } } : {}),
      },
      include: { content: { include: { media: { select: { sha256: true } } } } },
      orderBy: { createdAt: 'desc' },
      take: 1000,
    }),
    db.socialPublishingGroup.findMany({
      where: { organizationId, deletedAt: null },
      select: { id: true, accountIds: true },
    }),
  ]);
  const inGroup = new Map(groups.map((g) => [g.id, g.accountIds]));
  const out: TakenTime[] = [];
  for (const s of schedules) {
    const accounts = [
      ...new Set([...s.accountIds, ...s.groupIds.flatMap((g) => inGroup.get(g) ?? [])]),
    ].filter((a) => wanted.has(a));
    if (!accounts.length) continue;
    const runs: Date[] = [];
    if (s.kind === 'recurring') {
      const rule = recurrenceSchema.safeParse(s.recurrence);
      if (rule.success && (s.nextRunAt ?? from) < to)
        runs.push(
          ...occurrencesBetween(
            rule.data,
            s.timeZone,
            new Date(Math.max((s.nextRunAt ?? from).getTime(), from.getTime()) - 1),
            to,
            s.runCount,
            500,
          ),
        );
    } else {
      const at = s.nextRunAt ?? (s.status === 'awaiting_approval' ? s.startAt : null);
      if (at) runs.push(at);
    }
    const turn = [s.contentId, ...s.rotationContentIds];
    for (const [i, at] of runs.entries()) {
      if (at <= from || at >= to) continue;
      const contentId = turn[(s.runCount + i) % turn.length] ?? s.contentId;
      const own = contentId === s.contentId;
      const overrides = Array.isArray(s.captions)
        ? (s.captions as { accountId?: string; caption?: string }[])
        : [];
      for (const accountId of accounts)
        out.push({
          accountId,
          at,
          title: s.name ?? s.content.title,
          contentId,
          fingerprint: own
            ? postFingerprint(
                overrides.find((c) => c.accountId === accountId)?.caption ??
                  composeCaption(s.content),
                s.content.media.map((m) => m.sha256),
              )
            : null,
          published: false,
        });
    }
  }
  return out;
}

export interface SlotRequest {
  organizationId: string;
  accounts: { id: string; name: string; platform: SocialPlatform }[];
  at: Date;
  settings: SocialPublishingSettings;
  ignore?: Ignore;
}

/**
 * The time a post to several accounts can go out: the time asked for, or the next one that keeps
 * the gap between posts on every one of them.
 */
export async function findSlot(
  db: Db,
  q: SlotRequest,
): Promise<
  | { free: true }
  | { free: false; to: Date; gapMinutes: number; accountName: string }
  | { free: false; to: null; gapMinutes: number; accountName: string }
> {
  const gapMinutes = Math.max(q.settings.minIntervalMinutes, MIN_SLOT_GAP_MINUTES);
  const gap = gapMinutes * MINUTE;
  const from = new Date(q.at.getTime() - gap);
  const to = new Date(q.at.getTime() + SEARCH_DAYS * 86_400_000 + gap);
  const ids = q.accounts.map((a) => a.id);
  const taken = [
    ...(await takenByPosts(db, q.organizationId, ids, from, to, q.ignore)),
    ...(await takenBySchedules(db, q.organizationId, ids, from, to, q.ignore)),
  ];
  const clash = taken
    .filter((t) => Math.abs(t.at.getTime() - q.at.getTime()) < gap)
    .sort((a, b) => a.at.getTime() - b.at.getTime())[0];
  if (!clash) return { free: true };
  const accountName = q.accounts.find((a) => a.id === clash.accountId)?.name ?? '';
  const slot = nextFreeSlot(
    q.at.getTime(),
    taken.map((t) => t.at.getTime()),
    gap,
  );
  return { free: false, to: slot === null ? null : new Date(slot), gapMinutes, accountName };
}

/** Where the same post already goes to these accounts within the duplicate window. */
export async function findDuplicates(
  db: Db,
  q: SlotRequest & {
    contentId: string;
    /** The fingerprint of the text and files each account gets. */
    fingerprints: Map<string, string>;
  },
): Promise<SocialDuplicate[]> {
  if (q.settings.duplicateWindowHours <= 0) return [];
  const window = q.settings.duplicateWindowHours * 3_600_000;
  const from = new Date(q.at.getTime() - window);
  const to = new Date(q.at.getTime() + window);
  const ids = q.accounts.map((a) => a.id);
  const near = [
    ...(await takenByPosts(db, q.organizationId, ids, from, to, q.ignore)),
    ...(await takenBySchedules(db, q.organizationId, ids, from, to, q.ignore)),
  ].filter(
    (t) =>
      t.contentId === q.contentId ||
      (t.fingerprint !== null && t.fingerprint === q.fingerprints.get(t.accountId)),
  );
  const out: SocialDuplicate[] = [];
  for (const a of q.accounts) {
    const mine = near
      .filter((t) => t.accountId === a.id)
      .sort(
        (x, y) =>
          Math.abs(x.at.getTime() - q.at.getTime()) - Math.abs(y.at.getTime() - q.at.getTime()),
      )[0];
    if (mine)
      out.push({
        accountId: a.id,
        accountName: a.name,
        platform: a.platform,
        title: mine.title,
        at: mine.at.toISOString(),
        state: mine.published ? 'published' : 'waiting',
      });
  }
  return out;
}
