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

/** Allowed geofence radius around the office, in metres. */
export const GEOFENCE_RADIUS_MIN_M = 20;
export const GEOFENCE_RADIUS_MAX_M = 5000;
export const DEFAULT_GEOFENCE_RADIUS_M = 100;
/**
 * A phone indoors is rarely sure to better than a few dozen metres, so up to this much of the
 * device's own uncertainty counts in the person's favour.
 */
export const GEOFENCE_ACCURACY_ALLOWANCE_M = 50;

/** Why leave was given (ADR 0049). */
export const LEAVE_KINDS = ['annual', 'sick', 'unpaid', 'off', 'other'] as const;
export type LeaveKind = (typeof LEAVE_KINDS)[number];

/** What the consultant is told about (ADR 0049). */
export const NOTICE_KINDS = ['late', 'absent', 'leave'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 09:00.');

/** "09:30" → minutes after midnight. */
export function clockMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

export const officeLocationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});
export type OfficeLocation = z.output<typeof officeLocationSchema>;

export interface GeofenceResult {
  /** Metres from the office centre. */
  distanceM: number;
  inside: boolean;
  /** The device was too unsure of where it was to tell. */
  tooRough: boolean;
}

/**
 * Is a point within `radiusM` of the office? Up to GEOFENCE_ACCURACY_ALLOWANCE_M of the device's
 * stated uncertainty counts in the person's favour; a fix that is unsure by more than three times
 * the radius (and at least 300 m) cannot tell either way.
 */
export function geofenceCheck(
  office: OfficeLocation,
  radiusM: number,
  p: GeoPoint,
): GeofenceResult {
  const distanceM = Math.round(
    distanceMetres({ ...office, accuracyM: null }, { ...p, accuracyM: null }),
  );
  const accuracy = p.accuracyM ?? 0;
  const tooRough = accuracy > Math.max(radiusM * 3, 300);
  const inside =
    !tooRough && distanceM <= radiusM + Math.min(accuracy, GEOFENCE_ACCURACY_ALLOWANCE_M);
  return { distanceM, inside, tooRough };
}

export const attendanceSettingsSchema = z
  .object({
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
    /** Sign-in and sign-out only within `geofenceRadiusM` of the office (ADR 0049). */
    geofenceEnabled: z.boolean(),
    officeName: z.string().trim().max(120).nullable(),
    /** The office centre; stored field-encrypted. */
    office: officeLocationSchema.nullable(),
    geofenceRadiusM: z.number().int().min(GEOFENCE_RADIUS_MIN_M).max(GEOFENCE_RADIUS_MAX_M),
    /** Working hours in the business's time zone; a first sign-in after start + grace is late. */
    workStart: clock,
    workEnd: clock,
    graceMinutes: z.number().int().min(0).max(240),
    /** Working days, 0 = Sunday … 6 = Saturday. */
    workDays: z
      .array(z.number().int().min(0).max(6))
      .max(7)
      .refine((d) => new Set(d).size === d.length, 'Each day once.'),
    /** Late and absent days are counted from this day (null: from the first sign-in). */
    countFrom: z.iso.date().nullable(),
    /** Tell the consultant when they are late, absent or given leave. */
    notifyStaff: z.boolean(),
  })
  .refine((s) => !s.geofenceEnabled || s.office !== null, {
    message: 'Set the office location to use the office range.',
    path: ['office'],
  })
  .refine((s) => clockMinutes(s.workEnd) > clockMinutes(s.workStart), {
    message: 'The end must be after the start.',
    path: ['workEnd'],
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
  /** Minutes after start + grace for the day's first sign-in; null when on time. */
  lateMinutes: number | null;
  can: { close: boolean; track: boolean };
}

/** The signed-in person's own attendance. */
export interface MyAttendanceView {
  settings: Pick<
    AttendanceSettingsInput,
    | 'requireLocation'
    | 'trackingEnabled'
    | 'trackingIntervalSec'
    | 'autoSignOutHours'
    | 'workStart'
    | 'workEnd'
    | 'graceMinutes'
    | 'workDays'
  > & {
    /** Where sign-in and sign-out are allowed; null when the business has no office range. */
    geofence: { officeName: string | null; office: OfficeLocation; radiusM: number } | null;
  };
  /** Latest notices to the person (late, absent, leave), newest first. */
  notices: AttendanceNoticeView[];
  /** Their leave from today on. */
  leave: LeaveView[];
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

// ───────────── leave, notices and the monthly report (ADR 0049) ─────────────

export const leaveCreateSchema = z
  .object({
    userId: z.uuid(),
    from: day,
    to: day,
    kind: z.enum(LEAVE_KINDS),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .refine((q) => q.from <= q.to, { message: 'The start must be before the end.', path: ['to'] })
  .refine((q) => Date.parse(q.to) - Date.parse(q.from) <= 61 * 86_400_000, {
    message: 'Choose up to two months.',
    path: ['to'],
  });
export type LeaveCreateInput = z.input<typeof leaveCreateSchema>;

export const leaveListQuerySchema = z
  .object({ from: day, to: day, userId: z.uuid().optional() })
  .refine((q) => q.from <= q.to, { message: 'The start must be before the end.', path: ['to'] })
  .refine((q) => Date.parse(q.to) - Date.parse(q.from) <= 370 * 86_400_000, {
    message: 'Choose up to a year.',
    path: ['to'],
  });

export interface LeaveView {
  id: string;
  user: { id: string; name: string };
  day: string;
  kind: LeaveKind;
  note: string | null;
  can: { delete: boolean };
}

export interface AttendanceNoticeView {
  id: string;
  kind: NoticeKind;
  day: string;
  /** Last day, for leave over several days. */
  endDay: string | null;
  /** Minutes late, for a late notice. */
  minutes: number | null;
  createdAt: string;
  readAt: string | null;
}

export const monthlyQuerySchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a month like 2026-12.'),
  userId: z.uuid().optional(),
});

/** One person's month (counted in the business's time zone, up to today). */
export interface MonthlyRow {
  user: { id: string; name: string };
  /** Working days counted so far. */
  workdays: number;
  /** Working days with a sign-in. */
  present: number;
  late: number;
  lateMinutes: number;
  /** Working days on leave. */
  leave: number;
  /** Working days with no sign-in and no leave. */
  absent: number;
  /** Minutes worked in the month. */
  minutes: number;
  /** Each counted day, for the detail view. */
  days: {
    day: string;
    status: 'present' | 'late' | 'leave' | 'absent';
    lateMinutes: number | null;
  }[];
}

/** Calendar days from `from` to `to` (inclusive), as YYYY-MM-DD. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** 0 = Sunday … 6 = Saturday, for a YYYY-MM-DD day. */
export function weekday(dayIso: string): number {
  return new Date(`${dayIso}T00:00:00Z`).getUTCDay();
}

/** Midnight of a calendar day in a time zone, as a UTC instant. */
export function zonedMidnight(day: string, timeZone: string): Date {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(guess));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return new Date(guess - (asUtc - guess));
}

/** The calendar day, minutes after midnight and weekday of an instant in a time zone. */
export function localParts(
  at: Date,
  timeZone: string,
): { day: string; minutes: number; weekday: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  const day = `${get('year')}-${get('month')}-${get('day')}`;
  return { day, minutes: Number(get('hour')) * 60 + Number(get('minute')), weekday: weekday(day) };
}
