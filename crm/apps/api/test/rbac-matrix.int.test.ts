import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { applyTestEnv, type Agent, browser, PORTAL_ORIGIN, signInAndEnroll } from './harness.js';

/**
 * The permission matrix over real HTTP: each seeded role signs in (password + MFA) and is checked
 * against every Phase 0 endpoint. Expected outcomes mirror docs/RBAC_MATRIX.md.
 */
const PASSWORD = 'a long enough password 1';

type Probe = {
  name: string;
  call: (a: Agent, ctx: { someUserId: string }) => Promise<{ status: number }>;
};

const PROBES: Probe[] = [
  { name: 'list users', call: (a) => a.get('/api/v1/users') },
  { name: 'list roles', call: (a) => a.get('/api/v1/roles') },
  { name: 'read audit log', call: (a) => a.get('/api/v1/audit-logs?limit=1') },
  { name: 'read feature flags', call: (a) => a.get('/api/v1/feature-flags') },
  {
    name: 'toggle feature flag',
    call: (a) => a.patch('/api/v1/feature-flags/google_ads').send({ enabled: false }),
  },
  {
    name: 'change roles',
    call: (a, c) =>
      a.put(`/api/v1/users/${c.someUserId}/roles`).send({ roleKeys: ['sales_executive'] }),
  },
];

const EXPECT: Record<string, Record<string, 'allow' | 'deny'>> = {
  owner: {
    'list users': 'allow',
    'list roles': 'allow',
    'read audit log': 'allow',
    'read feature flags': 'allow',
    'toggle feature flag': 'deny',
    'change roles': 'deny',
  },
  sales_manager: {
    'list users': 'allow',
    'list roles': 'deny',
    'read audit log': 'deny',
    'read feature flags': 'deny',
    'toggle feature flag': 'deny',
    'change roles': 'deny',
  },
  hr_manager: {
    'list users': 'allow',
    'list roles': 'deny',
    'read audit log': 'deny',
    'read feature flags': 'deny',
    'toggle feature flag': 'deny',
    'change roles': 'deny',
  },
  sales_executive: {
    'list users': 'deny',
    'list roles': 'deny',
    'read audit log': 'deny',
    'read feature flags': 'deny',
    'toggle feature flag': 'deny',
    'change roles': 'deny',
  },
  recruiter: {
    'list users': 'deny',
    'list roles': 'deny',
    'read audit log': 'deny',
    'read feature flags': 'deny',
    'toggle feature flag': 'deny',
    'change roles': 'deny',
  },
  accountant: {
    'list users': 'deny',
    'list roles': 'deny',
    'read audit log': 'deny',
    'read feature flags': 'deny',
    'toggle feature flag': 'deny',
    'change roles': 'deny',
  },
};

const DEPARTMENT: Record<string, string> = {
  owner: 'management',
  sales_manager: 'sales',
  hr_manager: 'hr',
  sales_executive: 'sales',
  recruiter: 'hr',
  accountant: 'finance',
};

let app: INestApplication;
let founder: Agent;
const agents = new Map<string, Agent>();
const userIds = new Map<string, string>();

beforeAll(async () => {
  applyTestEnv();
  app = await createApp({ logger: false });
  await app.init();
  // The seeded Founder is already enrolled by auth.int.test.ts, so this file uses its own Founder.
  founder = await founderSession();
  for (const role of Object.keys(EXPECT)) {
    const email = `${role}@demo.test`;
    const invite = await founder
      .post('/api/v1/users')
      .send({
        email,
        displayName: role.replace('_', ' '),
        roleKeys: [role],
        departmentKey: DEPARTMENT[role],
      })
      .expect(201);
    const body = invite.body as { userId: string; inviteUrl: string; emailSent: boolean };
    expect(body.emailSent).toBe(true);
    userIds.set(role, body.userId);
    const token = body.inviteUrl.split('/invite/')[1] ?? '';
    await browser(app)
      .post('/api/v1/auth/invite/accept')
      .send({ token, password: PASSWORD })
      .expect(204);
    agents.set(role, (await signInAndEnroll(app, email, PASSWORD)).agent);
  }
});

afterAll(async () => {
  await app.close();
});

/** A second Founder (created directly in the database) keeps this file independent of the others. */
async function founderSession(): Promise<Agent> {
  const { createPrismaClient, hashPassword } = await import('@flydesk/db');
  const db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 1 });
  try {
    const org = await db.organization.findFirstOrThrow();
    const branch = await db.branch.findFirstOrThrow();
    const role = await db.role.findFirstOrThrow({ where: { key: 'founder' } });
    await db.user.upsert({
      where: { organizationId_email: { organizationId: org.id, email: 'founder2@demo.test' } },
      update: {},
      create: {
        organizationId: org.id,
        branchId: branch.id,
        email: 'founder2@demo.test',
        displayName: 'Second Founder',
        status: 'active',
        passwordHash: await hashPassword(PASSWORD),
        roles: { create: { roleId: role.id } },
      },
    });
  } finally {
    await db.$disconnect();
  }
  return (await signInAndEnroll(app, 'founder2@demo.test', PASSWORD)).agent;
}

describe('permission matrix over HTTP', () => {
  for (const [role, expectations] of Object.entries(EXPECT)) {
    for (const probe of PROBES) {
      const expected = expectations[probe.name];
      it(`${role} → ${probe.name}: ${expected}`, async () => {
        const agent = agents.get(role);
        if (!agent) throw new Error(`no agent for ${role}`);
        const res = await probe.call(agent, { someUserId: userIds.get('accountant') ?? '' });
        if (expected === 'deny') expect(res.status).toBe(403);
        else expect([200, 201, 204]).toContain(res.status);
      });
    }
  }
});

describe('scoping', () => {
  it('a manager only lists users in their own department', async () => {
    const res = await agents.get('sales_manager')?.get('/api/v1/users').expect(200);
    const users = (res?.body ?? []) as { email: string; department: string | null }[];
    // Other test files share this database and add their own sales staff; only this file's users
    // (named after their role) are checked by name, and nobody outside Sales may appear.
    expect(
      users
        .map((u) => u.email)
        .filter((e) => /^[a-z_]+@demo\.test$/.test(e))
        .sort(),
    ).toEqual(['sales_executive@demo.test', 'sales_manager@demo.test']);
    expect(users.every((u) => u.department?.toLowerCase() === 'sales')).toBe(true);
  });

  it('an Owner cannot hand out the Founder role', async () => {
    const res = await agents
      .get('owner')
      ?.post('/api/v1/users')
      .send({ email: 'sneaky@demo.test', displayName: 'Sneaky', roleKeys: ['founder'] });
    expect(res?.status).toBe(403);
  });

  it('a manager cannot invite someone without a department', async () => {
    const res = await agents
      .get('sales_manager')
      ?.post('/api/v1/users')
      .send({ email: 'x0@demo.test', displayName: 'X Zero', roleKeys: ['sales_executive'] });
    expect(res?.status).toBe(403);
  });

  it('invite options only offer what the inviter may grant', async () => {
    const res = await agents.get('owner')?.get('/api/v1/users/invite-options').expect(200);
    const body = res?.body as { roles: { level: number }[]; departments: { key: string }[] };
    expect(body.departments.length).toBe(8);
    expect(body.roles.length).toBeGreaterThan(0);
    expect(body.roles.every((r) => r.level > 1)).toBe(true);
    // Managers request invites through approvals (later phase); they get no options today.
    await agents.get('sales_manager')?.get('/api/v1/users/invite-options').expect(403);
  });

  it('a manager can only invite into their own department', async () => {
    const res = await agents
      .get('sales_manager')
      ?.post('/api/v1/users')
      .send({
        email: 'x1@demo.test',
        displayName: 'X One',
        roleKeys: ['sales_executive'],
        departmentKey: 'finance',
      });
    expect(res?.status).toBe(403);
  });
});

describe('the Founder is hidden from everyone else', () => {
  it('no Founder appears in user lists, the roles screen or the audit log', async () => {
    const { createPrismaClient } = await import('@flydesk/db');
    const db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 1 });
    let founderIds: string[];
    try {
      founderIds = (
        await db.userRole.findMany({
          where: { role: { key: 'founder' } },
          select: { userId: true },
        })
      ).map((r) => r.userId);
    } finally {
      await db.$disconnect();
    }
    expect(founderIds.length).toBeGreaterThan(0);

    const owner = agents.get('owner');
    const users = (await owner?.get('/api/v1/users').expect(200))?.body as {
      id: string;
      roles: { key: string }[];
    }[];
    expect(users.length).toBeGreaterThan(0);
    expect(users.some((u) => founderIds.includes(u.id))).toBe(false);
    expect(users.some((u) => u.roles.some((r) => r.key === 'founder'))).toBe(false);

    const roles = (await owner?.get('/api/v1/roles').expect(200))?.body as { key: string }[];
    expect(roles.map((r) => r.key)).not.toContain('founder');

    // An anonymous failed sign-in gives the log a row with no actor, which must stay visible.
    await browser(app)
      .post('/api/v1/auth/login')
      .send({ email: 'nobody-at-all@demo.test', password: 'not a real password' })
      .expect(401);
    const audit = (await owner?.get('/api/v1/audit-logs?limit=200').expect(200))?.body as {
      items: { actorId: string | null; entityType: string | null; entityId: string | null }[];
    };
    expect(audit.items.length).toBeGreaterThan(0);
    for (const row of audit.items) {
      expect(founderIds).not.toContain(row.actorId);
      if (row.entityType === 'user') expect(founderIds).not.toContain(row.entityId);
    }
    expect(audit.items.some((r) => r.actorId === null)).toBe(true);

    const managerView = (await agents.get('sales_manager')?.get('/api/v1/users').expect(200))
      ?.body as { id: string }[];
    expect(managerView.some((u) => founderIds.includes(u.id))).toBe(false);

    // A Founder still sees everything.
    const all = (await founder.get('/api/v1/users').expect(200)).body as { id: string }[];
    expect(founderIds.every((id) => all.some((u) => u.id === id))).toBe(true);
    const founderRoles = (await founder.get('/api/v1/roles').expect(200)).body as { key: string }[];
    expect(founderRoles.map((r) => r.key)).toContain('founder');
  });

  it('a Founder account cannot be managed by anyone else, and looks like it does not exist', async () => {
    const { createPrismaClient } = await import('@flydesk/db');
    const db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 1 });
    let founderId: string;
    try {
      founderId = (await db.user.findFirstOrThrow({ where: { email: 'founder2@demo.test' } })).id;
    } finally {
      await db.$disconnect();
    }
    const owner = agents.get('owner');
    await owner?.post(`/api/v1/users/${founderId}/reset-authenticator`).expect(404);
    await owner
      ?.post(`/api/v1/users/${founderId}/offboard`)
      .send({ reason: 'Trying to remove the Founder' })
      .expect(404);
  });
});

describe('temporary passwords (ADR 0023)', () => {
  const email = 'temp.staff@demo.test';
  let userId = '';
  let temporary = '';

  it('an Owner creates an account with a temporary password that is shown once', async () => {
    const res = await agents
      .get('owner')
      ?.post('/api/v1/users')
      .send({
        email,
        displayName: 'Temp Staff',
        roleKeys: ['sales_executive'],
        departmentKey: 'sales',
        method: 'password',
      })
      .expect(201);
    const body = res?.body as {
      userId: string;
      inviteUrl: string | null;
      emailSent: boolean;
      temporaryPassword: string | null;
    };
    expect(body.inviteUrl).toBeNull();
    expect(body.emailSent).toBe(false);
    expect(body.temporaryPassword).toMatch(/^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/);
    userId = body.userId;
    temporary = body.temporaryPassword ?? '';
    const list = (await founder.get('/api/v1/users').expect(200)).body as {
      id: string;
      status: string;
      temporaryPassword: boolean;
    }[];
    expect(list.find((u) => u.id === userId)).toMatchObject({
      status: 'active',
      temporaryPassword: true,
    });
  });

  it('the person must replace it before doing anything else', async () => {
    const { agent } = await signInAndEnroll(app, email, temporary);
    await agent.get('/api/v1/users').expect(403);
    const me = (await agent.get('/api/v1/auth/me').expect(200)).body as {
      passwordMustChange: boolean;
    };
    expect(me.passwordMustChange).toBe(true);
    await agent
      .post('/api/v1/auth/password')
      .send({ currentPassword: temporary, newPassword: PASSWORD })
      .expect(204);
    const after = (await agent.get('/api/v1/auth/me').expect(200)).body as {
      passwordMustChange: boolean;
    };
    expect(after.passwordMustChange).toBe(false);
  });

  it('a manager gives a new temporary password: the old one stops working', async () => {
    await agents
      .get('sales_executive')
      ?.post(`/api/v1/users/${userId}/temporary-password`)
      .expect(403);
    const res = await agents
      .get('owner')
      ?.post(`/api/v1/users/${userId}/temporary-password`)
      .expect(200);
    const fresh = (res?.body as { temporaryPassword: string }).temporaryPassword;
    expect(fresh).not.toBe(temporary);
    await browser(app).post('/api/v1/auth/login').send({ email, password: PASSWORD }).expect(401);
    await browser(app).post('/api/v1/auth/login').send({ email, password: fresh }).expect(200);
  });

  it('invite links last 30 days', async () => {
    const res = await founder
      .post('/api/v1/users')
      .send({
        email: 'month.invite@demo.test',
        displayName: 'Month Invite',
        roleKeys: ['recruiter'],
        departmentKey: 'hr',
      })
      .expect(201);
    const { createPrismaClient } = await import('@flydesk/db');
    const db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 1 });
    try {
      const invite = await db.userInvite.findFirstOrThrow({
        where: { userId: (res.body as { userId: string }).userId },
      });
      const days = (invite.expiresAt.getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(29.9);
      expect(days).toBeLessThanOrEqual(30);
    } finally {
      await db.$disconnect();
    }
  });
});

describe('Founder privacy in recruitment (ADR 0015)', () => {
  it("others see a Founder's name as Management", async () => {
    const created = await founder
      .post('/api/v1/recruitment/candidates')
      .send({ fullName: 'Hidden Owner Candidate', phone: '+971509998877' })
      .expect(201);
    const id = (created.body as { id: string }).id;
    const asOwner = (
      await agents.get('owner')?.get(`/api/v1/recruitment/candidates/${id}`).expect(200)
    )?.body as { owner: { name: string } | null };
    expect(asOwner.owner?.name).toBe('Management');
    const asFounder = (await founder.get(`/api/v1/recruitment/candidates/${id}`).expect(200))
      .body as { owner: { name: string } | null };
    expect(asFounder.owner?.name).not.toBe('Management');
  });
});

describe('company-wide Admin and staff IDs (ADR 0025)', () => {
  let admin: Agent;
  let staffId = '';

  beforeAll(async () => {
    const res = await founder
      .post('/api/v1/users')
      .send({
        email: 'adam.admin@demo.test',
        displayName: 'Adam Admin',
        roleKeys: ['admin'],
        departmentKey: 'management',
        method: 'password',
        password: 'admin first password',
      })
      .expect(201);
    expect((res.body as { temporaryPassword: string }).temporaryPassword).toBe(
      'admin first password',
    );
    admin = (await signInAndEnroll(app, 'adam.admin@demo.test', 'admin first password')).agent;
    await admin
      .post('/api/v1/auth/password')
      .send({ currentPassword: 'admin first password', newPassword: PASSWORD })
      .expect(204);
  });

  it('an Admin may only add staff (level 3), never Owners, Admins or managers', async () => {
    const options = (await admin.get('/api/v1/users/invite-options').expect(200)).body as {
      roles: { key: string; level: number }[];
    };
    expect(options.roles.length).toBeGreaterThan(0);
    expect(options.roles.every((r) => r.level === 3)).toBe(true);
    for (const roleKey of ['owner', 'admin', 'sales_manager'])
      await admin
        .post('/api/v1/users')
        .send({ loginId: `try.${roleKey}`, displayName: 'Not Allowed', roleKeys: [roleKey] })
        .expect(403);
  });

  it('an Admin creates a staff ID without an email, and the person signs in with it', async () => {
    const res = await admin
      .post('/api/v1/users')
      .send({
        loginId: 'Rashid.K',
        displayName: 'Rashid Staff',
        roleKeys: ['visa_executive'],
        departmentKey: 'visa_ops',
      })
      .expect(201);
    const body = res.body as { userId: string; temporaryPassword: string; inviteUrl: null };
    expect(body.inviteUrl).toBeNull();
    staffId = body.userId;
    const list = (await admin.get('/api/v1/users').expect(200)).body as {
      id: string;
      email: string | null;
      loginId: string | null;
    }[];
    expect(list.find((u) => u.id === staffId)).toMatchObject({ email: null, loginId: 'rashid.k' });
    const { agent } = await signInAndEnroll(app, 'RASHID.K', body.temporaryPassword);
    await agent
      .post('/api/v1/auth/password')
      .send({ currentPassword: body.temporaryPassword, newPassword: 'rashid chose this one' })
      .expect(204);
    const me = (await agent.get('/api/v1/auth/me').expect(200)).body as { email: string };
    expect(me.email).toBe('rashid.k');
  });

  it('a staff ID is unique, needs no email, and cannot get an invite link', async () => {
    const dup = await admin
      .post('/api/v1/users')
      .send({ loginId: 'rashid.k', displayName: 'Another Rashid', roleKeys: ['visa_executive'] })
      .expect(400);
    expect(JSON.stringify(dup.body)).toContain('taken');
    await admin
      .post('/api/v1/users')
      .send({
        loginId: 'no.link',
        displayName: 'No Link',
        roleKeys: ['visa_executive'],
        method: 'invite',
      })
      .expect(400);
    await admin
      .post('/api/v1/users')
      .send({ loginId: 'has space', displayName: 'Bad Id', roleKeys: ['visa_executive'] })
      .expect(400);
  });

  it('an Admin gives staff a new password but cannot manage an Owner', async () => {
    await admin.post(`/api/v1/users/${staffId}/temporary-password`).expect(200);
    await admin.post(`/api/v1/users/${userIds.get('owner') ?? ''}/temporary-password`).expect(403);
    await admin
      .put(`/api/v1/users/${staffId}/roles`)
      .send({ roleKeys: ['owner'] })
      .expect(403);
  });
});

describe('lost phone', () => {
  it("a Founder resets someone's authenticator: they are signed out and set it up again", async () => {
    const recruiter = agents.get('recruiter');
    await recruiter?.get('/api/v1/auth/me').expect(200);
    await agents
      .get('sales_manager')
      ?.post(`/api/v1/users/${userIds.get('recruiter') ?? ''}/reset-authenticator`)
      .expect(403);
    await founder
      .post(`/api/v1/users/${userIds.get('recruiter') ?? ''}/reset-authenticator`)
      .expect(204);
    await recruiter?.get('/api/v1/auth/me').expect(401);
    const again = await signInAndEnroll(app, 'recruiter@demo.test', PASSWORD);
    agents.set('recruiter', again.agent);
  });
});

describe('offboarding', () => {
  it('revokes every session immediately', async () => {
    const accountant = agents.get('accountant');
    await accountant?.get('/api/v1/auth/me').expect(200);
    const res = await founder
      .post(`/api/v1/users/${userIds.get('accountant') ?? ''}/offboard`)
      .send({ reason: 'Left the company' })
      .expect(200);
    expect((res.body as { sessionsRevoked: number }).sessionsRevoked).toBeGreaterThan(0);
    await accountant?.get('/api/v1/auth/me').expect(401);
    await browser(app)
      .post('/api/v1/auth/login')
      .send({ email: 'accountant@demo.test', password: PASSWORD })
      .expect(401);
  });
});

describe('client portal (L4)', () => {
  it('signs a client in with an emailed one-time code and keeps them out of staff APIs', async () => {
    await founder
      .post('/api/v1/portal/accounts')
      .send({ email: 'client@example.test', displayName: 'Amina Client' })
      .expect(201);
    const client = browser(app, PORTAL_ORIGIN);
    await client.post('/api/v1/portal/auth/otp').send({ email: 'client@example.test' }).expect(202);
    const code = await latestOtp('client@example.test');
    await client
      .post('/api/v1/portal/auth/otp/verify')
      .send({ email: 'client@example.test', code })
      .expect(204);
    const me = await client.get('/api/v1/portal/me').expect(200);
    expect((me.body as { displayName: string }).displayName).toBe('Amina Client');
    await client.get('/api/v1/users').expect(401);
    await client.get('/api/v1/auth/me').expect(401);
  });

  it('answers identically for unknown emails', async () => {
    await browser(app, PORTAL_ORIGIN)
      .post('/api/v1/portal/auth/otp')
      .send({ email: 'stranger@example.test' })
      .expect(202, { sent: true });
  });

  it('staff sessions do not open the portal', async () => {
    await founder.get('/api/v1/portal/me').expect(401);
  });
});

async function latestOtp(to: string): Promise<string> {
  const api = inject('mailpitApi');
  for (let i = 0; i < 20; i++) {
    const res = await fetch(`${api}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`);
    const body = (await res.json()) as { messages: { Subject: string }[] };
    const subject = body.messages[0]?.Subject;
    const code = subject?.match(/^(\d{6}) is your OmniX Global Ai sign-in code$/)?.[1];
    if (code) return code;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('OTP email not received');
}
