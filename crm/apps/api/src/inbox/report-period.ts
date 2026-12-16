import type { ReportPeriod } from '@flydesk/shared';
import { zonedDay, zonedMidnight } from '../common/zoned.js';

export interface ReportRange {
  /** First instant in the period. */
  start: Date;
  /** First instant after it. */
  end: Date;
  /** First and last calendar day, YYYY-MM-DD in the time zone. */
  from: string;
  to: string;
}

const iso = (y: number, m: number, d: number) =>
  new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);

/**
 * The instants a report period covers in the viewer's time zone (ADR 0064). Periods that are
 * still running end tomorrow at midnight, so today counts in full.
 */
export function reportRange(
  tz: string,
  period: ReportPeriod,
  custom: { from?: string | undefined; to?: string | undefined } = {},
  now = new Date(),
): ReportRange {
  const t = zonedDay(tz, now);
  let a: { y: number; m: number; d: number };
  let b: { y: number; m: number; d: number } = t; // last day, inclusive
  switch (period) {
    case 'this_month':
      a = { y: t.y, m: t.m, d: 1 };
      break;
    case 'last_month':
      a = { y: t.y, m: t.m - 1, d: 1 };
      b = { y: t.y, m: t.m, d: 0 };
      break;
    case 'this_quarter':
      a = { y: t.y, m: t.m - (t.m % 3), d: 1 };
      break;
    case 'this_year':
      a = { y: t.y, m: 0, d: 1 };
      break;
    case 'last_30_days':
      a = { y: t.y, m: t.m, d: t.d - 29 };
      break;
    case 'custom': {
      const parse = (s: string | undefined, fallback: typeof t) => {
        const m = s ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(s) : null;
        return m ? { y: Number(m[1]), m: Number(m[2]) - 1, d: Number(m[3]) } : fallback;
      };
      a = parse(custom.from, t);
      b = parse(custom.to, t);
      break;
    }
  }
  const start = zonedMidnight(tz, a.y, a.m, a.d);
  const end = zonedMidnight(tz, b.y, b.m, b.d + 1);
  const first = new Date(Date.UTC(a.y, a.m, a.d));
  const last = new Date(Date.UTC(b.y, b.m, b.d));
  return {
    start,
    end,
    from: iso(first.getUTCFullYear(), first.getUTCMonth(), first.getUTCDate()),
    to: iso(last.getUTCFullYear(), last.getUTCMonth(), last.getUTCDate()),
  };
}
