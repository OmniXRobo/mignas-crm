import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import type {
  AttendancePerson,
  AttendanceSettingsView,
  MyAttendanceView,
  ShiftTrackView,
  ShiftView,
} from '@flydesk/shared';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * Attendance (ADR 0048): sign in and out with the device's location, live tracking only with the
 * business's setting and the person's consent, encrypted locations, scoped manager views, and an
 * audit trail that never holds coordinates.
 */
const PASSWORD = 'a long enough password 1';
const OFFICE = { latitude: 25.2048, longitude: 55.2708, accuracyM: 12 };
const CLIENT = { latitude: 25.2285, longitude: 55.3273, accuracyM: 20 };

let app: INestApplication;
let db: PrismaClient;
let founder: Agent;
let admin: Agent;
let leader: Agent;
let seller: Agent;
let sellerId = '';
let other: Agent;
let otherId = '';
let sellerShift = '';

async function staff(
  email: string,
  roleKey: string,
  departmentKey: string,
): Promise<{ agent: Agent; id: string }> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  const dept = await db.department.upsert({
    where: { organizationId_key: { organizationId: org.id, key: departmentKey } },
    update: {},
    create: { organizationId: org.id, key: departmentKey, name: departmentKey },
  });
  const user = await db.user.create({
    data: {
      organizationId: org.id,
      branchId: branch.id,
      departmentId: dept.id,
      email,
      displayName: email.split('@')[0] ?? email,
      status: 'active',
      passwordHash: await hashPassword(PASSWORD),
      roles: { create: { roleId: role.id } },
    },
  });
  return { agent: (await signInAndEnroll(app, email, PASSWORD)).agent, id: user.id };
}

const today = () => new Date().toISOString().slice(0, 10);

beforeAll(async () => {
  applyTestEnv();
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  founder = (await staff('att.founder@demo.test', 'founder', 'management')).agent;
  admin = (await staff('att.admin@demo.test', 'admin', 'management')).agent;
  leader = (await staff('att.leader@demo.test', 'team_leader', 'att-field')).agent;
  const s = await staff('att.seller@demo.test', 'staff', 'att-field');
  seller = s.agent;
  sellerId = s.id;
  const o = await staff('att.other@demo.test', 'staff', 'att-office');
  other = o.agent;
  otherId = o.id;
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
});

describe('signing in and out', () => {
  it('needs a location by default', async () => {
    const res = await seller
      .post('/api/v1/attendance/sign-in')
      .send({ location: null, source: 'web' })
      .expect(400);
    expect(JSON.stringify(res.body)).toContain('location');
  });

  it('saves the sign-in place encrypted and refuses a second sign-in', async () => {
    const res = await seller
      .post('/api/v1/attendance/sign-in')
      .send({ location: OFFICE, note: 'Morning route', source: 'app' })
      .expect(201);
    const me = res.body as MyAttendanceView;
    expect(me.open?.signIn).toEqual(OFFICE);
    expect(me.open?.signInSource).toBe('app');
    sellerShift = me.open?.id ?? '';

    const row = await db.attendanceShift.findUniqueOrThrow({ where: { id: sellerShift } });
    expect(row.signInLocEnc).not.toBeNull();
    expect(Buffer.from(row.signInLocEnc ?? []).toString('latin1')).not.toContain('25.2048');

    await seller
      .post('/api/v1/attendance/sign-in')
      .send({ location: OFFICE, source: 'web' })
      .expect(409);
  });

  it('writes the audit log without coordinates', async () => {
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'attendance.sign_in', entityId: sellerShift },
    });
    expect(JSON.stringify({ m: audit.metadata, d: audit.diff })).not.toContain('25.2048');
    expect(audit.metadata).toMatchObject({ withLocation: true, source: 'app' });
  });
});

describe('live tracking', () => {
  it('is refused while the business has it off', async () => {
    await seller
      .post('/api/v1/attendance/points')
      .send({ points: [{ at: new Date().toISOString(), ...CLIENT }] })
      .expect(409);
  });

  it('only admins change the settings, and bad tile addresses are refused', async () => {
    const body = {
      requireLocation: true,
      trackingEnabled: true,
      trackingIntervalSec: 120,
      autoSignOutHours: 12,
      retentionDays: 30,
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
    await leader.put('/api/v1/attendance/settings').send(body).expect(403);
    await seller.put('/api/v1/attendance/settings').send(body).expect(403);
    await admin
      .put('/api/v1/attendance/settings')
      .send({ ...body, mapTileUrl: 'http://tiles.example/{z}/{x}/{y}.png' })
      .expect(400);
    const res = await admin.put('/api/v1/attendance/settings').send(body).expect(200);
    expect((res.body as AttendanceSettingsView).map.tileUrl).toContain('openstreetmap');
  });

  it('needs the person to agree first', async () => {
    await seller
      .post('/api/v1/attendance/points')
      .send({ points: [{ at: new Date().toISOString(), ...CLIENT }] })
      .expect(409);
    const res = await seller
      .put('/api/v1/attendance/tracking-consent')
      .send({ consent: true })
      .expect(200);
    expect((res.body as MyAttendanceView).consentAt).not.toBeNull();
  });

  it('keeps points inside the shift once, and drops ones from before', async () => {
    const now = Date.now();
    const points = [
      { at: new Date(now - 86_400_000).toISOString(), ...CLIENT },
      { at: new Date(now).toISOString(), ...CLIENT },
      { at: new Date(now + 1000).toISOString(), ...OFFICE },
    ];
    const first = await seller.post('/api/v1/attendance/points').send({ points }).expect(201);
    expect(first.body).toEqual({ stored: 2 });
    const again = await seller.post('/api/v1/attendance/points').send({ points }).expect(201);
    expect(again.body).toEqual({ stored: 0 });
  });
});

describe('what managers see', () => {
  it('a team leader sees their department, not other departments', async () => {
    await other
      .post('/api/v1/attendance/sign-in')
      .send({ location: CLIENT, source: 'web' })
      .expect(201);
    const res = await leader
      .get(`/api/v1/attendance/shifts?from=${today()}&to=${today()}&tz=UTC`)
      .expect(200);
    const users = (res.body as ShiftView[]).map((s) => s.user.id);
    expect(users).toContain(sellerId);
    expect(users).not.toContain(otherId);
    const people = await leader.get('/api/v1/attendance/people').expect(200);
    const seen = (people.body as AttendancePerson[]).find((p) => p.id === sellerId);
    expect(seen?.signedIn).toBe(true);
    expect(seen?.last).toMatchObject({ latitude: OFFICE.latitude });
  });

  it('staff see only themselves', async () => {
    const res = await other
      .get(`/api/v1/attendance/shifts?from=${today()}&to=${today()}`)
      .expect(200);
    expect((res.body as ShiftView[]).every((s) => s.user.id === otherId)).toBe(true);
    await other.get(`/api/v1/attendance/shifts/${sellerShift}/track`).expect(404);
  });

  it('shows the route to the manager and records that they looked', async () => {
    const res = await leader.get(`/api/v1/attendance/shifts/${sellerShift}/track`).expect(200);
    const track = res.body as ShiftTrackView;
    expect(track.points).toHaveLength(2);
    expect(track.distanceM).toBeGreaterThan(5000);
    const seen = await db.auditLog.count({
      where: { action: 'attendance.route_view', entityId: sellerShift },
    });
    expect(seen).toBe(1);
  });

  it('only admins close a forgotten shift', async () => {
    await leader.post(`/api/v1/attendance/shifts/${sellerShift}/close`).send({}).expect(403);
    const res = await admin
      .post(`/api/v1/attendance/shifts/${sellerShift}/close`)
      .send({ note: 'Forgot to sign out' })
      .expect(201);
    const shift = res.body as ShiftView;
    expect(shift.endKind).toBe('manager');
    expect(shift.signOut).toBeNull();
    await seller
      .post('/api/v1/attendance/sign-out')
      .send({ location: OFFICE, source: 'web' })
      .expect(409);
  });

  it('stops tracking when the person withdraws consent', async () => {
    await seller
      .post('/api/v1/attendance/sign-in')
      .send({ location: OFFICE, source: 'web' })
      .expect(201);
    await seller.put('/api/v1/attendance/tracking-consent').send({ consent: false }).expect(200);
    await seller
      .post('/api/v1/attendance/points')
      .send({ points: [{ at: new Date().toISOString(), ...CLIENT }] })
      .expect(409);
    const out = await seller
      .post('/api/v1/attendance/sign-out')
      .send({ location: CLIENT, source: 'web' })
      .expect(201);
    const me = out.body as MyAttendanceView;
    expect(me.open).toBeNull();
    expect(me.recent[0]?.signOut).toEqual(CLIENT);
  });
});

describe('the module switch', () => {
  it('hides every route when the business switches attendance off', async () => {
    await founder
      .patch('/api/v1/feature-flags/module.attendance')
      .send({ enabled: false })
      .expect(204);
    await admin.get('/api/v1/attendance/me').expect(404);
    await founder
      .patch('/api/v1/feature-flags/module.attendance')
      .send({ enabled: true })
      .expect(204);
    await admin.get('/api/v1/attendance/me').expect(200);
  });
});
