import { describe, expect, it } from 'vitest';
import { reportRange } from './report-period.js';

// Wednesday 16 Dec 2026, 02:00 in Dubai (UTC+4).
const NOW = new Date('2026-12-15T22:00:00Z');

describe('reportRange', () => {
  it('this month runs from the 1st in the viewer’s zone through today', () => {
    const r = reportRange('Asia/Dubai', 'this_month', {}, NOW);
    expect(r.start.toISOString()).toBe('2026-11-30T20:00:00.000Z');
    expect(r.end.toISOString()).toBe('2026-12-16T20:00:00.000Z');
    expect([r.from, r.to]).toEqual(['2026-12-01', '2026-12-16']);
  });

  it('last month is the whole previous month', () => {
    const r = reportRange('Asia/Dubai', 'last_month', {}, NOW);
    expect([r.from, r.to]).toEqual(['2026-11-01', '2026-11-30']);
    expect(r.end.toISOString()).toBe('2026-11-30T20:00:00.000Z');
  });

  it('last month in January is December of the year before', () => {
    const r = reportRange('UTC', 'last_month', {}, new Date('2027-01-10T12:00:00Z'));
    expect([r.from, r.to]).toEqual(['2026-12-01', '2026-12-31']);
  });

  it('quarter, year and the last 30 days', () => {
    expect(reportRange('Asia/Dubai', 'this_quarter', {}, NOW).from).toBe('2026-10-01');
    expect(reportRange('Asia/Dubai', 'this_year', {}, NOW).from).toBe('2026-01-01');
    const d = reportRange('Asia/Dubai', 'last_30_days', {}, NOW);
    expect([d.from, d.to]).toEqual(['2026-11-17', '2026-12-16']);
  });

  it('a custom period includes its last day in full', () => {
    const r = reportRange('Asia/Dubai', 'custom', { from: '2026-02-01', to: '2026-02-28' }, NOW);
    expect(r.start.toISOString()).toBe('2026-01-31T20:00:00.000Z');
    expect(r.end.toISOString()).toBe('2026-02-28T20:00:00.000Z');
    expect([r.from, r.to]).toEqual(['2026-02-01', '2026-02-28']);
  });
});
