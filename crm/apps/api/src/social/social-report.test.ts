import type { SocialReportPost, SocialReportView } from '@flydesk/shared';
import { describe, expect, it } from 'vitest';
import { csvCell, localTime, reportCsv } from './social-report.csv.js';
import { reportPdf } from './social-report.pdf.js';
import { addUp, socialReportDays } from './social-report.service.js';

const DUBAI = 'Asia/Dubai';

describe('the days a report covers', () => {
  // 20:30 UTC on 9 March is already 00:30 on 10 March in Dubai.
  const now = new Date('2026-03-09T20:30:00Z');
  it('starts and ends the day at midnight in Dubai, not in UTC', () => {
    const d = socialReportDays({ period: 'daily' }, DUBAI, now);
    expect(d.today).toBe('2026-03-10');
    expect(d.current).toMatchObject({ from: '2026-03-10', to: '2026-03-10' });
    expect(d.current.start.toISOString()).toBe('2026-03-09T20:00:00.000Z');
    expect(d.current.end.toISOString()).toBe('2026-03-10T20:00:00.000Z');
    expect(d.previous.from).toBe('2026-03-09');
  });
  it('knows yesterday and the week from Monday', () => {
    expect(socialReportDays({ period: 'yesterday' }, DUBAI, now).current.from).toBe('2026-03-09');
    const week = socialReportDays({ period: 'weekly', date: '2026-03-15' }, DUBAI, now);
    expect(week.current).toMatchObject({ from: '2026-03-09', to: '2026-03-15' });
    expect(week.previous).toMatchObject({ from: '2026-03-02', to: '2026-03-08' });
  });
  it('compares a chosen range with the same number of days before it', () => {
    const d = socialReportDays({ period: 'custom', from: '2026-03-01', to: '2026-03-10' }, DUBAI);
    expect(d.previous).toMatchObject({ from: '2026-02-19', to: '2026-02-28' });
  });
});

describe('sums', () => {
  const part = (value: number | null, reason: 'permission' | null = null) => ({
    value,
    reason,
    partial: false,
  });
  it('never turns a missing figure into a number', () => {
    expect(addUp([part(null, 'permission')], part(0))).toEqual({
      value: null,
      reason: 'permission',
      partial: false,
    });
    expect(addUp([part(5), part(null, 'permission')], part(0))).toEqual({
      value: 5,
      reason: null,
      partial: true,
    });
  });
});

const zero = { value: 0, reason: null, partial: false, previous: 0, change: null };
const missing = {
  value: null,
  reason: 'not_supported' as const,
  partial: false,
  previous: null,
  change: null,
};
const figures = {
  published: { ...zero, value: 12, previous: 10, change: 20 },
  failed: zero,
  manual: zero,
  views: { ...zero, value: 1234567, partial: true },
  reach: missing,
  engagement: zero,
  followers: missing,
  messages: missing,
  leads: zero,
};
const report: SocialReportView = {
  period: 'daily',
  timeZone: DUBAI,
  from: '2026-03-10',
  to: '2026-03-10',
  previousFrom: '2026-03-09',
  previousTo: '2026-03-09',
  running: false,
  rows: [
    {
      platform: 'youtube',
      label: 'YouTube',
      connected: true,
      accounts: ['Channel'],
      figures,
      manualWaiting: 0,
      lastSyncedAt: '2026-03-10T21:00:00.000Z',
      syncError: null,
    },
  ],
  totals: figures,
  manualWaiting: 0,
  bucket: 'day',
  series: [
    { day: '2026-03-10', published: 12, failed: 0, manual: 0, views: 1234567, engagement: 0 },
  ],
  lastSyncedAt: '2026-03-10T21:00:00.000Z',
  generatedAt: '2026-03-10T21:30:00.000Z',
};
const none = { value: null, reason: 'not_supported' as const };
const post = (title: string): SocialReportPost => ({
  id: 't:1',
  platform: 'youtube',
  account: 'Channel',
  title,
  url: 'https://www.youtube.com/watch?v=1',
  status: 'published',
  scheduledAt: '2026-03-10T19:59:00.000Z',
  publishedAt: '2026-03-10T20:01:00.000Z',
  reason: null,
  metrics: {
    views: { value: 9, reason: null },
    reach: none,
    engagement: none,
    likes: none,
    comments: none,
    shares: none,
    saves: none,
    clicks: none,
  },
  lastSyncedAt: null,
});

describe('exports', () => {
  it('writes times in the report’s time zone', () => {
    expect(localTime('2026-03-10T20:01:00.000Z', DUBAI)).toBe('2026-03-11 00:01');
  });
  it('quotes cells and never lets text run as a formula', () => {
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell('+971')).toBe("'+971");
    expect(csvCell(-5)).toBe('-5');
  });
  it('says in words what is not available', () => {
    const text = reportCsv(report, [], 'summary').toString('utf8');
    expect(text.startsWith('\uFEFFPlatform,From,To,Published,')).toBe(true);
    expect(text).toContain('Not available from this platform');
    expect(text.split('\r\n')).toHaveLength(4);
    const posts = reportCsv(report, [post('=1+1')], 'posts').toString('utf8');
    expect(posts).toContain("'=1+1");
    expect(posts).toContain('2026-03-10 23:59,2026-03-11 00:01,9,Not available');
  });
  it('makes a PDF with Arabic titles and many posts', async () => {
    const rows = Array.from({ length: 80 }, (_, i) =>
      post(i % 2 ? `فلل جديدة في دبي ${String(i)}` : `New villas 🏙️ ${String(i)}`),
    );
    const pdf = await reportPdf(report, rows, 'Example');
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(10_000);
  });
});
