import { Injectable } from '@nestjs/common';
import type { Prisma } from '@flydesk/db';
import {
  type AttendanceNoticeView,
  type AttendancePerson,
  type AttendanceSettingsInput,
  type AttendanceSettingsView,
  type AttendanceSource,
  type attendanceEventSchema,
  type attendanceListQuerySchema,
  clockMinutes,
  daysBetween,
  DEFAULT_GEOFENCE_RADIUS_M,
  DEFAULT_MAP_ATTRIBUTION,
  DEFAULT_MAP_TILE_URL,
  type GeoPoint,
  type GeoView,
  geofenceCheck,
  type LeaveKind,
  localParts,
  type leaveCreateSchema,
  type leaveListQuerySchema,
  type LeaveView,
  type monthlyQuerySchema,
  type MonthlyRow,
  type MyAttendanceView,
  type NoticeKind,
  type OfficeLocation,
  type PermissionKey,
  routeDistance,
  type ScopeFilter,
  scopeFilter,
  type ShiftEndKind,
  type ShiftTrackView,
  type ShiftView,
  type TrackPoint,
  type trackingPointsSchema,
  weekday,
  zonedMidnight,
} from '@flydesk/shared';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { visibleUsers } from '../users/founder-privacy.js';

/** Encryption contexts: a ciphertext copied to another column fails to decrypt. */
export const SIGN_IN_CONTEXT = 'attendance.sign_in';
export const SIGN_OUT_CONTEXT = 'attendance.sign_out';
export const POINT_CONTEXT = 'attendance.point';
export const OFFICE_CONTEXT = 'attendance.office';

/** Clocks on phones drift; a point up to this far in the future is still accepted. */
const CLOCK_SKEW_MS = 2 * 60_000;
const MAX_TRACK_POINTS = 5000;
const MAX_LIST = 2000;

export const DEFAULT_SETTINGS: AttendanceSettingsInput = {
  requireLocation: true,
  trackingEnabled: false,
  trackingIntervalSec: 300,
  autoSignOutHours: 14,
  retentionDays: 90,
  mapTileUrl: null,
  mapAttribution: null,
  geofenceEnabled: false,
  officeName: null,
  office: null,
  geofenceRadiusM: DEFAULT_GEOFENCE_RADIUS_M,
  workStart: '09:00',
  workEnd: '18:00',
  graceMinutes: 15,
  workDays: [1, 2, 3, 4, 5],
  countFrom: null,
  notifyStaff: true,
};

const MAX_MONTHLY_PEOPLE = 1000;
const NOTICES_SHOWN = 10;

type EventInput = z.output<typeof attendanceEventSchema>;
type PointsInput = z.output<typeof trackingPointsSchema>;
type ListQuery = z.output<typeof attendanceListQuerySchema>;
type LeaveInput = z.output<typeof leaveCreateSchema>;
type LeaveQuery = z.output<typeof leaveListQuerySchema>;
type MonthlyQuery = z.output<typeof monthlyQuerySchema>;

const dateOnly = (day: string) => new Date(`${day}T00:00:00Z`);
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

const SHIFT_INCLUDE = {
  user: { select: { displayName: true } },
  _count: { select: { points: true } },
} as const;
type ShiftRow = Prisma.AttendanceShiftGetPayload<{ include: typeof SHIFT_INCLUDE }>;

/** Translate an RBAC scope into a Prisma `where` on shifts. */
function shiftWhere(filter: ScopeFilter): Prisma.AttendanceShiftWhereInput {
  const base = { organizationId: filter.organizationId };
  switch (filter.kind) {
    case 'all':
      return base;
    case 'branch':
      return { ...base, branchId: filter.branchId };
    case 'department':
      return {
        ...base,
        OR: [
          { departmentId: { in: [...filter.departmentIds] } },
          { user: { departmentId: { in: [...filter.departmentIds] } } },
        ],
      };
    case 'team':
      return {
        ...base,
        OR: [
          { user: { teams: { some: { teamId: { in: [...filter.teamIds] } } } } },
          { userId: filter.userId },
        ],
      };
    case 'own':
      return { ...base, userId: filter.userId };
  }
}

/** The same scope as a `where` on users (for the people list). */
function userWhere(filter: ScopeFilter): Prisma.UserWhereInput {
  const base: Prisma.UserWhereInput = {
    organizationId: filter.organizationId,
    deletedAt: null,
    status: 'active',
  };
  switch (filter.kind) {
    case 'all':
      return base;
    case 'branch':
      return { ...base, branchId: filter.branchId };
    case 'department':
      return { ...base, departmentId: { in: [...filter.departmentIds] } };
    case 'team':
      return {
        ...base,
        OR: [{ teams: { some: { teamId: { in: [...filter.teamIds] } } } }, { id: filter.userId }],
      };
    case 'own':
      return { ...base, id: filter.userId };
  }
}

function validTimeZone(tz: string | undefined, fallback: string): string {
  if (!tz) return fallback;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return fallback;
  }
}

function distanceText(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${String(m)} m`;
}

type NoticeRow = Prisma.AttendanceNoticeGetPayload<object>;
type LeaveRow = Prisma.LeaveDayGetPayload<{ include: { user: { select: { displayName: true } } } }>;

/**
 * Attendance (ADR 0048): staff sign in and out of work with the device's location; with the
 * business's setting on and their own consent, the CRM also sends their location every few minutes
 * while they are signed in. Every location is field-encrypted; managers see their scope only, and
 * each look at someone's route is written to the audit log.
 */
@Injectable()
export class AttendanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
  ) {}

  // ───────────── settings ─────────────

  async rawSettings(organizationId: string): Promise<AttendanceSettingsInput> {
    const row = await this.prisma.db.attendanceSettings.findUnique({ where: { organizationId } });
    if (!row) return { ...DEFAULT_SETTINGS };
    return {
      requireLocation: row.requireLocation,
      trackingEnabled: row.trackingEnabled,
      trackingIntervalSec: row.trackingIntervalSec,
      autoSignOutHours: row.autoSignOutHours,
      retentionDays: row.retentionDays,
      mapTileUrl: row.mapTileUrl,
      mapAttribution: row.mapAttribution,
      geofenceEnabled: row.geofenceEnabled,
      officeName: row.officeName,
      office: this.openOffice(row.officeLocEnc),
      geofenceRadiusM: row.geofenceRadiusM,
      workStart: row.workStart,
      workEnd: row.workEnd,
      graceMinutes: row.graceMinutes,
      workDays: [...row.workDays].sort((a, b) => a - b),
      countFrom: row.countFrom ? isoDay(row.countFrom) : null,
      notifyStaff: row.notifyStaff,
    };
  }

  private openOffice(blob: Uint8Array | null): OfficeLocation | null {
    const g = this.open(blob, null, OFFICE_CONTEXT);
    return g ? { latitude: g.latitude, longitude: g.longitude } : null;
  }

  /** The business's time zone: working hours, late and absent days are counted in it. */
  async timeZone(organizationId: string): Promise<string> {
    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
      select: { timezone: true },
    });
    return validTimeZone(org?.timezone, 'UTC');
  }

  async settings(actor: StaffActor): Promise<AttendanceSettingsView> {
    const s = await this.rawSettings(actor.organizationId);
    return {
      ...s,
      map: {
        tileUrl: s.mapTileUrl ?? DEFAULT_MAP_TILE_URL,
        attribution: s.mapAttribution ?? (s.mapTileUrl ? '' : DEFAULT_MAP_ATTRIBUTION),
      },
      canManage: Boolean(scopeFilter(actor, 'attendance.manage')),
    };
  }

  async saveSettings(
    actor: StaffActor,
    input: AttendanceSettingsInput,
  ): Promise<AttendanceSettingsView> {
    if (!scopeFilter(actor, 'attendance.manage')) throw Problem.forbidden();
    const before = await this.rawSettings(actor.organizationId);
    const { office, countFrom, ...rest } = input;
    const data = {
      ...rest,
      workDays: [...input.workDays].sort((a, b) => a - b),
      officeLocEnc: office ? this.seal({ ...office, accuracyM: null }, OFFICE_CONTEXT) : null,
      countFrom: countFrom ? dateOnly(countFrom) : null,
      updatedBy: actor.userId,
    };
    // The audit log is not encrypted: it says the office moved, never where it is.
    const auditView = (v: AttendanceSettingsInput) => {
      const { office: o, ...r } = v;
      return { ...r, officeSet: o !== null };
    };
    const moved =
      (before.office === null) !== (office === null) ||
      (before.office !== null &&
        office !== null &&
        (before.office.latitude.toFixed(6) !== office.latitude.toFixed(6) ||
          before.office.longitude.toFixed(6) !== office.longitude.toFixed(6)));
    await this.prisma.db.$transaction(async (tx) => {
      await tx.attendanceSettings.upsert({
        where: { organizationId: actor.organizationId },
        create: { organizationId: actor.organizationId, ...data },
        update: data,
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        action: 'attendance.settings_update',
        entityType: 'attendance_settings',
        entityId: actor.organizationId,
        diff: { before: auditView(before), after: auditView(input) },
        metadata: { officeMoved: moved },
      });
    });
    return this.settings(actor);
  }

  // ───────────── locations ─────────────

  private seal(p: GeoPoint, context: string): Uint8Array<ArrayBuffer> {
    return this.crypto.encrypt(`${p.latitude.toFixed(6)},${p.longitude.toFixed(6)}`, context);
  }

  private open(blob: Uint8Array | null, accuracyM: number | null, context: string): GeoView | null {
    if (!blob) return null;
    const [lat, lng] = this.crypto.decrypt(blob, context).split(',').map(Number);
    if (lat === undefined || lng === undefined || Number.isNaN(lat) || Number.isNaN(lng))
      return null;
    return { latitude: lat, longitude: lng, accuracyM };
  }

  private accuracy(p: GeoPoint | null): number | null {
    return p?.accuracyM == null ? null : Math.round(p.accuracyM);
  }

  private view(actor: StaffActor, r: ShiftRow, names: Map<string, string>, now = Date.now()) {
    const end = r.signOutAt?.getTime() ?? now;
    const closer = r.closedBy ? names.get(r.closedBy) : undefined;
    const manage = scopeFilter(actor, 'attendance.manage');
    const read = scopeFilter(actor, 'attendance.read');
    const view: ShiftView = {
      id: r.id,
      user: { id: r.userId, name: r.user.displayName },
      signInAt: r.signInAt.toISOString(),
      signIn: this.open(r.signInLocEnc, r.signInAccuracyM, SIGN_IN_CONTEXT),
      signInSource: r.signInSource as AttendanceSource,
      signInNote: r.signInNote,
      signOutAt: r.signOutAt?.toISOString() ?? null,
      signOut: this.open(r.signOutLocEnc, r.signOutAccuracyM, SIGN_OUT_CONTEXT),
      signOutSource: (r.signOutSource as AttendanceSource | null) ?? null,
      signOutNote: r.signOutNote,
      endKind: (r.endKind as ShiftEndKind | null) ?? null,
      closedBy: r.closedBy && closer !== undefined ? { id: r.closedBy, name: closer } : null,
      minutes: Math.max(0, Math.round((end - r.signInAt.getTime()) / 60_000)),
      points: r._count.points,
      lateMinutes: r.lateMinutes,
      can: {
        // Managers close a shift someone forgot; the person signs out themselves instead.
        close: !r.signOutAt && Boolean(manage) && r.userId !== actor.userId,
        track: Boolean(read),
      },
    };
    return view;
  }

  private async views(actor: StaffActor, rows: ShiftRow[]): Promise<ShiftView[]> {
    const closers = [...new Set(rows.map((r) => r.closedBy).filter((x): x is string => !!x))];
    const names = new Map<string, string>();
    if (closers.length) {
      const users = await this.prisma.db.user.findMany({
        where: { id: { in: closers }, ...visibleUsers(actor) },
        select: { id: true, displayName: true },
      });
      for (const u of users) names.set(u.id, u.displayName);
    }
    return rows.map((r) => this.view(actor, r, names));
  }

  private scoped(actor: StaffActor, key: PermissionKey): Prisma.AttendanceShiftWhereInput {
    const filter = scopeFilter(actor, key);
    if (!filter) throw Problem.forbidden();
    return { AND: [shiftWhere(filter), { user: visibleUsers(actor) }] };
  }

  // ───────────── the person's own attendance ─────────────

  private requireRecord(actor: StaffActor): void {
    if (!scopeFilter(actor, 'attendance.record')) throw Problem.forbidden();
  }

  async me(actor: StaffActor): Promise<MyAttendanceView> {
    this.requireRecord(actor);
    const tz = await this.timeZone(actor.organizationId);
    const today = localParts(new Date(), tz).day;
    const [s, consent, rows, notices, leave] = await Promise.all([
      this.rawSettings(actor.organizationId),
      this.prisma.db.trackingConsent.findUnique({ where: { userId: actor.userId } }),
      this.prisma.db.attendanceShift.findMany({
        where: {
          organizationId: actor.organizationId,
          userId: actor.userId,
          OR: [{ signOutAt: null }, { signInAt: { gte: new Date(Date.now() - 2 * 86_400_000) } }],
        },
        include: SHIFT_INCLUDE,
        orderBy: { signInAt: 'desc' },
        take: 20,
      }),
      this.prisma.db.attendanceNotice.findMany({
        where: {
          userId: actor.userId,
          organizationId: actor.organizationId,
          createdAt: { gte: new Date(Date.now() - 31 * 86_400_000) },
        },
        orderBy: { createdAt: 'desc' },
        take: NOTICES_SHOWN,
      }),
      this.prisma.db.leaveDay.findMany({
        where: {
          userId: actor.userId,
          organizationId: actor.organizationId,
          day: { gte: dateOnly(today) },
        },
        include: { user: { select: { displayName: true } } },
        orderBy: { day: 'asc' },
        take: 62,
      }),
    ]);
    const views = await this.views(actor, rows);
    return {
      settings: {
        requireLocation: s.requireLocation || s.geofenceEnabled,
        trackingEnabled: s.trackingEnabled,
        trackingIntervalSec: s.trackingIntervalSec,
        autoSignOutHours: s.autoSignOutHours,
        workStart: s.workStart,
        workEnd: s.workEnd,
        graceMinutes: s.graceMinutes,
        workDays: s.workDays,
        geofence:
          s.geofenceEnabled && s.office
            ? { officeName: s.officeName, office: s.office, radiusM: s.geofenceRadiusM }
            : null,
      },
      notices: notices.map((n) => this.noticeView(n)),
      leave: leave.map((l) => this.leaveView(actor, l)),
      consentAt: consent?.givenAt && !consent.withdrawnAt ? consent.givenAt.toISOString() : null,
      open: views.find((v) => !v.signOutAt) ?? null,
      recent: views,
    };
  }

  /**
   * Location rules for signing in or out: a location when the business asks for one, and, with the
   * office range on, a location within the radius of the office. A refusal for being outside the
   * range is written to the audit log (distance only, never coordinates).
   */
  private async checkPlace(
    actor: StaffActor,
    s: AttendanceSettingsInput,
    input: EventInput,
    kind: 'sign_in' | 'sign_out',
  ): Promise<{ distanceM: number } | null> {
    const verb = kind === 'sign_in' ? 'sign in' : 'sign out';
    if ((s.requireLocation || s.geofenceEnabled) && !input.location)
      throw Problem.validation([
        { path: 'location', message: `Allow location on this device to ${verb}.` },
      ]);
    if (!s.geofenceEnabled || !s.office || !input.location) return null;
    const r = geofenceCheck(s.office, s.geofenceRadiusM, input.location);
    if (r.inside) return { distanceM: r.distanceM };
    await this.audit.record({
      organizationId: actor.organizationId,
      actorId: actor.userId,
      impersonatorId: actor.impersonatorId,
      action: `attendance.${kind}_refused`,
      entityType: 'user',
      entityId: actor.userId,
      outcome: 'denied',
      metadata: {
        reason: r.tooRough ? 'location_too_rough' : 'outside_office_range',
        distanceM: r.distanceM,
        radiusM: s.geofenceRadiusM,
        accuracyM: this.accuracy(input.location),
        source: input.source,
      },
    });
    const office = s.officeName ?? 'the office';
    const message = r.tooRough
      ? `Your location is not precise enough (about ${String(this.accuracy(input.location))} m). Turn on GPS or move near a window and try again.`
      : `You are ${distanceText(r.distanceM)} from ${office}. You can only ${verb} within ${String(s.geofenceRadiusM)} m of ${office}.`;
    throw Problem.validation([{ path: 'location', message }]);
  }

  async signIn(actor: StaffActor, input: EventInput): Promise<MyAttendanceView> {
    this.requireRecord(actor);
    const s = await this.rawSettings(actor.organizationId);
    const place = await this.checkPlace(actor, s, input, 'sign_in');
    const tz = await this.timeZone(actor.organizationId);
    const now = new Date();
    const local = localParts(now, tz);
    // Only the day's first sign-in on a working day can be late; minutes count from the start.
    let lateMinutes: number | null = null;
    const start = clockMinutes(s.workStart);
    if (s.workDays.includes(local.weekday) && local.minutes > start + s.graceMinutes) {
      const earlier = await this.prisma.db.attendanceShift.count({
        where: {
          organizationId: actor.organizationId,
          userId: actor.userId,
          signInAt: { gte: zonedMidnight(local.day, tz) },
        },
      });
      if (!earlier) lateMinutes = local.minutes - start;
    }
    const user = await this.prisma.db.user.findUniqueOrThrow({
      where: { id: actor.userId },
      select: { departmentId: true, branchId: true },
    });
    const id = randomUUID();
    try {
      await this.prisma.db.$transaction(async (tx) => {
        await tx.attendanceShift.create({
          data: {
            id,
            organizationId: actor.organizationId,
            branchId: user.branchId,
            userId: actor.userId,
            departmentId: user.departmentId,
            signInAt: now,
            lateMinutes,
            signInLocEnc: input.location ? this.seal(input.location, SIGN_IN_CONTEXT) : null,
            signInAccuracyM: this.accuracy(input.location),
            signInSource: input.source,
            signInNote: input.note ?? null,
            openKey: actor.userId,
          },
        });
        await this.audit.recordIn(tx, {
          organizationId: actor.organizationId,
          actorId: actor.userId,
          impersonatorId: actor.impersonatorId,
          action: 'attendance.sign_in',
          entityType: 'attendance_shift',
          entityId: id,
          // Never the coordinates themselves: the audit log is not encrypted.
          metadata: {
            withLocation: Boolean(input.location),
            accuracyM: this.accuracy(input.location),
            source: input.source,
            ...(place ? { officeDistanceM: place.distanceM } : {}),
            ...(lateMinutes !== null ? { lateMinutes } : {}),
          },
        });
        if (lateMinutes !== null && s.notifyStaff)
          await this.notice(tx, actor.organizationId, actor.userId, 'late', local.day, {
            minutes: lateMinutes,
          });
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002')
        throw Problem.conflict('You are already signed in. Sign out first.');
      throw e;
    }
    return this.me(actor);
  }

  async signOut(actor: StaffActor, input: EventInput): Promise<MyAttendanceView> {
    this.requireRecord(actor);
    const s = await this.rawSettings(actor.organizationId);
    const open = await this.prisma.db.attendanceShift.findFirst({
      where: { organizationId: actor.organizationId, userId: actor.userId, signOutAt: null },
    });
    if (!open) throw Problem.conflict('You are not signed in.');
    const place = await this.checkPlace(actor, s, input, 'sign_out');
    await this.prisma.db.$transaction(async (tx) => {
      const r = await tx.attendanceShift.updateMany({
        where: { id: open.id, version: open.version, signOutAt: null },
        data: {
          signOutAt: new Date(),
          signOutLocEnc: input.location ? this.seal(input.location, SIGN_OUT_CONTEXT) : null,
          signOutAccuracyM: this.accuracy(input.location),
          signOutSource: input.source,
          signOutNote: input.note ?? null,
          endKind: 'self',
          openKey: null,
          version: { increment: 1 },
        },
      });
      if (!r.count) throw Problem.conflict('This shift just changed. Try again.');
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        action: 'attendance.sign_out',
        entityType: 'attendance_shift',
        entityId: open.id,
        metadata: {
          withLocation: Boolean(input.location),
          accuracyM: this.accuracy(input.location),
          source: input.source,
          ...(place ? { officeDistanceM: place.distanceM } : {}),
        },
      });
    });
    return this.me(actor);
  }

  async setConsent(actor: StaffActor, consent: boolean): Promise<MyAttendanceView> {
    this.requireRecord(actor);
    const now = new Date();
    await this.prisma.db.$transaction(async (tx) => {
      await tx.trackingConsent.upsert({
        where: { userId: actor.userId },
        create: {
          userId: actor.userId,
          organizationId: actor.organizationId,
          givenAt: consent ? now : null,
          withdrawnAt: consent ? null : now,
        },
        update: consent ? { givenAt: now, withdrawnAt: null } : { withdrawnAt: now },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        action: consent ? 'attendance.tracking_consent' : 'attendance.tracking_withdraw',
        entityType: 'user',
        entityId: actor.userId,
      });
    });
    return this.me(actor);
  }

  /**
   * Tracking points from the person's own device. Kept only while the business has tracking on,
   * the person has agreed, and they are signed in; points outside the shift are dropped.
   */
  async addPoints(actor: StaffActor, input: PointsInput): Promise<{ stored: number }> {
    this.requireRecord(actor);
    const s = await this.rawSettings(actor.organizationId);
    if (!s.trackingEnabled) throw Problem.conflict('Location tracking is switched off.');
    const consent = await this.prisma.db.trackingConsent.findUnique({
      where: { userId: actor.userId },
    });
    if (!consent?.givenAt || consent.withdrawnAt)
      throw Problem.conflict('You have not agreed to share your location.');
    const open = await this.prisma.db.attendanceShift.findFirst({
      where: { organizationId: actor.organizationId, userId: actor.userId, signOutAt: null },
      select: { id: true, signInAt: true },
    });
    if (!open) throw Problem.conflict('You are not signed in.');
    const limit = Date.now() + CLOCK_SKEW_MS;
    const since = Math.max(open.signInAt.getTime(), consent.givenAt.getTime());
    const points = input.points.filter((p) => {
      const t = Date.parse(p.at);
      return t >= since && t <= limit;
    });
    if (!points.length) return { stored: 0 };
    const r = await this.prisma.db.locationPoint.createMany({
      data: points.map((p) => ({
        organizationId: actor.organizationId,
        shiftId: open.id,
        userId: actor.userId,
        at: new Date(p.at),
        locEnc: this.seal(p, POINT_CONTEXT),
        accuracyM: this.accuracy(p),
        source: input.source,
      })),
      // The device resends points it was not sure were stored.
      skipDuplicates: true,
    });
    return { stored: r.count };
  }

  // ───────────── managers ─────────────

  async list(actor: StaffActor, q: ListQuery): Promise<ShiftView[]> {
    const tz = validTimeZone(q.tz, 'UTC');
    const from = zonedMidnight(q.from, tz);
    const to = new Date(zonedMidnight(q.to, tz).getTime() + 86_400_000);
    const rows = await this.prisma.db.attendanceShift.findMany({
      where: {
        AND: [
          this.scoped(actor, 'attendance.read'),
          { signInAt: { lt: to } },
          { OR: [{ signOutAt: null }, { signOutAt: { gte: from } }] },
          { signInAt: { gte: new Date(from.getTime() - 86_400_000) } },
          q.userId ? { userId: q.userId } : {},
        ],
      },
      include: SHIFT_INCLUDE,
      orderBy: { signInAt: 'desc' },
      take: MAX_LIST,
    });
    return this.views(actor, rows);
  }

  /** People the viewer can see, who is signed in now, and where each was last seen. */
  async people(actor: StaffActor): Promise<AttendancePerson[]> {
    const filter = scopeFilter(actor, 'attendance.read');
    if (!filter) throw Problem.forbidden();
    const users = await this.prisma.db.user.findMany({
      where: { AND: [userWhere(filter), visibleUsers(actor)] },
      select: { id: true, displayName: true },
      orderBy: { displayName: 'asc' },
      take: 1000,
    });
    const open = await this.prisma.db.attendanceShift.findMany({
      where: {
        organizationId: actor.organizationId,
        signOutAt: null,
        userId: { in: users.map((u) => u.id) },
      },
      select: {
        id: true,
        userId: true,
        signInAt: true,
        signInLocEnc: true,
        signInAccuracyM: true,
        points: { orderBy: { at: 'desc' }, take: 1 },
      },
    });
    const byUser = new Map(open.map((o) => [o.userId, o]));
    return users.map((u) => {
      const o = byUser.get(u.id);
      let last: AttendancePerson['last'] = null;
      if (o) {
        const p = o.points[0];
        const geo = p
          ? this.open(p.locEnc, p.accuracyM, POINT_CONTEXT)
          : this.open(o.signInLocEnc, o.signInAccuracyM, SIGN_IN_CONTEXT);
        if (geo) last = { ...geo, at: (p?.at ?? o.signInAt).toISOString(), shiftId: o.id };
      }
      return { id: u.id, name: u.displayName, signedIn: Boolean(o), last };
    });
  }

  async track(actor: StaffActor, shiftId: string): Promise<ShiftTrackView> {
    const row = await this.prisma.db.attendanceShift.findFirst({
      where: { AND: [{ id: shiftId }, this.scoped(actor, 'attendance.read')] },
      include: SHIFT_INCLUDE,
    });
    if (!row) throw Problem.notFound();
    const pts = await this.prisma.db.locationPoint.findMany({
      where: { shiftId },
      orderBy: { at: 'asc' },
      take: MAX_TRACK_POINTS,
    });
    const points: TrackPoint[] = [];
    for (const p of pts) {
      const g = this.open(p.locEnc, p.accuracyM, POINT_CONTEXT);
      if (g) points.push({ ...g, at: p.at.toISOString() });
    }
    const [shift] = await this.views(actor, [row]);
    if (!shift) throw Problem.notFound();
    if (row.userId !== actor.userId)
      await this.audit.record({
        organizationId: actor.organizationId,
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        action: 'attendance.route_view',
        entityType: 'attendance_shift',
        entityId: row.id,
        metadata: { userId: row.userId, points: points.length },
      });
    const route = [shift.signIn, ...points, shift.signOut].filter((p): p is GeoView => !!p);
    return { shift, points, distanceM: routeDistance(route) };
  }

  /** A manager closes a shift someone forgot to sign out of (no location). */
  async close(actor: StaffActor, shiftId: string, note: string | null): Promise<ShiftView> {
    const row = await this.prisma.db.attendanceShift.findFirst({
      where: { AND: [{ id: shiftId }, this.scoped(actor, 'attendance.manage')] },
    });
    if (!row) throw Problem.notFound();
    if (row.signOutAt) throw Problem.conflict('This shift is already closed.');
    if (row.userId === actor.userId) throw Problem.conflict('Sign out yourself instead.');
    await this.prisma.db.$transaction(async (tx) => {
      const r = await tx.attendanceShift.updateMany({
        where: { id: row.id, version: row.version, signOutAt: null },
        data: {
          signOutAt: new Date(),
          signOutNote: note,
          endKind: 'manager',
          closedBy: actor.userId,
          openKey: null,
          version: { increment: 1 },
        },
      });
      if (!r.count) throw Problem.conflict('This shift just changed. Try again.');
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        action: 'attendance.shift_close',
        entityType: 'attendance_shift',
        entityId: row.id,
        metadata: { userId: row.userId },
      });
    });
    const fresh = await this.prisma.db.attendanceShift.findUniqueOrThrow({
      where: { id: row.id },
      include: SHIFT_INCLUDE,
    });
    const [v] = await this.views(actor, [fresh]);
    if (!v) throw Problem.notFound();
    return v;
  }

  // ───────────── notices (ADR 0049) ─────────────

  /** Records a notice for the person once (late and absent: once a day); the worker sends it. */
  private async notice(
    tx: Prisma.TransactionClient,
    organizationId: string,
    userId: string,
    kind: NoticeKind,
    day: string,
    extra: { minutes?: number; endDay?: string } = {},
  ): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO attendance_notices (id, organization_id, user_id, kind, day, end_day, minutes)
      VALUES (${randomUUID()}::uuid, ${organizationId}::uuid, ${userId}::uuid, ${kind},
              ${day}::date, ${extra.endDay ?? null}::date, ${extra.minutes ?? null}::int)
      ON CONFLICT DO NOTHING`;
  }

  private noticeView(n: NoticeRow): AttendanceNoticeView {
    return {
      id: n.id,
      kind: n.kind as NoticeKind,
      day: isoDay(n.day),
      endDay: n.endDay ? isoDay(n.endDay) : null,
      minutes: n.minutes,
      createdAt: n.createdAt.toISOString(),
      readAt: n.readAt?.toISOString() ?? null,
    };
  }

  async readNotices(actor: StaffActor): Promise<MyAttendanceView> {
    this.requireRecord(actor);
    await this.prisma.db.attendanceNotice.updateMany({
      where: { userId: actor.userId, organizationId: actor.organizationId, readAt: null },
      data: { readAt: new Date() },
    });
    return this.me(actor);
  }

  // ───────────── leave (ADR 0049) ─────────────

  private leaveView(actor: StaffActor, l: LeaveRow): LeaveView {
    return {
      id: l.id,
      user: { id: l.userId, name: l.user.displayName },
      day: isoDay(l.day),
      kind: l.kind as LeaveKind,
      note: l.note,
      can: { delete: Boolean(scopeFilter(actor, 'attendance.manage')) },
    };
  }

  private leaveScope(actor: StaffActor, key: PermissionKey): Prisma.UserWhereInput {
    const filter = scopeFilter(actor, key);
    if (!filter) throw Problem.forbidden();
    return { AND: [userWhere(filter), visibleUsers(actor)] };
  }

  async leaves(actor: StaffActor, q: LeaveQuery): Promise<LeaveView[]> {
    const rows = await this.prisma.db.leaveDay.findMany({
      where: {
        organizationId: actor.organizationId,
        day: { gte: dateOnly(q.from), lte: dateOnly(q.to) },
        user: this.leaveScope(actor, 'attendance.read'),
        ...(q.userId ? { userId: q.userId } : {}),
      },
      include: { user: { select: { displayName: true } } },
      orderBy: [{ day: 'asc' }],
      take: MAX_LIST,
    });
    return rows.map((r) => this.leaveView(actor, r));
  }

  /** A manager gives someone leave for one or more days; the person is told. */
  async addLeave(actor: StaffActor, input: LeaveInput): Promise<LeaveView[]> {
    const target = await this.prisma.db.user.findFirst({
      where: { AND: [{ id: input.userId }, this.leaveScope(actor, 'attendance.manage')] },
      select: { id: true, branchId: true, departmentId: true },
    });
    if (!target) throw Problem.notFound();
    const s = await this.rawSettings(actor.organizationId);
    const days = daysBetween(input.from, input.to);
    await this.prisma.db.$transaction(async (tx) => {
      const r = await tx.leaveDay.createMany({
        data: days.map((d) => ({
          organizationId: actor.organizationId,
          branchId: target.branchId,
          userId: target.id,
          departmentId: target.departmentId,
          day: dateOnly(d),
          kind: input.kind,
          note: input.note ?? null,
          createdBy: actor.userId,
        })),
        // A day already on leave keeps what it had.
        skipDuplicates: true,
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        action: 'attendance.leave_add',
        entityType: 'user',
        entityId: target.id,
        metadata: { from: input.from, to: input.to, kind: input.kind, days: r.count },
      });
      if (r.count && s.notifyStaff)
        await this.notice(tx, actor.organizationId, target.id, 'leave', input.from, {
          endDay: input.to,
        });
    });
    return this.leaves(actor, { from: input.from, to: input.to, userId: target.id });
  }

  async deleteLeave(actor: StaffActor, id: string): Promise<void> {
    const row = await this.prisma.db.leaveDay.findFirst({
      where: {
        id,
        organizationId: actor.organizationId,
        user: this.leaveScope(actor, 'attendance.manage'),
      },
    });
    if (!row) throw Problem.notFound();
    await this.prisma.db.$transaction(async (tx) => {
      await tx.leaveDay.delete({ where: { id: row.id } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        action: 'attendance.leave_delete',
        entityType: 'user',
        entityId: row.userId,
        metadata: { day: isoDay(row.day), kind: row.kind },
      });
    });
  }

  // ───────────── the monthly report (ADR 0049) ─────────────

  /**
   * Each person's month in the business's time zone: working days so far, days present, late
   * arrivals, leave and absences. Today counts as absent only once the working day is over. Days
   * before `countFrom` (or before the business's first sign-in) and before the person joined are
   * not counted. Staff see only themselves; managers see their scope.
   */
  async monthly(actor: StaffActor, q: MonthlyQuery): Promise<MonthlyRow[]> {
    const filter = scopeFilter(actor, 'attendance.read');
    if (!filter) throw Problem.forbidden();
    const [s, tz] = await Promise.all([
      this.rawSettings(actor.organizationId),
      this.timeZone(actor.organizationId),
    ]);
    const now = new Date();
    const local = localParts(now, tz);
    const first = `${q.month}-01`;
    const [y, m] = q.month.split('-').map(Number) as [number, number];
    const last = isoDay(new Date(Date.UTC(y, m, 0)));
    const users = await this.prisma.db.user.findMany({
      where: {
        AND: [
          userWhere(filter),
          visibleUsers(actor),
          // People who sign in at all (not, say, an owner who never records attendance).
          {
            roles: {
              some: { role: { permissions: { some: { permissionKey: 'attendance.record' } } } },
            },
          },
          q.userId ? { id: q.userId } : {},
        ],
      },
      select: { id: true, displayName: true, createdAt: true },
      orderBy: { displayName: 'asc' },
      take: MAX_MONTHLY_PEOPLE,
    });
    if (!users.length) return [];

    let countFrom = s.countFrom;
    if (!countFrom) {
      const firstShift = await this.prisma.db.attendanceShift.findFirst({
        where: { organizationId: actor.organizationId },
        orderBy: { signInAt: 'asc' },
        select: { signInAt: true },
      });
      countFrom = firstShift ? localParts(firstShift.signInAt, tz).day : null;
    }

    const from = zonedMidnight(first, tz);
    const to = new Date(zonedMidnight(last, tz).getTime() + 86_400_000);
    const ids = users.map((u) => u.id);
    const [shifts, leave] = await Promise.all([
      this.prisma.db.attendanceShift.findMany({
        where: {
          organizationId: actor.organizationId,
          userId: { in: ids },
          signInAt: { gte: from, lt: to },
        },
        select: { userId: true, signInAt: true, signOutAt: true, lateMinutes: true },
      }),
      this.prisma.db.leaveDay.findMany({
        where: {
          organizationId: actor.organizationId,
          userId: { in: ids },
          day: { gte: dateOnly(first), lte: dateOnly(last) },
        },
        select: { userId: true, day: true },
      }),
    ]);
    const shiftDays = new Map<string, Map<string, number | null>>();
    const minutes = new Map<string, number>();
    for (const sh of shifts) {
      const d = localParts(sh.signInAt, tz).day;
      const days = shiftDays.get(sh.userId) ?? new Map<string, number | null>();
      // Only the day's first sign-in carries late minutes.
      days.set(d, days.get(d) ?? sh.lateMinutes ?? null);
      shiftDays.set(sh.userId, days);
      const end = (sh.signOutAt ?? now).getTime();
      minutes.set(
        sh.userId,
        (minutes.get(sh.userId) ?? 0) +
          Math.max(0, Math.round((end - sh.signInAt.getTime()) / 60_000)),
      );
    }
    const leaveDays = new Map<string, Set<string>>();
    for (const l of leave) {
      const set = leaveDays.get(l.userId) ?? new Set<string>();
      set.add(isoDay(l.day));
      leaveDays.set(l.userId, set);
    }
    const dayOver = local.minutes >= clockMinutes(s.workEnd);
    const end = last < local.day ? last : local.day;

    return users.map((u) => {
      const joined = localParts(u.createdAt, tz).day;
      let start = first;
      if (countFrom && countFrom > start) start = countFrom;
      if (joined > start) start = joined;
      const row: MonthlyRow = {
        user: { id: u.id, name: u.displayName },
        workdays: 0,
        present: 0,
        late: 0,
        lateMinutes: 0,
        leave: 0,
        absent: 0,
        minutes: minutes.get(u.id) ?? 0,
        days: [],
      };
      if (!countFrom || start > end) return row;
      const worked = shiftDays.get(u.id);
      const off = leaveDays.get(u.id);
      for (const d of daysBetween(start, end)) {
        if (!s.workDays.includes(weekday(d))) continue;
        const isToday = d === local.day;
        if (worked?.has(d)) {
          const late = worked.get(d) ?? null;
          row.workdays++;
          row.present++;
          if (late !== null) {
            row.late++;
            row.lateMinutes += late;
          }
          row.days.push({ day: d, status: late !== null ? 'late' : 'present', lateMinutes: late });
        } else if (off?.has(d)) {
          row.workdays++;
          row.leave++;
          row.days.push({ day: d, status: 'leave', lateMinutes: null });
        } else if (!isToday || dayOver) {
          row.workdays++;
          row.absent++;
          row.days.push({ day: d, status: 'absent', lateMinutes: null });
        }
      }
      return row;
    });
  }
}
