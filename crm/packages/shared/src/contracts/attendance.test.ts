import { describe, expect, it } from 'vitest';
import {
  attendanceListQuerySchema,
  attendanceSettingsSchema,
  distanceMetres,
  isTileTemplate,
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
};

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
});
