import { Injectable } from '@nestjs/common';
import type { Prisma } from '@flydesk/db';
import {
  type AttendancePerson,
  type AttendanceSettingsInput,
  type AttendanceSettingsView,
  type AttendanceSource,
  type attendanceEventSchema,
  type attendanceListQuerySchema,
  DEFAULT_MAP_ATTRIBUTION,
  DEFAULT_MAP_TILE_URL,
  type GeoPoint,
  type GeoView,
  type MyAttendanceView,
  type PermissionKey,
  routeDistance,
  type ScopeFilter,
  scopeFilter,
  type ShiftEndKind,
  type ShiftTrackView,
  type ShiftView,
  type TrackPoint,
  type trackingPointsSchema,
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
};

type EventInput = z.output<typeof attendanceEventSchema>;
type PointsInput = z.output<typeof trackingPointsSchema>;
type ListQuery = z.output<typeof attendanceListQuerySchema>;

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

function validTimeZone(tz: string | undefined, fallback: string): string {
  if (!tz) return fallback;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return fallback;
  }
}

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
    };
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
    await this.prisma.db.$transaction(async (tx) => {
      await tx.attendanceSettings.upsert({
        where: { organizationId: actor.organizationId },
        create: { organizationId: actor.organizationId, ...input, updatedBy: actor.userId },
        update: { ...input, updatedBy: actor.userId },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        action: 'attendance.settings_update',
        entityType: 'attendance_settings',
        entityId: actor.organizationId,
        diff: { before: { ...before }, after: { ...input } },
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
    const [s, consent, rows] = await Promise.all([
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
    ]);
    const views = await this.views(actor, rows);
    return {
      settings: {
        requireLocation: s.requireLocation,
        trackingEnabled: s.trackingEnabled,
        trackingIntervalSec: s.trackingIntervalSec,
        autoSignOutHours: s.autoSignOutHours,
      },
      consentAt: consent?.givenAt && !consent.withdrawnAt ? consent.givenAt.toISOString() : null,
      open: views.find((v) => !v.signOutAt) ?? null,
      recent: views,
    };
  }

  async signIn(actor: StaffActor, input: EventInput): Promise<MyAttendanceView> {
    this.requireRecord(actor);
    const s = await this.rawSettings(actor.organizationId);
    if (s.requireLocation && !input.location)
      throw Problem.validation([
        { path: 'location', message: 'Allow location on this device to sign in.' },
      ]);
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
            signInAt: new Date(),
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
          },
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
    if (s.requireLocation && !input.location)
      throw Problem.validation([
        { path: 'location', message: 'Allow location on this device to sign out.' },
      ]);
    const open = await this.prisma.db.attendanceShift.findFirst({
      where: { organizationId: actor.organizationId, userId: actor.userId, signOutAt: null },
    });
    if (!open) throw Problem.conflict('You are not signed in.');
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
}
