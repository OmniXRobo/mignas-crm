import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { applyTestEnv, browser, signInAndEnroll, type SignedInStaff } from './harness.js';

/** The phone app registering for new-chat notifications (ADR 0029). */
const PASSWORD = 'a long enough password 1';
const TOKEN = 'fcm:APA91bH-phone-token_0123456789abcdef';

let app: INestApplication;
let db: PrismaClient;
let ana: SignedInStaff;
let ben: SignedInStaff;

async function staff(email: string): Promise<SignedInStaff> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: 'sales_executive' } });
  await db.user.create({
    data: {
      organizationId: org.id,
      branchId: branch.id,
      email,
      displayName: email,
      status: 'active',
      passwordHash: await hashPassword(PASSWORD),
      roles: { create: { roleId: role.id } },
    },
  });
  return signInAndEnroll(app, email, PASSWORD);
}

beforeAll(async () => {
  applyTestEnv();
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  ana = await staff('push.ana@demo.test');
  ben = await staff('push.ben@demo.test');
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
});

describe('phone notifications', () => {
  it('needs a signed-in staff member and a well-formed token', async () => {
    await browser(app)
      .put('/api/v1/push/devices')
      .send({ token: TOKEN, platform: 'android' })
      .expect(401);
    await ana.agent
      .put('/api/v1/push/devices')
      .send({ token: 'x', platform: 'android' })
      .expect(400);
    await ana.agent
      .put('/api/v1/push/devices')
      .send({ token: TOKEN, platform: 'windows' })
      .expect(400);
  });

  it('ties the phone to the session that registered it, once', async () => {
    await ana.agent
      .put('/api/v1/push/devices')
      .send({ token: TOKEN, platform: 'android' })
      .expect(204);
    await ana.agent
      .put('/api/v1/push/devices')
      .send({ token: TOKEN, platform: 'android' })
      .expect(204);
    const rows = await db.pushDevice.findMany({ where: { token: TOKEN }, include: { user: true } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.user.email).toBe('push.ana@demo.test');
    const session = await db.session.findUniqueOrThrow({ where: { id: rows[0]?.sessionId ?? '' } });
    expect(session.userId).toBe(rows[0]?.userId);
    const audits = await db.auditLog.count({
      where: { action: 'push.device_registered', actorId: rows[0]?.userId ?? '' },
    });
    expect(audits).toBe(1);
  });

  it('moves the phone to whoever signs in on it next', async () => {
    await ben.agent
      .put('/api/v1/push/devices')
      .send({ token: TOKEN, platform: 'android' })
      .expect(204);
    const row = await db.pushDevice.findUniqueOrThrow({
      where: { token: TOKEN },
      include: { user: true },
    });
    expect(row.user.email).toBe('push.ben@demo.test');
  });
});
