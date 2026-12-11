import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import {
  type AttendanceSettingsInput,
  type AttendanceSettingsView,
  daysBetween,
  type LeaveView,
  localParts,
  type MonthlyRow,
  type MyAttendanceView,
} from '@flydesk/shared';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * Office range, lateness, leave, notices and the monthly report (ADR 0049): sign-in and sign-out
 * only near the office, late arrivals and absences counted per month, leave given by managers, and
 * the person told about each. Coordinates never reach the audit log.
 */
const PASSWORD = 'a long enough password 1';
const OFFICE = { latitude: 25.2048, longitude: 55.2708 };
const AT_DESK = { latitude: 25.2049, longitude: 55.2709, accuracyM: 15 };
const FAR = { latitude: 25.2285, longitude: 55.3273, accuracyM: 15 };
const DAY = 86_400_000;

let app: INestApplication;
let db: PrismaClient;
let admin: Agent;
let consultant: Agent;
let consultantId = '';
let colleague: Agent;
let colleagueId = '';
let tz = 'Asia/Dubai';

async function staff(email: string, roleKey: string): Promise<{ agent: Agent; id: string }> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  const user = await db.user.create({
    data: {
      organizationId: org.id,
      branchId: branch.id,
      email,
      displayName: email.split('@')[0] ?? email,
      status: 'active',
      passwordHash: await hashPassword(PASSWORD),
      roles: { create: { roleId: role.id } },
    },
  });
  return { agent: (await signInAndEnroll(app, email, PASSWORD)).agent, id: user.id };
}

const base: AttendanceSettingsInput = {
  requireLocation: true,
  trackingEnabled: false,
  trackingIntervalSec: 300,
  autoSignOutHours: 14,
  retentionDays: 90,
  mapTileUrl: null,
  mapAttribution: null,
  geofenceEnabled: true,
  officeName: 'Head office',
  office: OFFICE,
  geofenceRadiusM: 100,
  // Every minute of every day is past the start, so each first sign-in is late.
  workStart: '00:00',
  workEnd: '23:59',
  graceMinutes: 0,
  workDays: [0, 1, 2, 3, 4, 5, 6],
  countFrom: '2026-01-01',
  notifyStaff: true,
};

beforeAll(async () => {
  applyTestEnv();
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  tz = (await db.organization.findFirstOrThrow()).timezone;
  admin = (await staff('office.admin@demo.test', 'admin')).agent;
  const c = await staff('office.consultant@demo.test', 'staff');
  consultant = c.agent;
  consultantId = c.id;
  const o = await staff('office.colleague@demo.test', 'staff');
  colleague = o.agent;
  colleagueId = o.id;
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
});

describe('office range', () => {
  it('stores the office encrypted and keeps it out of the audit log', async () => {
    await consultant.put('/api/v1/attendance/settings').send(base).expect(403);
    await admin
      .put('/api/v1/attendance/settings')
      .send({ ...base, office: null })
      .expect(400);
    const res = await admin.put('/api/v1/attendance/settings').send(base).expect(200);
    expect((res.body as AttendanceSettingsView).office).toEqual(OFFICE);
    const org = await db.organization.findFirstOrThrow();
    const row = await db.attendanceSettings.findUniqueOrThrow({
      where: { organizationId: org.id },
    });
    expect(Buffer.from(row.officeLocEnc ?? []).toString('latin1')).not.toContain('25.2048');
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'attendance.settings_update' },
      orderBy: { seq: 'desc' },
    });
    const logged = JSON.stringify({ d: audit.diff, m: audit.metadata });
    expect(logged).not.toContain('25.2048');
    expect(logged).toContain('officeSet');
  });

  it('tells the person where sign-in is allowed', async () => {
    const res = await consultant.get('/api/v1/attendance/me').expect(200);
    const me = res.body as MyAttendanceView;
    expect(me.settings.geofence).toEqual({
      officeName: 'Head office',
      office: OFFICE,
      radiusM: 100,
    });
    expect(me.settings.requireLocation).toBe(true);
  });

  it('refuses sign-in away from the office, with the distance, and logs the refusal', async () => {
    const res = await consultant
      .post('/api/v1/attendance/sign-in')
      .send({ location: FAR, source: 'app' })
      .expect(400);
    expect(JSON.stringify(res.body)).toMatch(/within 100 m of Head office/);
    await consultant
      .post('/api/v1/attendance/sign-in')
      .send({ location: null, source: 'app' })
      .expect(400);
    const refused = await db.auditLog.findFirstOrThrow({
      where: { action: 'attendance.sign_in_refused', entityId: consultantId },
    });
    expect(refused.outcome).toBe('denied');
    expect(refused.metadata).toMatchObject({ reason: 'outside_office_range', radiusM: 100 });
    expect(JSON.stringify(refused.metadata)).not.toContain('25.2285');
    expect(await db.attendanceShift.count({ where: { userId: consultantId } })).toBe(0);
  });

  it('refuses a location too rough to tell', async () => {
    const res = await consultant
      .post('/api/v1/attendance/sign-in')
      .send({ location: { ...OFFICE, accuracyM: 3000 }, source: 'web' })
      .expect(400);
    expect(JSON.stringify(res.body)).toContain('not precise enough');
  });

  it('signs in at the office, marks the first sign-in late and tells the person once', async () => {
    const res = await consultant
      .post('/api/v1/attendance/sign-in')
      .send({ location: AT_DESK, source: 'app' })
      .expect(201);
    const me = res.body as MyAttendanceView;
    const minutes = localParts(new Date(), tz).minutes;
    expect(me.open?.lateMinutes).toBeGreaterThanOrEqual(Math.max(0, minutes - 1));
    expect(me.notices.filter((n) => n.kind === 'late')).toHaveLength(1);
    expect(me.notices[0]?.readAt).toBeNull();
  });

  it('refuses sign-out away from the office and allows it at the office', async () => {
    await consultant
      .post('/api/v1/attendance/sign-out')
      .send({ location: FAR, source: 'app' })
      .expect(400);
    await consultant
      .post('/api/v1/attendance/sign-out')
      .send({ location: AT_DESK, source: 'app' })
      .expect(201);
  });

  it('does not mark a second sign-in the same day late again', async () => {
    const res = await consultant
      .post('/api/v1/attendance/sign-in')
      .send({ location: AT_DESK, source: 'app' })
      .expect(201);
    const me = res.body as MyAttendanceView;
    expect(me.open?.lateMinutes).toBeNull();
    expect(me.notices.filter((n) => n.kind === 'late')).toHaveLength(1);
    await consultant
      .post('/api/v1/attendance/sign-out')
      .send({ location: AT_DESK, source: 'app' })
      .expect(201);
  });

  it('marks notices read', async () => {
    const res = await consultant.put('/api/v1/attendance/notices/read').expect(200);
    expect((res.body as MyAttendanceView).notices.every((n) => n.readAt !== null)).toBe(true);
  });
});

describe('leave', () => {
  const today = () => localParts(new Date(), tz).day;
  const yesterday = () => localParts(new Date(Date.now() - DAY), tz).day;

  it('only managers give leave, and the person is told', async () => {
    const body = { userId: consultantId, from: yesterday(), to: yesterday(), kind: 'sick' };
    await colleague.post('/api/v1/attendance/leave').send(body).expect(403);
    const res = await admin.post('/api/v1/attendance/leave').send(body).expect(201);
    expect((res.body as LeaveView[]).map((l) => l.day)).toEqual([yesterday()]);
    const me = (await consultant.get('/api/v1/attendance/me').expect(200)).body as MyAttendanceView;
    expect(me.notices.some((n) => n.kind === 'leave' && n.day === yesterday())).toBe(true);
    const audit = await db.auditLog.count({
      where: { action: 'attendance.leave_add', entityId: consultantId },
    });
    expect(audit).toBe(1);
  });

  it('staff see only their own leave', async () => {
    const q = `from=${yesterday()}&to=${today()}`;
    const mine = (await colleague.get(`/api/v1/attendance/leave?${q}`).expect(200))
      .body as LeaveView[];
    expect(mine).toHaveLength(0);
    const all = (await admin.get(`/api/v1/attendance/leave?${q}`).expect(200)).body as LeaveView[];
    expect(all.some((l) => l.user.id === consultantId)).toBe(true);
  });

  it('a manager removes leave', async () => {
    const tomorrow = localParts(new Date(Date.now() + DAY), tz).day;
    const res = await admin
      .post('/api/v1/attendance/leave')
      .send({ userId: colleagueId, from: tomorrow, to: tomorrow, kind: 'off' })
      .expect(201);
    const id = (res.body as LeaveView[])[0]?.id ?? '';
    await colleague.delete(`/api/v1/attendance/leave/${id}`).expect(403);
    await admin.delete(`/api/v1/attendance/leave/${id}`).expect(204);
    await admin.delete(`/api/v1/attendance/leave/${id}`).expect(404);
  });
});

describe('the monthly report', () => {
  it('counts present, late, leave and absent days, and staff see only themselves', async () => {
    // The consultant joined three days ago.
    await db.user.update({
      where: { id: consultantId },
      data: { createdAt: new Date(Date.now() - 3 * DAY) },
    });
    const now = localParts(new Date(), tz);
    const month = now.day.slice(0, 7);
    const joined = localParts(new Date(Date.now() - 3 * DAY), tz).day;
    const start = joined < `${month}-01` ? `${month}-01` : joined;
    const yesterday = localParts(new Date(Date.now() - DAY), tz).day;
    const counted = daysBetween(start, now.day);
    const leave = yesterday >= start ? 1 : 0;

    const res = await admin.get(`/api/v1/attendance/monthly?month=${month}`).expect(200);
    const rows = res.body as MonthlyRow[];
    const row = rows.find((r) => r.user.id === consultantId);
    expect(row).toMatchObject({
      workdays: counted.length,
      present: 1,
      late: 1,
      leave,
      absent: counted.length - 1 - leave,
    });
    expect(rows.some((r) => r.user.id === colleagueId)).toBe(true);

    const own = (await colleague.get(`/api/v1/attendance/monthly?month=${month}`).expect(200))
      .body as MonthlyRow[];
    expect(own.map((r) => r.user.id)).toEqual([colleagueId]);
    await colleague
      .get(`/api/v1/attendance/monthly?month=${month}&userId=${consultantId}`)
      .expect(200)
      .expect((r) => {
        expect(r.body).toEqual([]);
      });
    await admin.get('/api/v1/attendance/monthly?month=2026-13').expect(400);
  });
});
