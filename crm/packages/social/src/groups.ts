import { randomInt } from 'node:crypto';
import { COUNTRY_REGIONS, GROUP_SCORE_WEIGHTS, type GroupScoreBreakdown } from '@flydesk/shared';

/**
 * The pure parts of group automation (ADR 0054): relevance scoring, pacing publications within
 * the business's limits, and reference codes for lead attribution. No database or network here,
 * so the rules are tested directly and used the same way by the API (previews) and the worker
 * (every run, including each recurrence).
 */

const STOP = new Set(
  `a an and are as at be by for from has have in into is it its of on or our that the this to was
  we were will with you your us all any can more new now get just also than then there their them
  they which who what when where how why not no yes do does did so if out up via per`.split(/\s+/),
);

/** Lower-case word stems for keyword matching ("Investors," → "investor"). */
export function terms(...texts: (string | null | undefined)[]): Set<string> {
  const out = new Set<string>();
  for (const t of texts) {
    if (!t) continue;
    for (const raw of t.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
      if (raw.length < 2 || STOP.has(raw) || /^\d+$/.test(raw)) continue;
      const w = raw.length > 4 && raw.endsWith('ies') ? `${raw.slice(0, -3)}y` : raw;
      out.add(w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
    }
  }
  return out;
}

/** Overlap of two word sets, 0–100 (shared words ÷ the smaller set, capped). */
export function overlapScore(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  // Two or three shared topic words already make a strong match for short group descriptions.
  const base = Math.min(a.size, b.size, 4);
  return Math.min(100, Math.round((shared / base) * 100));
}

function expandCountries(codes: string[]): { set: Set<string>; worldwide: boolean } {
  const set = new Set<string>();
  let worldwide = false;
  for (const c of codes) {
    const u = c.toUpperCase();
    if (u === 'WW') worldwide = true;
    else for (const x of COUNTRY_REGIONS[u] ?? [u]) set.add(x);
  }
  return { set, worldwide };
}

/** 100 when a target country is a group country; 70 worldwide; 50 when either is unknown. */
export function geographyScore(target: string[], group: string[]): number {
  if (!target.length || !group.length) return 50;
  const t = expandCountries(target);
  const g = expandCountries(group);
  for (const c of t.set) if (g.set.has(c)) return 100;
  if (g.worldwide || t.worldwide) return 70;
  return 0;
}

export function languageScore(target: string[], group: string[]): number {
  if (!target.length || !group.length) return 50;
  const g = new Set(group.map((l) => l.toLowerCase()));
  return target.some((l) => g.has(l.toLowerCase())) ? 100 : 0;
}

export function activityScore(a: string): number {
  return a === 'high' ? 100 : a === 'medium' ? 70 : a === 'low' ? 30 : 50;
}

/**
 * Past results in the group: neutral without history; leads per post raise it, posts the
 * moderators rejected lower it twice as hard (quality before volume).
 */
export function historyScore(h: { published: number; rejected: number; leads: number }): number {
  const n = h.published + h.rejected;
  if (n === 0) return 50;
  const leadRate = h.published ? h.leads / h.published : 0;
  const rejectRate = h.rejected / n;
  return Math.max(0, Math.min(100, Math.round(50 + leadRate * 100 - rejectRate * 100)));
}

export function weightedScore(b: GroupScoreBreakdown): number {
  let sum = 0;
  for (const k of Object.keys(GROUP_SCORE_WEIGHTS) as (keyof GroupScoreBreakdown)[])
    sum += b[k] * GROUP_SCORE_WEIGHTS[k];
  return Math.round(sum / 100);
}

export interface ContentProfile {
  title: string;
  caption: string;
  hashtags: string;
  category: string | null;
  campaign: string | null;
  brand: string | null;
  targetCountries: string[];
  languages: string[];
  audience: string | null;
  products: string | null;
  objective: string | null;
  keywords: string | null;
}

export interface GroupProfile {
  name: string;
  categories: string[];
  audience: string | null;
  notes: string | null;
  countries: string[];
  languages: string[];
  activity: string;
}

/** Topic and audience match by shared words, for when no AI is set up. */
export function keywordMatch(
  c: ContentProfile,
  g: GroupProfile,
): { category: number; audience: number } {
  const topic = terms(
    c.title,
    c.caption,
    c.hashtags,
    c.category,
    c.campaign,
    c.products,
    c.keywords,
    c.objective,
  );
  const groupTopic = terms(g.name, g.categories.join(' '), g.notes);
  const people = terms(c.audience, c.products, c.category, c.keywords);
  const groupPeople = terms(g.audience, g.name, g.categories.join(' '));
  return {
    category: overlapScore(topic, groupTopic),
    audience: c.audience || g.audience ? overlapScore(people, groupPeople) : 50,
  };
}

export function breakdownFor(
  c: ContentProfile,
  g: GroupProfile,
  semantic: { category: number; audience: number },
  history: { published: number; rejected: number; leads: number },
): GroupScoreBreakdown {
  return {
    category: semantic.category,
    audience: semantic.audience,
    geography: geographyScore(c.targetCountries, g.countries),
    language: languageScore(c.languages, g.languages),
    activity: activityScore(g.activity),
    history: historyScore(history),
  };
}

// ───────────── Pacing ─────────────

export interface PaceLimits {
  maxPer24h: number;
  maxPerBatch: number;
  minIntervalMinutes: number;
  batchGapMinutes: number;
  maxPerCampaign: number;
}

export interface PaceItem {
  id: string;
  /** Limits count per scope (the platform). */
  scope: string;
  /** Not before this time (the group's own frequency). */
  notBefore?: number;
  /** This scope's own rolling 24-hour maximum (ADR 0058), instead of `limits.maxPer24h`. */
  max24h?: number;
}

const DAY = 86_400_000;

/**
 * Gives each group post a time from `start` on, in the given order (best first), so that on each
 * platform: two posts are at least `minIntervalMinutes` apart; at most `maxPerBatch` posts follow
 * each other before a pause of `batchGapMinutes`; no rolling 24 hours holds more than `maxPer24h`
 * (counting publications already planned or made, `existing`). Posts beyond `maxPerCampaign`, or
 * that do not fit within `horizonDays`, are dropped with the reason.
 */
export function distribute(
  items: PaceItem[],
  start: number,
  limits: PaceLimits,
  existing: Map<string, number[]>,
  horizonDays = 60,
): { planned: { id: string; at: number }[]; dropped: { id: string; reason: string }[] } {
  const planned: { id: string; at: number }[] = [];
  const dropped: { id: string; reason: string }[] = [];
  const gap = limits.minIntervalMinutes * 60_000;
  const pause = limits.batchGapMinutes * 60_000;
  const horizon = start + horizonDays * DAY;
  const scopes = new Map<string, number[]>();
  for (const [k, v] of existing)
    scopes.set(
      k,
      [...v].sort((a, b) => a - b),
    );
  let count = 0;
  for (const item of items) {
    if (count >= limits.maxPerCampaign) {
      dropped.push({
        id: item.id,
        reason: `Over this campaign's maximum of ${String(limits.maxPerCampaign)} groups.`,
      });
      continue;
    }
    const times = scopes.get(item.scope) ?? [];
    let t = Math.max(start, item.notBefore ?? start);
    let ok = false;
    for (let guard = 0; guard < 20_000 && t < horizon; guard++) {
      // 1. Minimum gap to every other post on the platform.
      const near = times.find((s) => Math.abs(s - t) < gap);
      if (near !== undefined) {
        t = near + gap;
        continue;
      }
      // 2. Batches: posts closer than the pause belong to one batch.
      const before = times.filter((s) => s < t).reverse();
      const after = times.filter((s) => s > t);
      let back = 0;
      let prev = t;
      for (const s of before) {
        if (prev - s < pause) {
          back++;
          prev = s;
        } else break;
      }
      let fwd = 0;
      let last = t;
      for (const s of after) {
        if (s - last < pause) {
          fwd++;
          last = s;
        } else break;
      }
      if (back + 1 > limits.maxPerBatch && before[0] !== undefined) {
        // The batch before is full: start after it.
        t = Math.max(before[0] + pause, t + 60_000);
        continue;
      }
      if (back + 1 + fwd > limits.maxPerBatch) {
        // Joining the next batch would make it too big: start after that one.
        t = Math.max(last + pause, t + 60_000);
        continue;
      }
      // 3. Rolling 24 hours: every 24-hour window holding t stays within the limit.
      const windowStarts = [t, ...times.filter((s) => s > t - DAY && s <= t)];
      const full = windowStarts.some(
        (w) =>
          times.filter((x) => x >= w && x < w + DAY).length + 1 > (item.max24h ?? limits.maxPer24h),
      );
      if (full) {
        const s = times.find((x) => x > t - DAY);
        t = s === undefined ? t + gap : Math.max(t + 60_000, s + DAY);
        continue;
      }
      ok = true;
      break;
    }
    if (!ok) {
      dropped.push({
        id: item.id,
        reason: `No room within the publishing limits in the next ${String(horizonDays)} days.`,
      });
      continue;
    }
    times.push(t);
    times.sort((a, b) => a - b);
    scopes.set(item.scope, times);
    planned.push({ id: item.id, at: t });
    count++;
  }
  return { planned, dropped };
}

// ───────────── Reference codes and tracked links ─────────────

const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function newRefCode(): string {
  let s = '';
  for (let i = 0; i < 6; i++) s += REF_ALPHABET.charAt(randomInt(REF_ALPHABET.length));
  return `SG-${s}`;
}

/** The link with UTM parameters naming the group platform and the post's reference code. */
export function trackedLink(url: string, kind: string, ref: string): string {
  try {
    const u = new URL(url);
    if (/(^|\.)wa\.me$|(^|\.)whatsapp\.com$/i.test(u.hostname)) {
      // WhatsApp links: the code goes at the end of the message the customer sends.
      const text = u.searchParams.get('text');
      u.searchParams.set('text', text ? `${text} (Ref ${ref})` : `Ref ${ref}`);
      return u.toString();
    }
    u.searchParams.set('utm_source', kind);
    u.searchParams.set('utm_medium', 'social_group');
    u.searchParams.set('utm_campaign', ref);
    return u.toString();
  } catch {
    return url;
  }
}
