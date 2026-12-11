import { createPrismaClient, type PrismaClient } from '@flydesk/db';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { attendanceHousekeeping } from '../src/jobs/attendance.js';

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
