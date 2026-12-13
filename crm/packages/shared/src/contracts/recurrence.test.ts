import { describe, expect, it } from 'vitest';
import {
  nextOccurrence,
  occurrencesBetween,
  recurrenceSchema,
  shortestGapMinutes,
} from './recurrence.js';

const DUBAI = 'Asia/Dubai';
const rule = (r: Record<string, unknown>) =>
  recurrenceSchema.parse({ times: ['09:00'], startDate: '2027-01-04', ...r });
const iso = (d: Date | null) => d?.toISOString() ?? null;

describe('recurring schedules (ADR 0051)', () => {
  it('runs daily at several Dubai times, from the start date', () => {
    const r = rule({ freq: 'daily', times: ['18:00', '09:00'] });
    const runs = occurrencesBetween(
      r,
      DUBAI,
      new Date('2027-01-01T00:00:00Z'),
      new Date('2027-01-06T00:00:00Z'),
    );
    // 09:00 Dubai = 05:00 UTC; 18:00 Dubai = 14:00 UTC.
    expect(runs.map(iso)).toEqual([
      '2027-01-04T05:00:00.000Z',
      '2027-01-04T14:00:00.000Z',
      '2027-01-05T05:00:00.000Z',
      '2027-01-05T14:00:00.000Z',
    ]);
  });

  it('runs every third day', () => {
    const r = rule({ freq: 'daily', interval: 3 });
    const runs = occurrencesBetween(
      r,
      DUBAI,
      new Date('2027-01-04T00:00:00Z'),
      new Date('2027-01-14T00:00:00Z'),
    );
    expect(runs.map((d) => d.toISOString().slice(0, 10))).toEqual([
      '2027-01-04',
      '2027-01-07',
      '2027-01-10',
      '2027-01-13',
    ]);
  });

  it('runs every n hours from the anchor time', () => {
    const r = rule({ freq: 'hourly', interval: 6, times: ['08:00'] });
    expect(iso(nextOccurrence(r, DUBAI, new Date('2027-01-04T05:30:00Z')))).toBe(
      '2027-01-04T10:00:00.000Z',
    );
  });

  it('runs on chosen weekdays, every other week', () => {
    // 2027-01-04 is a Monday.
    const r = rule({ freq: 'weekly', interval: 2, weekdays: [1, 4] });
    const runs = occurrencesBetween(
      r,
      DUBAI,
      new Date('2027-01-01T00:00:00Z'),
      new Date('2027-02-01T00:00:00Z'),
    );
    expect(runs.map((d) => d.toISOString().slice(0, 10))).toEqual([
      '2027-01-04',
      '2027-01-07',
      '2027-01-18',
      '2027-01-21',
    ]);
  });

  it('runs monthly, on the last day of shorter months for day 31', () => {
    const r = rule({ freq: 'monthly', monthDays: [31], startDate: '2027-01-01' });
    const runs = occurrencesBetween(
      r,
      DUBAI,
      new Date('2027-01-01T00:00:00Z'),
      new Date('2027-05-01T00:00:00Z'),
    );
    expect(runs.map((d) => d.toISOString().slice(0, 10))).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
    ]);
  });

  it('stops at the end date and after the maximum number of runs', () => {
    const ended = rule({ freq: 'daily', endDate: '2027-01-05' });
    expect(nextOccurrence(ended, DUBAI, new Date('2027-01-05T06:00:00Z'))).toBeNull();
    const capped = rule({ freq: 'daily', maxRuns: 2 });
    expect(nextOccurrence(capped, DUBAI, new Date('2027-01-01T00:00:00Z'), 2)).toBeNull();
    expect(nextOccurrence(capped, DUBAI, new Date('2027-01-01T00:00:00Z'), 1)).not.toBeNull();
  });

  it('keeps local wall-clock time across a daylight-saving change', () => {
    const r = rule({ freq: 'daily', startDate: '2027-03-27', times: ['10:00'] });
    const runs = occurrencesBetween(
      r,
      'Europe/London',
      new Date('2027-03-27T00:00:00Z'),
      new Date('2027-03-30T00:00:00Z'),
    );
    expect(runs.map(iso)).toEqual([
      '2027-03-27T10:00:00.000Z',
      '2027-03-28T09:00:00.000Z',
      '2027-03-29T09:00:00.000Z',
    ]);
  });

  it('reports the shortest gap for posting-limit checks', () => {
    expect(shortestGapMinutes(rule({ freq: 'daily', times: ['09:00', '09:30'] }))).toBe(30);
    expect(shortestGapMinutes(rule({ freq: 'hourly', interval: 2 }))).toBe(120);
  });

  it('refuses an end before the start', () => {
    expect(
      recurrenceSchema.safeParse({
        freq: 'daily',
        times: ['09:00'],
        startDate: '2027-01-04',
        endDate: '2027-01-01',
      }).success,
    ).toBe(false);
  });
});
