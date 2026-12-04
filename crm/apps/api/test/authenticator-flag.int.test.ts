import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import type { MeResponse } from '@flydesk/shared';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, browser, signInAndEnroll } from './harness.js';

/**
 * Authenticator switch (ADR 0043): with `auth.authenticator` off, staff sign in with their email or
 * staff ID and password alone; switching it back on asks for the code again.
 */
const PASSWORD = 'a long enough password 1';

let app: INestApplication;
let db: PrismaClient;
let founder: Agent;

async function createStaff(
  login: { email?: string; loginId?: string },
  roleKey: string,
): Promise<void> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  await db.user.create({
    data: {
      organizationId: org.id,
      branchId: branch.id,
      email: login.email ?? null,
      loginId: login.loginId ?? null,
      displayName: login.email ?? login.loginId ?? 'staff',
      status: 'active',
      passwordHash: await hashPassword(PASSWORD),
      roles: { create: { roleId: role.id } },
    },
  });
}

const setAuthenticator = (enabled: boolean) =>
  founder.patch('/api/v1/feature-flags/auth.authenticator').send({ enabled }).expect(204);

beforeAll(async () => {
  applyTestEnv();
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  await createStaff({ email: 'authflag.founder@demo.test' }, 'founder');
  founder = (await signInAndEnroll(app, 'authflag.founder@demo.test', PASSWORD)).agent;
  await createStaff({ email: 'authflag.agent@demo.test' }, 'staff');
  await createStaff({ loginId: 'af1001' }, 'staff');
});

afterAll(async () => {
  await setAuthenticator(true);
  await db.$disconnect();
  await app.close();
});

describe('authenticator switch', () => {
  it('is seeded on, so an existing business keeps asking for the code', async () => {
    const flag = await db.featureFlag.findFirstOrThrow({ where: { key: 'auth.authenticator' } });
    expect(flag.enabled).toBe(true);
    const me = (await founder.get('/api/v1/auth/me').expect(200)).body as MeResponse;
    expect(me.authenticatorRequired).toBe(true);
    const res = await browser(app)
      .post('/api/v1/auth/login')
      .send({ email: 'authflag.agent@demo.test', password: PASSWORD })
      .expect(200);
    expect(res.body).toEqual({ next: 'enroll' });
  });

  it('switched off: email or staff ID and password open a full session', async () => {
    await setAuthenticator(false);
    for (const login of ['authflag.agent@demo.test', 'af1001']) {
      const agent = browser(app);
      const res = await agent
        .post('/api/v1/auth/login')
        .send({ email: login, password: PASSWORD })
        .expect(200);
      expect(res.body).toEqual({ next: 'done' });
      const me = (await agent.get('/api/v1/auth/me').expect(200)).body as MeResponse;
      expect(me.authenticatorRequired).toBe(false);
      await agent.get('/api/v1/inbox/conversations').expect(200);
    }
    const user = await db.user.findFirstOrThrow({ where: { email: 'authflag.agent@demo.test' } });
    const logins = await db.auditLog.count({ where: { action: 'auth.login', actorId: user.id } });
    expect(logins).toBeGreaterThan(0);
  });

  it('a wrong password is still refused when the switch is off', async () => {
    await browser(app)
      .post('/api/v1/auth/login')
      .send({ email: 'authflag.agent@demo.test', password: 'not the password at all' })
      .expect(401);
  });

  it('switched back on: the code is asked for again', async () => {
    await setAuthenticator(true);
    const res = await browser(app)
      .post('/api/v1/auth/login')
      .send({ email: 'af1001', password: PASSWORD })
      .expect(200);
    expect(res.body).toEqual({ next: 'enroll' });
  });
});
