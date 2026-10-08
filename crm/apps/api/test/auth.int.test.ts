import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, type PrismaClient } from '@flydesk/db';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import {
  applyTestEnv,
  browser,
  cookieValue,
  signInAndEnroll,
  type SignedInStaff,
  server,
  STAFF_ORIGIN,
  totpCode,
} from './harness.js';

/** The seed gives the Founder a one-time password; the first test block replaces it. */
const ONE_TIME_PASSWORD = 'correct horse battery';
const FOUNDER = { email: 'founder@demo.test', password: ONE_TIME_PASSWORD };

let app: INestApplication;
let db: PrismaClient;
let founder: SignedInStaff;
/** The Founder's trusted-device token; it rotates on every use. */
let deviceToken: string;

beforeAll(async () => {
  applyTestEnv();
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  founder = await signInAndEnroll(app, FOUNDER.email, ONE_TIME_PASSWORD);
  deviceToken = founder.deviceToken;
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
});

describe('health', () => {
  it('reports ready with a reachable database', async () => {
    await request(server(app))
      .get('/api/v1/health/ready')
      .expect(200, { status: 'ok', database: 'ok' });
  });
});

describe('one-time password from the seed', () => {
  it('blocks everything but the auth routes until the Founder picks their own', async () => {
    const me = await founder.agent.get('/api/v1/auth/me').expect(200);
    expect((me.body as { passwordMustChange: boolean }).passwordMustChange).toBe(true);
    const blocked = await founder.agent.get('/api/v1/users').expect(403);
    expect((blocked.body as { type: string }).type).toMatch(/password-change-required$/);
    await founder.agent.get('/api/v1/auth/sessions').expect(200);
  });

  it('rejects a wrong current password, a reused one and one containing the email name', async () => {
    const wrong = await founder.agent
      .post('/api/v1/auth/password')
      .send({ currentPassword: 'not my password', newPassword: 'a brand new password' })
      .expect(400);
    expect(JSON.stringify(wrong.body)).toContain('currentPassword');
    await founder.agent
      .post('/api/v1/auth/password')
      .send({ currentPassword: ONE_TIME_PASSWORD, newPassword: ONE_TIME_PASSWORD })
      .expect(400);
    await founder.agent
      .post('/api/v1/auth/password')
      .send({ currentPassword: ONE_TIME_PASSWORD, newPassword: 'my founder password 1' })
      .expect(400);
    await founder.agent
      .post('/api/v1/auth/password')
      .send({ currentPassword: ONE_TIME_PASSWORD, newPassword: 'too short' })
      .expect(400);
  });

  it('unlocks the account, signs out other sessions and retires the old password', async () => {
    const other = await browser(app)
      .post('/api/v1/auth/login')
      .set('Cookie', `fd_dev=${deviceToken}`)
      .send(FOUNDER)
      .expect(200, { next: 'done' });
    deviceToken = cookieValue(other.headers['set-cookie'], 'fd_dev');
    const otherAccess = cookieValue(other.headers['set-cookie'], 'fd_at');

    const newPassword = 'a sentence I picked myself';
    await founder.agent
      .post('/api/v1/auth/password')
      .send({ currentPassword: ONE_TIME_PASSWORD, newPassword })
      .expect(204);
    FOUNDER.password = newPassword;

    await founder.agent.get('/api/v1/users').expect(200);
    const me = await founder.agent.get('/api/v1/auth/me').expect(200);
    expect((me.body as { passwordMustChange: boolean }).passwordMustChange).toBe(false);
    await browser(app).get('/api/v1/auth/me').set('Cookie', `fd_at=${otherAccess}`).expect(401);
    await browser(app)
      .post('/api/v1/auth/login')
      .send({ email: FOUNDER.email, password: ONE_TIME_PASSWORD })
      .expect(401);
    const audit = await db.auditLog.findFirst({
      where: { action: 'auth.password_changed' },
      orderBy: { seq: 'desc' },
    });
    expect(audit?.actorId).toBeTruthy();
    expect(audit?.entityId).toBe(audit?.actorId);
  });
});

describe('password step', () => {
  it('gives the same answer for an unknown email and a wrong password', async () => {
    const a = await browser(app)
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@demo.test', password: 'whatever-password' })
      .expect(401);
    const b = await browser(app)
      .post('/api/v1/auth/login')
      .send({ email: FOUNDER.email, password: 'wrong-password!!' })
      .expect(401);
    expect((a.body as { detail: string }).detail).toBe((b.body as { detail: string }).detail);
    expect(a.headers['content-type']).toMatch(/application\/problem\+json/);
    expect((a.body as { requestId: string }).requestId).toBeTruthy();
  });

  it('asks a new device for the authenticator code before any data access', async () => {
    const agent = browser(app);
    await agent.post('/api/v1/auth/login').send(FOUNDER).expect(200, { next: 'mfa' });
    const res = await agent.get('/api/v1/users').expect(401);
    expect((res.body as { type: string }).type).toMatch(/mfa-required/);
  });

  it('locks an account after five wrong passwords', async () => {
    const email = 'lockme@demo.test';
    const org = await db.organization.findFirstOrThrow();
    const branch = await db.branch.findFirstOrThrow();
    const { hashPassword } = await import('@flydesk/db');
    await db.user.create({
      data: {
        organizationId: org.id,
        branchId: branch.id,
        email,
        displayName: 'Lock Me',
        status: 'active',
        passwordHash: await hashPassword('the right password'),
      },
    });
    for (let i = 0; i < 5; i++)
      await browser(app)
        .post('/api/v1/auth/login')
        .send({ email, password: 'wrong password!' })
        .expect(401);
    await browser(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'the right password' })
      .expect(429);
    const audit = await db.auditLog.findFirst({ where: { action: 'auth.account_locked' } });
    expect(audit).not.toBeNull();
  });
});

describe('authenticator once per device', () => {
  it('rejects a replayed TOTP code', async () => {
    const agent = browser(app);
    await agent.post('/api/v1/auth/login').send(FOUNDER).expect(200);
    // The code used at enrolment is still inside the ±30 s window, but its time step is spent.
    await agent.post('/api/v1/auth/mfa/totp/verify').send({ code: founder.enrollCode }).expect(401);
  });

  it('lets a trusted device sign in with the password alone', async () => {
    const { agent } = await signInTrusted();
    const me = await agent.get('/api/v1/auth/me').expect(200);
    expect((me.body as { email: string }).email).toBe(FOUNDER.email);
  });

  it('rotates the device token, so a copied old token asks for the code again', async () => {
    const stale = deviceToken;
    await signInTrusted();
    await request(server(app))
      .post('/api/v1/auth/login')
      .set('Origin', STAFF_ORIGIN)
      .set('Cookie', `fd_dev=${stale}`)
      .send(FOUNDER)
      .expect(200, { next: 'mfa' });
  });

  it('asks for the code again after the device is forgotten', async () => {
    const { agent } = await signInTrusted();
    const list = await agent.get('/api/v1/auth/devices').expect(200);
    const current = (list.body as { id: string; current: boolean }[]).find((d) => d.current);
    expect(current).toBeDefined();
    await agent.delete(`/api/v1/auth/devices/${current?.id ?? ''}`).expect(204);
    await request(server(app))
      .post('/api/v1/auth/login')
      .set('Origin', STAFF_ORIGIN)
      .set('Cookie', `fd_dev=${deviceToken}`)
      .send(FOUNDER)
      .expect(200, { next: 'mfa' });
    // Re-trust a browser for the remaining tests.
    const fresh = browser(app);
    await fresh.post('/api/v1/auth/login').send(FOUNDER).expect(200, { next: 'mfa' });
    const ok = await fresh
      .post('/api/v1/auth/mfa/totp/verify')
      .send({ code: totpCode(founder.secret, 1) })
      .expect(204);
    deviceToken = cookieValue(ok.headers['set-cookie'], 'fd_dev');
  });

  it('keeps the device trusted after logout', async () => {
    const { agent } = await signInTrusted();
    await agent.post('/api/v1/auth/logout').expect(204);
    await agent.get('/api/v1/auth/me').expect(401);
    await signInTrusted();
  });

  it('returns the Founder profile with every permission', async () => {
    const me = await founder.agent.get('/api/v1/auth/me').expect(200);
    const body = me.body as { level: number; permissions: string[]; mfa: { totp: boolean } };
    expect(body.level).toBe(0);
    expect(body.mfa.totp).toBe(true);
    expect(body.permissions).toContain('role.manage');
  });
});

describe('sessions', () => {
  it('rotates the refresh token and revokes the session when an old one is replayed', async () => {
    const { agent } = await signInTrusted();
    const first = await agent.post('/api/v1/auth/refresh').expect(204);
    const oldRefresh = cookieValue(first.headers['set-cookie'], 'fd_rt');
    await agent.post('/api/v1/auth/refresh').expect(204);
    await agent.get('/api/v1/auth/me').expect(200);

    // Attacker replays the first (already rotated) token after the race window.
    const session = await db.session.findFirstOrThrow({
      where: { previousRefreshHash: { not: null }, revokedAt: null },
      orderBy: { refreshRotatedAt: 'desc' },
    });
    await db.session.update({
      where: { id: session.id },
      data: { refreshRotatedAt: new Date(Date.now() - 60_000) },
    });
    await request(server(app))
      .post('/api/v1/auth/refresh')
      .set('Origin', STAFF_ORIGIN)
      .set('Cookie', `fd_rt=${oldRefresh}`)
      .expect(401);
    await agent.get('/api/v1/auth/me').expect(401);
  });

  it('keeps a device that is used signed in: every refresh pushes the end out 30 days', async () => {
    const { agent } = await signInTrusted();
    const session = await db.session.findFirstOrThrow({
      where: { principalType: 'staff', revokedAt: null, stage: 'active' },
      orderBy: { createdAt: 'desc' },
    });
    // Pretend the session was about to run out.
    await db.session.update({
      where: { id: session.id },
      data: { expiresAt: new Date(Date.now() + 60 * 60_000) },
    });
    const res = await agent.post('/api/v1/auth/refresh').expect(204);
    const after = await db.session.findUniqueOrThrow({ where: { id: session.id } });
    const day = 24 * 60 * 60_000;
    expect(after.expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * day);
    const rt = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith('fd_rt='),
    );
    const expires = /Expires=([^;]+)/i.exec(rt ?? '')?.[1];
    expect(new Date(expires ?? 0).getTime()).toBeGreaterThan(Date.now() + 29 * day);
    await agent.get('/api/v1/auth/me').expect(200);
  });

  it('lets a user see and revoke their other sessions', async () => {
    const other = await signInTrusted();
    const list = await founder.agent.get('/api/v1/auth/sessions').expect(200);
    const sessions = list.body as { id: string; current: boolean }[];
    const target = sessions.find((s) => !s.current);
    expect(target).toBeDefined();
    await founder.agent.delete(`/api/v1/auth/sessions/${target?.id ?? ''}`).expect(204);
    const still = await other.agent.get('/api/v1/auth/me');
    expect([200, 401]).toContain(still.status);
  });

  it('logout ends the session', async () => {
    const s = await signInTrusted();
    await s.agent.post('/api/v1/auth/logout').expect(204);
    await s.agent.get('/api/v1/auth/me').expect(401);
  });
});

describe('rate limiting', () => {
  it('throttles repeated login attempts per client', async () => {
    process.env.RATE_LIMIT_DISABLED = 'false';
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 12; i++) {
        statuses.push(
          (
            await browser(app)
              .post('/api/v1/auth/login')
              .send({ email: 'x@demo.test', password: 'nope-nope-nope' })
          ).status,
        );
      }
      expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
      expect(statuses.slice(10)).toEqual([429, 429]);
    } finally {
      process.env.RATE_LIMIT_DISABLED = 'true';
    }
  });
});

describe('CSRF origin check', () => {
  it('rejects state-changing requests from a foreign origin', async () => {
    await request(server(app))
      .post('/api/v1/auth/login')
      .set('Origin', 'https://evil.example')
      .send(FOUNDER)
      .expect(403);
    await request(server(app)).post('/api/v1/auth/login').send(FOUNDER).expect(403);
  });
});

describe('audit log', () => {
  it('is append-only at the database level', async () => {
    await expect(db.$executeRawUnsafe(`UPDATE audit_logs SET action = 'x'`)).rejects.toThrow(
      /append-only/,
    );
    await expect(db.$executeRawUnsafe(`DELETE FROM audit_logs`)).rejects.toThrow(/append-only/);
  });

  it('has an intact hash chain covering everything above', async () => {
    const res = await founder.agent.get('/api/v1/audit-logs/verify').expect(200);
    const body = res.body as { ok: boolean; checked: number };
    expect(body.ok).toBe(true);
    expect(body.checked).toBeGreaterThan(10);
  });

  it('lists newest events first with actor names', async () => {
    const res = await founder.agent.get('/api/v1/audit-logs?limit=5').expect(200);
    const body = res.body as { items: { seq: string; action: string }[] };
    expect(body.items).toHaveLength(5);
    expect(BigInt(body.items[0]?.seq ?? '0')).toBeGreaterThan(BigInt(body.items[4]?.seq ?? '0'));
  });
});

/** Password-only sign-in from a new browser that carries the Founder's trusted-device cookie. */
async function signInTrusted(): Promise<{ agent: ReturnType<typeof browser> }> {
  const agent = browser(app);
  const res = await agent
    .post('/api/v1/auth/login')
    .set('Cookie', `fd_dev=${deviceToken}`)
    .send(FOUNDER)
    .expect(200, { next: 'done' });
  deviceToken = cookieValue(res.headers['set-cookie'], 'fd_dev');
  return { agent };
}
