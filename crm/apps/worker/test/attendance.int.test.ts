import { createPrismaClient, type PrismaClient } from '@flydesk/db';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { PushMessage, PushSender, SendResult } from '../src/fcm.js';
import {
  attendanceHousekeeping,
  markAbsences,
  noticeText,
  sweepAttendanceNotices,
} from '../src/jobs/attendance.js';

class Recorder implements PushSender {
  sent: PushMessage[] = [];
  send(m: PushMessage): Promise<SendResult> {
    this.sent.push(m);
    return Promise.resolve('sent');
  }
}

let prisma: PrismaClient;

beforeAll(() => {
  prisma = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('attendance housekeeping (ADR 0048)', () => {
  it('closes forgotten shifts at the limit and deletes old tracking points', async () => {
    const org = await prisma.organization.findFirstOrThrow();
    const branch = await prisma.branch.findFirstOrThrow();
    const user = await prisma.user.create({
      data: {
        organizationId: org.id,
        branchId: branch.id,
        email: 'att.housekeeping@demo.test',
        displayName: 'Field Seller',
        status: 'active',
      },
    });
    await prisma.attendanceSettings.create({
      data: { organizationId: org.id, autoSignOutHours: 10, retentionDays: 30 },
    });
    const now = new Date('2026-12-11T12:00:00Z');
    const hour = 3_600_000;
    const old = await prisma.attendanceShift.create({
      data: {
        organizationId: org.id,
        branchId: branch.id,
        userId: user.id,
        signInAt: new Date(now.getTime() - 40 * 24 * hour),
        signOutAt: new Date(now.getTime() - 40 * 24 * hour + 8 * hour),
        endKind: 'self',
      },
    });
    const forgotten = await prisma.attendanceShift.create({
      data: {
        organizationId: org.id,
        branchId: branch.id,
        userId: user.id,
        signInAt: new Date(now.getTime() - 11 * hour),
        openKey: user.id,
      },
    });
    const blob = new Uint8Array([1, 2, 3]);
    await prisma.locationPoint.createMany({
      data: [
        {
          organizationId: org.id,
          shiftId: old.id,
          userId: user.id,
          at: new Date(now.getTime() - 40 * 24 * hour + hour),
          locEnc: blob,
        },
        {
          organizationId: org.id,
          shiftId: forgotten.id,
          userId: user.id,
          at: new Date(now.getTime() - 2 * hour),
          locEnc: blob,
        },
      ],
    });

    expect(await attendanceHousekeeping(prisma, now)).toEqual({ closed: 1, pruned: 1 });
    const closed = await prisma.attendanceShift.findUniqueOrThrow({ where: { id: forgotten.id } });
    expect(closed.endKind).toBe('auto');
    expect(closed.openKey).toBeNull();
    expect(closed.signOutAt?.getTime()).toBe(now.getTime() - hour);
    expect(await prisma.locationPoint.count({ where: { shiftId: forgotten.id } })).toBe(1);
    expect(await prisma.attendanceShift.count({ where: { id: old.id } })).toBe(1);
    const audit = await prisma.auditLog.count({
      where: { action: 'attendance.auto_sign_out', entityId: forgotten.id },
    });
    expect(audit).toBe(1);
    // Safe to run again.
    expect(await attendanceHousekeeping(prisma, now)).toEqual({ closed: 0, pruned: 0 });
  });
});

describe('absences and notices (ADR 0049)', () => {
  it('tells people with no sign-in and no leave once the working day is over, once', async () => {
    const org = await prisma.organization.findFirstOrThrow();
    const branch = await prisma.branch.findFirstOrThrow();
    const role = await prisma.role.findUniqueOrThrow({
      where: { organizationId_key: { organizationId: org.id, key: 'staff' } },
    });
    await prisma.attendanceSettings.update({
      where: { organizationId: org.id },
      data: {
        workStart: '09:00',
        workEnd: '18:00',
        workDays: [1, 2, 3, 4, 5],
        countFrom: new Date('2026-12-01T00:00:00Z'),
        notifyStaff: true,
      },
    });
    const person = async (name: string) =>
      prisma.user.create({
        data: {
          organizationId: org.id,
          branchId: branch.id,
          email: `${name}@demo.test`,
          displayName: name,
          status: 'active',
          createdAt: new Date('2026-12-01T00:00:00Z'),
          roles: { create: { roleId: role.id } },
        },
      });
    const absent = await person('att.absent');
    const present = await person('att.present');
    const onLeave = await person('att.leave');
    const ids = [absent.id, present.id, onLeave.id];
    // Monday 14 December 2026: 09:05 and 19:00 in Dubai.
    await prisma.attendanceShift.create({
      data: {
        organizationId: org.id,
        branchId: branch.id,
        userId: present.id,
        signInAt: new Date('2026-12-14T05:05:00Z'),
        signOutAt: new Date('2026-12-14T13:00:00Z'),
        endKind: 'self',
      },
    });
    await prisma.leaveDay.create({
      data: {
        organizationId: org.id,
        branchId: branch.id,
        userId: onLeave.id,
        day: new Date('2026-12-14T00:00:00Z'),
        kind: 'sick',
        createdBy: present.id,
      },
    });
    const notices = () =>
      prisma.attendanceNotice.findMany({ where: { userId: { in: ids }, kind: 'absent' } });

    // Before the end of the working day nobody is absent yet.
    await markAbsences(prisma, new Date('2026-12-14T12:00:00Z'));
    expect(await notices()).toHaveLength(0);
    // Saturday is not a working day.
    await markAbsences(prisma, new Date('2026-12-19T15:00:00Z'));
    expect(await notices()).toHaveLength(0);

    await markAbsences(prisma, new Date('2026-12-14T15:00:00Z'));
    await markAbsences(prisma, new Date('2026-12-14T15:10:00Z'));
    const marked = await notices();
    expect(marked.map((n) => n.userId)).toEqual([absent.id]);
    expect(marked[0]?.day.toISOString().slice(0, 10)).toBe('2026-12-14');
    expect(
      await prisma.auditLog.count({
        where: { action: 'attendance.absent_notice', entityId: absent.id },
      }),
    ).toBe(1);

    // The phone gets it once.
    const session = await prisma.session.create({
      data: {
        principalType: 'staff',
        userId: absent.id,
        stage: 'active',
        accessHash: `att-a-${String(Date.now())}`,
        accessExpiresAt: new Date(Date.now() + 15 * 60_000),
        refreshHash: `att-r-${String(Date.now())}`,
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
      },
    });
    await prisma.pushDevice.create({
      data: {
        organizationId: org.id,
        userId: absent.id,
        sessionId: session.id,
        token: 'fcm-token-attendance-abcdefghijklmnopqrstuvwxyz',
        platform: 'android',
      },
    });
    const phone = new Recorder();
    await sweepAttendanceNotices(prisma, phone);
    await sweepAttendanceNotices(prisma, phone);
    const mine = phone.sent.filter((m) => m.token.includes('attendance'));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ title: 'Marked absent', data: { url: '/attendance' } });
  });

  it('words each notice', () => {
    const day = new Date('2026-12-14T00:00:00Z');
    expect(noticeText({ kind: 'late', day, endDay: null, minutes: 20 }).body).toContain('20 min');
    expect(
      noticeText({ kind: 'leave', day, endDay: new Date('2026-12-16T00:00:00Z'), minutes: null })
        .body,
    ).toBe('You are on leave 14 Dec – 16 Dec.');
  });
});
