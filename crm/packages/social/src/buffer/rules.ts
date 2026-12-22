import { createHash } from 'node:crypto';
import {
  type BufferMode,
  type BufferWindowUsage,
  type SocialBufferLimits,
  usageLevel,
  zonedParts,
  zonedTimeToUtc,
} from '@flydesk/shared';
import type { BufferRateWindows, BufferShareMode } from './client.js';

/**
 * The decisions of the X-through-Buffer queue (ADR 0070), kept free of the database so they are
 * tested on their own: how much of Buffer's allowance is left, whether a request may be spent,
 * which Buffer mode a post goes with, and when to look again.
 */

export const WINDOW_MS = { '15m': 900_000, '24h': 86_400_000, '30d': 2_592_000_000 } as const;
export type WindowName = keyof typeof WINDOW_MS;
export const WINDOWS: WindowName[] = ['15m', '24h', '30d'];

/** Stored Buffer report: remaining and reset time per window, and when it was read. */
export interface StoredProviderLimits {
  windows?: Partial<
    Record<WindowName, { remaining: number | null; resetAt: string | null; quota: number | null }>
  >;
  at?: string;
}

export function storeProviderLimits(w: BufferRateWindows, now: Date): StoredProviderLimits {
  const windows: NonNullable<StoredProviderLimits['windows']> = {};
  for (const name of WINDOWS) {
    const x = w[name];
    if (!x) continue;
    windows[name] = {
      remaining: x.remaining,
      resetAt:
        x.resetSeconds !== null
          ? new Date(now.getTime() + x.resetSeconds * 1000).toISOString()
          : null,
      quota: x.quota,
    };
  }
  return { windows, at: now.toISOString() };
}

/** The 30-day allowance: per connected channel, up to the organization's cap. */
export function monthlyAllowance(limits: SocialBufferLimits, channels: number): number {
  return Math.min(limits.requestsCap30d, limits.requestsPerChannel30d * Math.max(1, channels));
}

/**
 * Usage per window. The CRM counts its own requests; when Buffer reported what is left and that
 * report has not reset yet, the smaller of the two counts (Buffer's numbers include requests made
 * with the same key outside the CRM).
 */
export function windowUsage(
  used: Record<WindowName, number>,
  limits: SocialBufferLimits,
  channels: number,
  provider: StoredProviderLimits,
  now: Date,
): BufferWindowUsage[] {
  const limitOf: Record<WindowName, number> = {
    '15m': limits.requestsPer15m,
    '24h': limits.requestsPer24h,
    '30d': monthlyAllowance(limits, channels),
  };
  return WINDOWS.map((w) => {
    const limit = limitOf[w];
    const p = provider.windows?.[w];
    const fresh = Boolean(p?.resetAt && new Date(p.resetAt).getTime() > now.getTime());
    const providerRemaining =
      fresh && p?.remaining !== null && p?.remaining !== undefined ? p.remaining : null;
    const local = Math.max(0, limit - used[w]);
    const remaining = providerRemaining !== null ? Math.min(local, providerRemaining) : local;
    const percent = limit ? Math.min(100, Math.round(((limit - remaining) / limit) * 100)) : 100;
    return {
      window: w,
      used: used[w],
      limit,
      providerRemaining,
      resetsAt: fresh ? (p?.resetAt ?? null) : null,
      remaining,
      percent,
      level: usageLevel(percent),
    };
  });
}

export type RequestKind =
  /** Sending a post (uploads and createPost): never eats into the reserve. */
  | 'submit'
  /** Status checks, cancellations, connection tests: may use the reserve. */
  | 'essential'
  /** Channel refreshes and queue counts: stop at the pause level. */
  | 'optional';

/**
 * Whether `cost` requests of this kind may be spent now. The reserve (a share of each window)
 * stays for status checks and tests; optional reads stop at the pause level; nothing is spent on
 * the last request of a window, so the CRM never makes Buffer refuse it (and with credits, never
 * makes Buffer charge one).
 */
export function mayRequest(
  windows: BufferWindowUsage[],
  limits: SocialBufferLimits,
  kind: RequestKind,
  cost = 1,
): { ok: boolean; reason: string | null } {
  for (const w of windows) {
    const reserve = Math.ceil((w.limit * limits.reservePercent) / 100);
    const floor = kind === 'submit' ? Math.max(1, reserve) : 1;
    if (w.remaining - cost < floor)
      return {
        ok: false,
        reason:
          kind === 'submit'
            ? `Buffer's ${w.window} allowance is nearly used (${String(w.remaining)} of ${String(w.limit)} requests left, ${String(reserve)} kept for status checks).`
            : `Buffer's ${w.window} allowance is used up (${String(w.remaining)} left).`,
      };
    if (kind === 'optional' && w.percent >= limits.pauseOptionalAtPercent)
      return {
        ok: false,
        reason: `Optional Buffer reads are paused at ${String(limits.pauseOptionalAtPercent)} % of the ${w.window} allowance.`,
      };
  }
  return { ok: true, reason: null };
}

/** When the tightest exhausted window frees up again (for a delay note). */
export function nextWindowReset(windows: BufferWindowUsage[], now: Date): Date {
  const resets = windows
    .filter((w) => w.resetsAt)
    .map((w) => new Date(w.resetsAt ?? 0).getTime())
    .filter((t) => t > now.getTime());
  return new Date(resets.length ? Math.min(...resets) : now.getTime() + 15 * 60_000);
}

/** Within this much of its time a post is shared now instead of scheduled. */
export const SHARE_NOW_MS = 60_000;

/** The Buffer mode for a job (createPost `mode`) and the time to send with it. */
export function shareMode(
  mode: BufferMode,
  dueAt: Date,
  now: Date,
): { mode: BufferShareMode; dueAt: string | null } {
  if (mode === 'queue') return { mode: 'addToQueue', dueAt: null };
  if (mode === 'next') return { mode: 'shareNext', dueAt: null };
  if (dueAt.getTime() - now.getTime() <= SHARE_NOW_MS) return { mode: 'shareNow', dueAt: null };
  // The CRM keeps instants in UTC; Buffer takes ISO 8601 UTC. A Dubai time entered on screen was
  // already converted (Asia/Dubai is UTC+4 all year).
  return { mode: 'customScheduled', dueAt: dueAt.toISOString() };
}

/** Is the job ready to go to Buffer? Exact times go ahead by the lookahead; queue modes when due. */
export function readyToSubmit(
  mode: BufferMode,
  dueAt: Date,
  now: Date,
  limits: SocialBufferLimits,
): boolean {
  if (mode === 'exact') return dueAt.getTime() <= now.getTime() + limits.lookaheadMinutes * 60_000;
  return dueAt.getTime() <= now.getTime();
}

/** Growing pause between tries: 2, 4, 8, … minutes up to an hour, with a little jitter. */
export function backoffMs(attempts: number, random = Math.random): number {
  const base = Math.min(60, 2 ** Math.max(1, attempts)) * 60_000;
  return Math.round(base * (1 + random() * 0.2));
}

/**
 * When to ask Buffer about a scheduled post again. Before its time: just after it. After it: 2,
 * 5, 15, 30, 60 minutes, then every few hours, three times slower near the allowance. No
 * minute-by-minute polling.
 */
export function nextCheckAt(due: Date, now: Date, checks: number, slow: boolean): Date {
  if (due.getTime() > now.getTime()) return new Date(due.getTime() + 2 * 60_000);
  const steps = [2, 5, 15, 30, 60, 180, 360];
  const minutes = (steps[Math.min(checks, steps.length - 1)] ?? 360) * (slow ? 3 : 1);
  return new Date(now.getTime() + minutes * 60_000);
}

/** Overdue this long without Buffer confirming, the post needs a person. */
export const CONFIRM_DEADLINE_MS = 24 * 3_600_000;

/** What Buffer's post status means for the CRM. */
export function mapBufferStatus(
  status: string | null,
): 'published' | 'failed' | 'pending' | 'review' {
  const s = (status ?? '').toLowerCase();
  if (s === 'sent') return 'published';
  if (s === 'error') return 'failed';
  if (s === 'draft' || s === 'needs_approval' || s === 'needsapproval') return 'review';
  return 'pending';
}

const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

/** Same text and the same files give the same hash (duplicate checks). */
export function contentHash(text: string, thread: string[], media: string[]): string {
  return createHash('sha256')
    .update(JSON.stringify([norm(text), thread.map(norm), [...media].sort()]))
    .digest('hex');
}

/** The local day (in the business's time zone) an instant falls on, as UTC bounds. */
export function dayBounds(at: Date, timeZone: string): { start: Date; end: Date } {
  const p = zonedParts(at, timeZone);
  const start = zonedTimeToUtc(p.year, p.month, p.day, 0, 0, timeZone);
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  const end = zonedTimeToUtc(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
    0,
    0,
    timeZone,
  );
  return { start, end };
}

/**
 * Spam-like text: the same hashtag many times, a wall of hashtags, or long runs of one character.
 * Such posts wait for a person instead of going out.
 */
export function spamReason(text: string, label = 'X'): string | null {
  const tags = text.match(/#[\p{L}\p{N}_]+/gu) ?? [];
  if (tags.length > 10)
    return `The post has ${String(tags.length)} hashtags; ${label} treats many hashtags as spam.`;
  const seen = new Map<string, number>();
  for (const t of tags) seen.set(t.toLowerCase(), (seen.get(t.toLowerCase()) ?? 0) + 1);
  for (const [t, n] of seen) if (n >= 3) return `${t} is repeated ${String(n)} times.`;
  if (/(.)\1{14,}/u.test(text)) return 'The post repeats one character many times.';
  return null;
}
