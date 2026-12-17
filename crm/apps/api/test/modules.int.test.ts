import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import type { MeResponse } from '@flydesk/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, PORTAL_ORIGIN, signInAndEnroll } from './harness.js';

/**
 * Optional business modules (ADR 0036): switching the EA store off removes its permissions from
 * every session and makes its staff, client and machine routes answer 404; switching it back on
 * restores them.
 */
const PASSWORD = 'a long enough password 1';

let app: INestApplication;
let db: PrismaClient;
let founder: Agent;
let admin: Agent;

async function staff(email: string, roleKey: string): Promise<Agent> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  await db.user.create({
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
  return (await signInAndEnroll(app, email, PASSWORD)).agent;
}

const permissions = async (agent: Agent): Promise<string[]> =>
  ((await agent.get('/api/v1/auth/me').expect(200)).body as MeResponse).permissions;

/** Flags are cached for a few seconds per process; the PATCH clears the cache straight away. */
const setStore = (enabled: boolean) =>
  founder.patch('/api/v1/feature-flags/module.ea_store').send({ enabled }).expect(204);

beforeAll(async () => {
  applyTestEnv();
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  founder = await staff('mod.founder@demo.test', 'founder');
  admin = await staff('mod.admin@demo.test', 'admin');
});

afterAll(async () => {
  await setStore(true);
  await db.$disconnect();
  await app.close();
});

describe('EA store module', () => {
  it('is seeded switched on, so an existing business keeps its store', async () => {
    const flag = await db.featureFlag.findFirstOrThrow({ where: { key: 'module.ea_store' } });
    expect(flag.enabled).toBe(true);
    await admin.get('/api/v1/store/products').expect(200);
    expect(await permissions(admin)).toContain('product.read');
  });

  it('only the Founder can switch it', async () => {
    await admin.patch('/api/v1/feature-flags/module.ea_store').send({ enabled: false }).expect(403);
  });

  it('switched off: its permissions, staff routes, client routes and machine routes disappear', async () => {
    await setStore(false);
    const perms = await permissions(admin);
    for (const p of ['product.read', 'license.read', 'payment.read', 'trading_account.read'])
      expect(perms).not.toContain(p);
    expect(perms).toContain('conversation.read');
    const listed = await request(app.getHttpServer() as never)
      .get('/api/v1/modules')
      .expect(200);
    expect(listed.body).toEqual({
      enabled: ['social', 'lead_automation', 'attendance', 'company_email'],
    });
    await admin.get('/api/v1/store/products').expect(404);
    await founder.get('/api/v1/store/products').expect(404);
    const http = request(app.getHttpServer() as never);
    await http
      .post('/api/v1/portal/auth/otp')
      .set('Origin', PORTAL_ORIGIN)
      .send({ email: 'client@demo.test' })
      .expect(404);
    await http.get('/api/v1/portal/store/products').set('Origin', PORTAL_ORIGIN).expect(404);
    await http.post('/api/v1/licences/check').send({}).expect(404);
    // Core features stay.
    await admin.get('/api/v1/inbox/conversations').expect(200);
    const audit = await db.auditLog.findFirst({
      where: { action: 'feature_flag.changed', entityId: 'module.ea_store' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit?.diff).toEqual({ enabled: { from: true, to: false } });
  });

  it('switched back on: everything returns', async () => {
    await setStore(true);
    await admin.get('/api/v1/store/products').expect(200);
    expect(await permissions(admin)).toContain('product.read');
    const listed = await request(app.getHttpServer() as never)
      .get('/api/v1/modules')
      .expect(200);
    expect(listed.body).toEqual({
      enabled: ['ea_store', 'social', 'lead_automation', 'attendance', 'company_email'],
    });
  });
});
