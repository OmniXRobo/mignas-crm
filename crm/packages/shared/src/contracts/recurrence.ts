import { z } from 'zod';

/**
 * Recurring schedules for social posts (ADR 0051). A rule is wall-clock based: "every 2 days at
 * 09:00 and 18:00 Dubai time" stays at 09:00 and 18:00 local time whatever the UTC offset does.
 * Pure functions: the worker (making posts), the API (validation, calendar) and the screen
 * (preview) all compute the same instants.
 */

export const RECURRENCE_FREQS = ['hourly', 'daily', 'weekly', 'monthly'] as const;
export type RecurrenceFreq = (typeof RECURRENCE_FREQS)[number];

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM, e.g. 09:30.');
const ymd = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Use YYYY-MM-DD.');

export const recurrenceSchema = z
  .object({
    freq: z.enum(RECURRENCE_FREQS),
    /** Every n hours, days, weeks or months. */
    interval: z.number().int().min(1).max(365).default(1),
    /**
     * Local times of day. Hourly rules use only the first one, as the anchor of the first run on
     * the start date.
     */
    times: z
      .array(hhmm)
      .min(1, 'Add at least one time.')
      .max(24)
      .transform((t) => [...new Set(t)].sort()),
    /** Weekly: 0 = Sunday … 6 = Saturday. Empty = the start date's weekday. */
    weekdays: z
      .array(z.number().int().min(0).max(6))
      .max(7)
      .default([])
      .transform((d) => [...new Set(d)].sort()),
    /** Monthly: days of the month; 31 means the last day in shorter months. */
    monthDays: z
      .array(z.number().int().min(1).max(31))
      .max(31)
      .default([])
      .transform((d) => [...new Set(d)].sort((a, b) => a - b)),
    startDate: ymd,
    /** Last local date that may have a run; empty = until stopped or maxRuns. */
    endDate: ymd.nullable().default(null),
    /** Stop after this many runs; null = until stopped (or the end date). */
    maxRuns: z.number().int().min(1).max(10_000).nullable().default(null),
  })
  .superRefine((r, ctx) => {
    if (r.endDate && r.endDate < r.startDate)
      ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'End after the start date.' });
  });
export type RecurrenceRule = z.output<typeof recurrenceSchema>;
export type RecurrenceInput = z.input<typeof recurrenceSchema>;

const DAY = 86_400_000;

/** Local calendar parts of an instant in a zone. */
export function zonedParts(
  d: Date,
  timeZone: string,
): { year: number; month: number; day: number; hour: number; minute: number } {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(d);
  const get = (t: string) => Number(f.find((p) => p.type === t)?.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
  };
}

/** Wall-clock time in a zone → UTC instant (two passes settle DST edges). */
export function zonedTimeToUtc(
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
  tz: string,
): Date {
  let guess = Date.UTC(y, mo - 1, d, h, mi);
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(new Date(guess), tz);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    guess += Date.UTC(y, mo - 1, d, h, mi) - asUtc;
  }
  return new Date(guess);
}

/** Days since 1970-01-01 of a local date. */
function dayNumber(y: number, m: number, d: number): number {
  return Math.floor(Date.UTC(y, m - 1, d) / DAY);
}

function parseYmd(s: string): { y: number; m: number; d: number } {
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  return { y, m, d };
}

function fromDayNumber(n: number): { y: number; m: number; d: number; weekday: number } {
  const dt = new Date(n * DAY);
  return {
    y: dt.getUTCFullYear(),
    m: dt.getUTCMonth() + 1,
    d: dt.getUTCDate(),
    weekday: dt.getUTCDay(),
  };
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function hm(t: string): [number, number] {
  return t.split(':').map(Number) as [number, number];
}

/** Does this local date carry runs under the rule (ignoring times, end date and max runs)? */
function dayMatches(rule: RecurrenceRule, day: number, start: number): boolean {
  if (day < start) return false;
  const { y, m, d, weekday } = fromDayNumber(day);
  const s = fromDayNumber(start);
  switch (rule.freq) {
    case 'hourly':
      return true;
    case 'daily':
      return (day - start) % rule.interval === 0;
    case 'weekly': {
      const days = rule.weekdays.length ? rule.weekdays : [s.weekday];
      // Weeks start on Sunday, counted from the start date's week.
      const weekIndex = Math.floor((day - weekday - (start - s.weekday)) / 7);
      return weekIndex % rule.interval === 0 && days.includes(weekday);
    }
    case 'monthly': {
      const monthIndex = (y - s.y) * 12 + (m - s.m);
      if (monthIndex % rule.interval !== 0) return false;
      const wanted = rule.monthDays.length ? rule.monthDays : [s.d];
      const last = daysInMonth(y, m);
      return wanted.some((w) => Math.min(w, last) === d);
    }
  }
}

/**
 * The first run strictly after `after`, or null when the rule has ended. `runsSoFar` counts runs
 * already made, for `maxRuns`.
 */
export function nextOccurrence(
  rule: RecurrenceRule,
  timeZone: string,
  after: Date,
  runsSoFar = 0,
): Date | null {
  if (rule.maxRuns !== null && runsSoFar >= rule.maxRuns) return null;
  const s = parseYmd(rule.startDate);
  const start = dayNumber(s.y, s.m, s.d);
  const end = rule.endDate
    ? (() => {
        const e = parseYmd(rule.endDate);
        return dayNumber(e.y, e.m, e.d);
      })()
    : null;
  const withinEnd = (at: Date) => {
    if (end === null) return true;
    const p = zonedParts(at, timeZone);
    return dayNumber(p.year, p.month, p.day) <= end;
  };

  if (rule.freq === 'hourly') {
    const [h, mi] = hm(rule.times[0] ?? '00:00');
    const anchor = zonedTimeToUtc(s.y, s.m, s.d, h, mi, timeZone).getTime();
    const step = rule.interval * 3_600_000;
    let n = after.getTime() < anchor ? 0 : Math.floor((after.getTime() - anchor) / step) + 1;
    if (n < 0) n = 0;
    const at = new Date(anchor + n * step);
    return withinEnd(at) ? at : null;
  }

  const a = zonedParts(after, timeZone);
  const from = Math.max(start, dayNumber(a.year, a.month, a.day));
  // Monthly rules with a long interval need the longest walk: 365 × 31 days covers them.
  const limit = rule.freq === 'monthly' ? 31 * 12 * rule.interval + 62 : 7 * rule.interval + 400;
  for (let day = from; day <= from + limit; day++) {
    if (end !== null && day > end) return null;
    if (!dayMatches(rule, day, start)) continue;
    const { y, m, d } = fromDayNumber(day);
    for (const t of rule.times) {
      const [h, mi] = hm(t);
      const at = zonedTimeToUtc(y, m, d, h, mi, timeZone);
      if (at.getTime() > after.getTime()) return at;
    }
  }
  return null;
}

/** Runs in [from, to), at most `limit` of them (calendar and previews). */
export function occurrencesBetween(
  rule: RecurrenceRule,
  timeZone: string,
  from: Date,
  to: Date,
  runsSoFar = 0,
  limit = 500,
): Date[] {
  const out: Date[] = [];
  let cursor = new Date(from.getTime() - 1);
  let runs = runsSoFar;
  while (out.length < limit) {
    const next = nextOccurrence(rule, timeZone, cursor, runs);
    if (!next || next.getTime() >= to.getTime()) break;
    out.push(next);
    cursor = next;
    runs++;
  }
  return out;
}

/** The shortest gap between two runs of the rule, in minutes (compliance check on save). */
export function shortestGapMinutes(rule: RecurrenceRule): number {
  if (rule.freq === 'hourly') return rule.interval * 60;
  if (rule.times.length > 1) {
    const mins = rule.times.map((t) => {
      const [h, m] = hm(t);
      return h * 60 + m;
    });
    let gap = Infinity;
    for (let i = 1; i < mins.length; i++) gap = Math.min(gap, (mins[i] ?? 0) - (mins[i - 1] ?? 0));
    return gap;
  }
  if (rule.freq === 'daily') return rule.interval * 1440;
  if (rule.freq === 'weekly') {
    const days = rule.weekdays.length > 1 ? rule.weekdays : null;
    if (!days) return rule.interval * 7 * 1440;
    let gap = Infinity;
    for (let i = 1; i < days.length; i++)
      gap = Math.min(gap, ((days[i] ?? 0) - (days[i - 1] ?? 0)) * 1440);
    return gap;
  }
  return 28 * 1440;
}
