import { z } from 'zod';

/**
 * Attendance and field tracking (ADR 0048): staff sign in and out of work with the device's
 * location, and, where the business switches it on and the person agrees, the app shares their
 * location every few minutes while they are signed in and the CRM is open.
 */

/** Where a sign-in, sign-out or tracking point was made from. */
export const ATTENDANCE_SOURCES = ['web', 'app'] as const;
export type AttendanceSource = (typeof ATTENDANCE_SOURCES)[number];

/** How a shift ended: the person signed out, a manager closed it, or it ran past the limit. */
export const SHIFT_END_KINDS = ['self', 'manager', 'auto'] as const;
export type ShiftEndKind = (typeof SHIFT_END_KINDS)[number];

export const TRACKING_INTERVAL_MIN_SEC = 60;
export const TRACKING_INTERVAL_MAX_SEC = 3600;
/** Points sent in one request (the app keeps points taken while offline and sends them later). */
export const MAX_POINTS_PER_UPLOAD = 60;

export const geoPointSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  /** Radius in metres the browser is 68% sure of. */
  accuracyM: z.number().min(0).max(100_000).nullable().optional(),
});
export type GeoPoint = z.output<typeof geoPointSchema>;

const note = z.string().trim().max(300).nullable().optional();

export const attendanceEventSchema = z.object({
  /** Null when the device could not give a location; refused when the business requires one. */
  location: geoPointSchema.nullable(),
  note,
  source: z.enum(ATTENDANCE_SOURCES).default('web'),
});
export type AttendanceEventInput = z.input<typeof attendanceEventSchema>;

export const trackingPointsSchema = z.object({
  points: z
    .array(geoPointSchema.extend({ at: z.iso.datetime({ offset: true }) }))
    .min(1)
    .max(MAX_POINTS_PER_UPLOAD),
  source: z.enum(ATTENDANCE_SOURCES).default('web'),
});
export type TrackingPointsInput = z.input<typeof trackingPointsSchema>;

export const trackingConsentSchema = z.object({ consent: z.boolean() });

/** A map tile address with {z}, {x} and {y}, such as OpenStreetMap's. */
export const DEFAULT_MAP_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const DEFAULT_MAP_ATTRIBUTION = '© OpenStreetMap contributors';

export function isTileTemplate(url: string): boolean {
  if (!/^https:\/\/[^\s"'<>]+$/.test(url)) return false;
  return ['{z}', '{x}', '{y}'].every((p) => url.includes(p));
}

export const attendanceSettingsSchema = z.object({
  /** Sign-in and sign-out need the device's location. */
  requireLocation: z.boolean(),
  /** Staff who agree share their location while signed in and the CRM is open. */
  trackingEnabled: z.boolean(),
  trackingIntervalSec: z
    .number()
    .int()
    .min(TRACKING_INTERVAL_MIN_SEC)
    .max(TRACKING_INTERVAL_MAX_SEC),
  /** A shift still open after this many hours is closed automatically. */
  autoSignOutHours: z.number().int().min(1).max(24),
  /** Tracking points older than this are deleted (sign-in and sign-out points are kept). */
  retentionDays: z.number().int().min(7).max(730),
  mapTileUrl: z
    .string()
    .trim()
    .max(300)
    .refine(isTileTemplate, 'Use an https address with {z}, {x} and {y}.')
    .nullable(),
  mapAttribution: z.string().trim().max(200).nullable(),
});
export type AttendanceSettingsInput = z.output<typeof attendanceSettingsSchema>;

export interface AttendanceSettingsView extends AttendanceSettingsInput {
  /** The tile address and credit the map uses (the business's own or the default). */
  map: { tileUrl: string; attribution: string };
  canManage: boolean;
}

export interface GeoView {
  latitude: number;
  longitude: number;
  accuracyM: number | null;
}

export interface ShiftView {
  id: string;
  user: { id: string; name: string };
  signInAt: string;
  signIn: GeoView | null;
  signInSource: AttendanceSource;
  signInNote: string | null;
  signOutAt: string | null;
  signOut: GeoView | null;
  signOutSource: AttendanceSource | null;
  signOutNote: string | null;
  endKind: ShiftEndKind | null;
  /** Who closed it, when a manager did. */
  closedBy: { id: string; name: string } | null;
  /** Minutes worked so far (to now for an open shift). */
  minutes: number;
  /** Tracking points on this shift. */
  points: number;
  can: { close: boolean; track: boolean };
}

/** The signed-in person's own attendance. */
export interface MyAttendanceView {
  settings: Pick<
    AttendanceSettingsInput,
    'requireLocation' | 'trackingEnabled' | 'trackingIntervalSec' | 'autoSignOutHours'
  >;
  /** When they agreed to share their location while signed in; null if they have not. */
  consentAt: string | null;
  open: ShiftView | null;
  /** Their shifts today and yesterday, newest first. */
  recent: ShiftView[];
}

export interface TrackPoint extends GeoView {
  at: string;
}

export interface ShiftTrackView {
  shift: ShiftView;
  points: TrackPoint[];
  /** Straight-line distance between consecutive points, in metres. */
  distanceM: number;
}

const day = z.iso.date();

export const attendanceListQuerySchema = z
  .object({
    from: day,
    to: day,
    userId: z.uuid().optional(),
    /** IANA time zone the days are counted in. */
    tz: z.string().trim().max(64).optional(),
  })
  .refine((q) => q.from <= q.to, { message: 'The start must be before the end.', path: ['to'] })
  .refine((q) => Date.parse(q.to) - Date.parse(q.from) <= 92 * 86_400_000, {
    message: 'Choose up to three months.',
    path: ['to'],
  });

export const shiftCloseSchema = z.object({ note: note });

export interface AttendancePerson {
  id: string;
  name: string;
  /** Signed in right now. */
  signedIn: boolean;
  /** Latest known location while signed in, when tracking or the sign-in gave one. */
  last: (TrackPoint & { shiftId: string }) | null;
}

/** Metres between two points on the Earth (haversine). */
export function distanceMetres(a: GeoView, b: GeoView): number {
  const r = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Total length of a route; points that are less sure than `maxAccuracyM` are skipped. */
export function routeDistance(points: readonly GeoView[], maxAccuracyM = 200): number {
  const good = points.filter((p) => p.accuracyM == null || p.accuracyM <= maxAccuracyM);
  let total = 0;
  for (let i = 1; i < good.length; i++) {
    const a = good[i - 1];
    const b = good[i];
    if (a && b) total += distanceMetres(a, b);
  }
  return Math.round(total);
}
