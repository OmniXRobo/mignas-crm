import { describe, expect, it } from 'vitest';
import { dayAndWeekStart, validTimeZone } from './zoned.js';

describe('dayAndWeekStart', () => {
  it('Dubai (UTC+4): Thursday 3 Dec 2026 01:30 local', () => {
    const at = new Date('2026-12-02T21:30:00Z');
    const { day, week } = dayAndWeekStart('Asia/Dubai', at);
    expect(day.toISOString()).toBe('2026-12-02T20:00:00.000Z');
    expect(week.toISOString()).toBe('2026-11-29T20:00:00.000Z');
  });

  it('a Monday is its own week start; UTC', () => {
    const { day, week } = dayAndWeekStart('UTC', new Date('2026-11-30T10:00:00Z'));
    expect(day.toISOString()).toBe('2026-11-30T00:00:00.000Z');
    expect(week.toISOString()).toBe('2026-11-30T00:00:00.000Z');
  });

  it('London across the clocks going back (Sunday 25 Oct 2026)', () => {
    const { day, week } = dayAndWeekStart('Europe/London', new Date('2026-10-25T12:00:00Z'));
    expect(day.toISOString()).toBe('2026-10-24T23:00:00.000Z');
    expect(week.toISOString()).toBe('2026-10-18T23:00:00.000Z');
  });

  it('knows real zones', () => {
    expect(validTimeZone('Asia/Dubai')).toBe(true);
    expect(validTimeZone('Mars/Olympus')).toBe(false);
  });
});
