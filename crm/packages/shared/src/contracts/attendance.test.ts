import { describe, expect, it } from 'vitest';
import {
  attendanceListQuerySchema,
  attendanceSettingsSchema,
  clockMinutes,
  daysBetween,
  distanceMetres,
  geofenceCheck,
  isTileTemplate,
  leaveCreateSchema,
  localParts,
  monthlyQuerySchema,
  routeDistance,
  trackingPointsSchema,
} from './attendance.js';

const settings = {
  requireLocation: true,
  trackingEnabled: true,
  trackingIntervalSec: 300,
  autoSignOutHours: 14,
  retentionDays: 90,
  mapTileUrl: null,
  mapAttribution: null,
  geofenceEnabled: false,
  officeName: null,
  office: null,
  geofenceRadiusM: 100,
  workStart: '09:00',
  workEnd: '18:00',
  graceMinutes: 15,
  workDays: [1, 2, 3, 4, 5],
  countFrom: null,
  notifyStaff: true,
};

const OFFICE = { latitude: 25.2048, longitude: 55.2708 };

describe('attendance contracts', () => {
  it('measures distances on the Earth', () => {
    // Dubai Mall to Burj Al Arab is about 13.5 km in a straight line.
    const d = distanceMetres(
      { latitude: 25.1972, longitude: 55.2796, accuracyM: null },
      { latitude: 25.1412, longitude: 55.1853, accuracyM: null },
    );
    expect(d).toBeGreaterThan(11_000);
    expect(d).toBeLessThan(12_000);
  });

  it('skips unsure points when adding up a route', () => {
    const a = { latitude: 25, longitude: 55, accuracyM: 10 };
    const far = { latitude: 26, longitude: 56, accuracyM: 5000 };
    const b = { latitude: 25.001, longitude: 55, accuracyM: 10 };
    expect(routeDistance([a, far, b])).toBe(Math.round(distanceMetres(a, b)));
  });

  it('accepts only https tile templates with z, x and y', () => {
    expect(isTileTemplate('https://tile.openstreetmap.org/{z}/{x}/{y}.png')).toBe(true);
    expect(isTileTemplate('http://tile.example/{z}/{x}/{y}.png')).toBe(false);
    expect(isTileTemplate('https://tile.example/{z}/{x}.png')).toBe(false);
    expect(isTileTemplate('javascript:alert(1)//{z}{x}{y}')).toBe(false);
    expect(
      attendanceSettingsSchema.safeParse({ ...settings, mapTileUrl: 'https://x/{z}' }).success,
    ).toBe(false);
  });

  it('keeps the tracking interval between one minute and one hour', () => {
    expect(attendanceSettingsSchema.safeParse(settings).success).toBe(true);
    expect(
      attendanceSettingsSchema.safeParse({ ...settings, trackingIntervalSec: 10 }).success,
    ).toBe(false);
    expect(
      attendanceSettingsSchema.safeParse({ ...settings, trackingIntervalSec: 7200 }).success,
    ).toBe(false);
  });

  it('refuses impossible coordinates and oversized uploads', () => {
    const at = new Date().toISOString();
    expect(
      trackingPointsSchema.safeParse({ points: [{ at, latitude: 91, longitude: 0 }] }).success,
    ).toBe(false);
    const many = Array.from({ length: 61 }, () => ({ at, latitude: 1, longitude: 1 }));
    expect(trackingPointsSchema.safeParse({ points: many }).success).toBe(false);
  });

  it('limits reports to three months, start before end', () => {
    expect(
      attendanceListQuerySchema.safeParse({ from: '2026-12-01', to: '2026-12-07' }).success,
    ).toBe(true);
    expect(
      attendanceListQuerySchema.safeParse({ from: '2026-12-07', to: '2026-12-01' }).success,
    ).toBe(false);
    expect(
      attendanceListQuerySchema.safeParse({ from: '2026-01-01', to: '2026-12-01' }).success,
    ).toBe(false);
  });

  it('allows sign-in only inside the office range', () => {
    // About 55 m north of the office.
    const near = { latitude: 25.2053, longitude: 55.2708, accuracyM: 10 };
    expect(geofenceCheck(OFFICE, 100, near)).toMatchObject({ inside: true, tooRough: false });
    expect(geofenceCheck(OFFICE, 100, near).distanceM).toBeGreaterThan(50);
    // About 1.1 km away.
    const far = { latitude: 25.2148, longitude: 55.2708, accuracyM: 10 };
    expect(geofenceCheck(OFFICE, 100, far).inside).toBe(false);
    // 130 m away, unsure by 40 m: the uncertainty counts in the person's favour.
    const edge = { latitude: 25.20597, longitude: 55.2708, accuracyM: 40 };
    expect(geofenceCheck(OFFICE, 100, edge).inside).toBe(true);
    // At most 50 m of uncertainty helps, however unsure the device is.
    const fuzzy = { latitude: 25.2066, longitude: 55.2708, accuracyM: 250 };
    expect(geofenceCheck(OFFICE, 100, fuzzy).inside).toBe(false);
    // A fix unsure by kilometres cannot tell, even when it lands on the office.
    expect(geofenceCheck(OFFICE, 100, { ...OFFICE, accuracyM: 2000 })).toMatchObject({
      inside: false,
      tooRough: true,
    });
  });

  it('needs an office to switch the range on, and sane working hours', () => {
    expect(attendanceSettingsSchema.safeParse({ ...settings, geofenceEnabled: true }).success).toBe(
      false,
    );
    expect(
      attendanceSettingsSchema.safeParse({ ...settings, geofenceEnabled: true, office: OFFICE })
        .success,
    ).toBe(true);
    expect(attendanceSettingsSchema.safeParse({ ...settings, geofenceRadiusM: 5 }).success).toBe(
      false,
    );
    expect(attendanceSettingsSchema.safeParse({ ...settings, workEnd: '08:00' }).success).toBe(
      false,
    );
    expect(attendanceSettingsSchema.safeParse({ ...settings, workStart: '9:00' }).success).toBe(
      false,
    );
    expect(attendanceSettingsSchema.safeParse({ ...settings, workDays: [1, 1] }).success).toBe(
      false,
    );
    expect(clockMinutes('09:30')).toBe(570);
  });

  it('counts days and local times in the business time zone', () => {
    expect(daysBetween('2026-12-30', '2027-01-02')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
    // 05:30 UTC is 09:30 in Dubai, a Friday.
    expect(localParts(new Date('2026-12-11T05:30:00Z'), 'Asia/Dubai')).toEqual({
      day: '2026-12-11',
      minutes: 570,
      weekday: 5,
    });
    // 22:00 UTC on the 10th is already the 11th in Dubai.
    expect(localParts(new Date('2026-12-10T22:00:00Z'), 'Asia/Dubai').day).toBe('2026-12-11');
  });

  it('validates leave and months', () => {
    const id = '0193a0a0-0000-7000-8000-000000000000';
    const leave = { userId: id, from: '2026-12-14', to: '2026-12-16', kind: 'annual' };
    expect(leaveCreateSchema.safeParse(leave).success).toBe(true);
    expect(leaveCreateSchema.safeParse({ ...leave, to: '2026-12-01' }).success).toBe(false);
    expect(leaveCreateSchema.safeParse({ ...leave, to: '2027-03-01' }).success).toBe(false);
    expect(leaveCreateSchema.safeParse({ ...leave, kind: 'holiday' }).success).toBe(false);
    expect(monthlyQuerySchema.safeParse({ month: '2026-12' }).success).toBe(true);
    expect(monthlyQuerySchema.safeParse({ month: '2026-13' }).success).toBe(false);
  });
});
