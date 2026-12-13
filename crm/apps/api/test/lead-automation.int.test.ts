import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import { sweepEscalations } from '@flydesk/inbox';
import type {
  IntakeView,
  LeadAssignmentEventView,
  LeadAutomationOptions,
  LeadDashboardView,
  PoolView,
  RoutingRuleView,
  RoutingTestResult,
} from '@flydesk/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * Lead automation over real HTTP (ADR 0052): routing is off until an admin turns it on; Meta
 * campaign rules send leads to a team by round robin (also when they arrive together), people on
 * leave are skipped, repeated deliveries and repeat enquiries are recognised, nothing matched
 * waits in the unassigned queue, a manager can reassign with a reason, and a slow reply escalates.
 */
const PASSWORD = 'a long enough password 1';
const CAMPAIGN = '120210000000000001';

let app: INestApplication;
let db: PrismaClient;
let admin: Agent;
let viewer: Agent;
let consultantA = '';
let consultantB = '';
let consultantC = '';
let key = '';
let poolId = '';
let orgId = '';

async function staff(email: string, roleKey: string) {
  const org = await db.organization.findFirstOrThrow({ orderBy: { createdAt: 'asc' } });
  const branch = await db.branch.findFirstOrThrow({ where: { organizationId: org.id } });
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey, organizationId: org.id } });
  const user = await db.user.upsert({
    where: { organizationId_email: { organizationId: org.id, email } },
    update: {},
    create: {
      organizationId: org.id,
      branchId: branch.id,
      email,
      displayName: email.split('@')[0] ?? email,
      status: 'active',
      passwordHash: await hashPassword(PASSWORD),
      roles: { create: { roleId: role.id } },
    },
  });
  return { id: user.id, agent: (await signInAndEnroll(app, email, PASSWORD)).agent };
}

let seq = 0;
function lead(extra: Record<string, unknown> = {}) {
  seq += 1;
  return {
    externalId: `web-${String(seq)}`,
    source: 'website',
    name: `Lead ${String(seq)}`,
    email: `lead${String(seq)}@example.test`,
    ...extra,
  };
}

const send = (body: unknown, auth = `Bearer ${key}`) =>
  request(app.getHttpServer() as never)
    .post('/api/v1/webhooks/leads')
    .set('Authorization', auth)
    .send(body as object);

const intake = (id: string) => db.leadIntake.findUniqueOrThrow({ where: { id } });

beforeAll(async () => {
  applyTestEnv();
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 4 });
  admin = (await staff('la.admin@demo.test', 'admin')).agent;
  viewer = (await staff('la.viewer@demo.test', 'staff')).agent;
  consultantA = (await staff('la.a@demo.test', 'staff')).id;
  consultantB = (await staff('la.b@demo.test', 'staff')).id;
  consultantC = (await staff('la.c@demo.test', 'staff')).id;
  orgId = (await db.organization.findFirstOrThrow({ orderBy: { createdAt: 'asc' } })).id;
});

afterAll(async () => {
  // Later suites share the database and expect the earlier way of sharing leads.
  await db.appSetting.deleteMany({
    where: { organizationId: orgId, key: 'lead_routing.settings' },
  });
  await db.$disconnect();
  await app.close();
});

describe('setup and permissions', () => {
  it('keeps staff out and starts switched off', async () => {
    await viewer.get('/api/v1/lead-automation/options').expect(403);
    await viewer.put('/api/v1/lead-automation/settings').send({ enabled: true }).expect(403);
    const o = (await admin.get('/api/v1/lead-automation/options').expect(200))
      .body as LeadAutomationOptions;
    expect(o.settings.enabled).toBe(false);
    expect(o.can).toEqual({ manage: true, assign: true });
  });

  it('issues an intake key once and refuses unknown keys', async () => {
    const r = (
      await admin.post('/api/v1/lead-automation/keys').send({ name: 'Website' }).expect(201)
    ).body as { id: string; key: string };
    key = r.key;
    expect(key.startsWith('fdl_')).toBe(true);
    const stored = await db.leadIntakeKey.findUniqueOrThrow({ where: { id: r.id } });
    expect(JSON.stringify(stored)).not.toContain(key);
    await send(lead(), 'Bearer fdl_wrong').expect(401);
    await send(lead(), '').expect(401);
  });

  it('records API leads in the queue while routing is off', async () => {
    const r = (await send(lead()).expect(201)).body as { id: string; status: string };
    expect(r.status).toBe('unassigned');
  });
});

describe('campaign routing', () => {
  it('creates a round-robin team and a campaign rule, tests it, then turns routing on', async () => {
    const pools = (
      await admin
        .post('/api/v1/lead-automation/pools')
        .send({
          name: 'UAE sales',
          method: 'round_robin',
          members: [{ userId: consultantA }, { userId: consultantB }],
        })
        .expect(201)
    ).body as PoolView[];
    poolId = pools.find((p) => p.name === 'UAE sales')?.id ?? '';
    expect(poolId).toBeTruthy();
    const rule = (
      await admin
        .post('/api/v1/lead-automation/rules')
        .send({
          kind: 'campaign',
          name: 'Golden visa campaign',
          enabled: true,
          conditions: {
            match: 'all',
            conditions: [{ field: 'campaign_id', operator: 'equals', values: [CAMPAIGN] }],
          },
          actions: { poolId, priority: 'high', category: 'Golden visa' },
        })
        .expect(201)
    ).body as RoutingRuleView;
    expect(rule.stage).toBe('ad_id');
    const test = (
      await admin
        .post('/api/v1/lead-automation/rules/test')
        .send({ ruleId: null, facts: { source: 'facebook_ads', campaignId: CAMPAIGN } })
        .expect(200)
    ).body as RoutingTestResult;
    expect(test.rule?.id).toBe(rule.id);
    expect(test.wouldAssign).not.toBeNull();
    // A test assigns nobody.
    expect(await db.leadIntake.count({ where: { ruleId: rule.id } })).toBe(0);
    await admin
      .put('/api/v1/lead-automation/settings')
      .send({ enabled: true, defaultPoolId: null })
      .expect(200);
  });

  it('shares campaign leads in turn, with the rule and reason recorded', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = (await send(lead({ source: 'facebook_ads', campaignId: CAMPAIGN })).expect(201))
        .body as { id: string; status: string };
      expect(r.status).toBe('assigned');
      ids.push(r.id);
    }
    const rows = await Promise.all(ids.map(intake));
    const who = rows.map((r) => r.assigneeId);
    expect(new Set(who)).toEqual(new Set([consultantA, consultantB]));
    expect(who[0]).not.toBe(who[1]);
    expect(who[1]).not.toBe(who[2]);
    expect(rows.every((r) => r.ruleId !== null && r.stage === 'ad_id')).toBe(true);
    const list = (await admin.get('/api/v1/lead-automation/leads?status=assigned').expect(200))
      .body as { rows: IntakeView[] };
    const first = list.rows.find((r) => r.id === ids[0]);
    expect(first?.rule?.name).toBe('Golden visa campaign');
    expect(first?.priority).toBe('high');
    expect(first?.category).toBe('Golden visa');
  });

  it('keeps round robin even when leads arrive at the same moment', async () => {
    const before = await db.leadIntake.count({
      where: { organizationId: orgId, assigneeId: consultantA },
    });
    const beforeB = await db.leadIntake.count({
      where: { organizationId: orgId, assigneeId: consultantB },
    });
    const results = await Promise.all(
      Array.from({ length: 6 }, () => send(lead({ source: 'facebook_ads', campaignId: CAMPAIGN }))),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    const a =
      (await db.leadIntake.count({ where: { organizationId: orgId, assigneeId: consultantA } })) -
      before;
    const b =
      (await db.leadIntake.count({ where: { organizationId: orgId, assigneeId: consultantB } })) -
      beforeB;
    expect(a).toBe(3);
    expect(b).toBe(3);
  });

  it('files a repeated delivery once', async () => {
    const body = lead({ source: 'facebook_ads', campaignId: CAMPAIGN });
    const one = (await send(body).expect(201)).body as { id: string };
    const two = (await send(body).expect(200)).body as { id: string; duplicate: boolean };
    expect(two).toMatchObject({ id: one.id, duplicate: true });
    expect(await db.leadIntake.count({ where: { sourceRef: `api:${body.externalId}` } })).toBe(1);
  });

  it('links a repeat enquiry from the same email to the earlier lead', async () => {
    const first = lead({ source: 'facebook_ads', campaignId: CAMPAIGN });
    const a = (await send(first).expect(201)).body as { id: string };
    const again = (await send({ ...lead(), email: first.email, source: 'website' }).expect(201))
      .body as { id: string; status: string };
    expect(again.status).toBe('duplicate');
    const row = await intake(again.id);
    expect(row.repeatOfId).toBe(a.id);
  });

  it('skips a consultant on leave today', async () => {
    const org = await db.organization.findUniqueOrThrow({ where: { id: orgId } });
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: org.timezone }).format(new Date());
    const branch = await db.branch.findFirstOrThrow({ where: { organizationId: orgId } });
    await db.leaveDay.create({
      data: {
        organizationId: orgId,
        branchId: branch.id,
        userId: consultantA,
        day: new Date(`${day}T00:00:00Z`),
        kind: 'annual',
        createdBy: consultantA,
      },
    });
    for (let i = 0; i < 3; i++) {
      const r = (await send(lead({ source: 'facebook_ads', campaignId: CAMPAIGN })).expect(201))
        .body as { id: string };
      expect((await intake(r.id)).assigneeId).toBe(consultantB);
    }
    await db.leaveDay.deleteMany({ where: { userId: consultantA } });
  });
});

describe('queue, manual assignment and escalation', () => {
  let queued = '';

  it('sends an unmatched lead to the unassigned queue', async () => {
    const r = (await send(lead({ source: 'website' })).expect(201)).body as {
      id: string;
      status: string;
    };
    expect(r.status).toBe('unassigned');
    queued = r.id;
    const list = (await admin.get('/api/v1/lead-automation/leads?status=unassigned').expect(200))
      .body as { rows: IntakeView[] };
    expect(list.rows.some((x) => x.id === queued)).toBe(true);
  });

  it('lets a manager assign it with a reason, recorded in its history', async () => {
    await viewer
      .post(`/api/v1/lead-automation/leads/${queued}/assign`)
      .send({ userId: consultantC, reason: 'Speaks Hindi' })
      .expect(403);
    await admin
      .post(`/api/v1/lead-automation/leads/${queued}/assign`)
      .send({ userId: consultantC, reason: '' })
      .expect(400);
    await admin
      .post(`/api/v1/lead-automation/leads/${queued}/assign`)
      .send({ userId: consultantC, reason: 'Speaks Hindi' })
      .expect(201);
    expect((await intake(queued)).assigneeId).toBe(consultantC);
    const h = (await admin.get(`/api/v1/lead-automation/leads/${queued}/history`).expect(200))
      .body as { rows: LeadAssignmentEventView[] };
    expect(h.rows[0]).toMatchObject({ method: 'manual_override', reason: 'Speaks Hindi' });
  });

  it('moves a lead nobody answered to the next consultant', async () => {
    await admin
      .post('/api/v1/lead-automation/escalations')
      .send({
        name: 'Reply in 10 minutes',
        poolId,
        responseMinutes: 10,
        action: 'reassign',
        maxReassignments: 2,
      })
      .expect(201);
    const r = (await send(lead({ source: 'facebook_ads', campaignId: CAMPAIGN })).expect(201))
      .body as { id: string };
    const before = await intake(r.id);
    expect(before.assigneeId).not.toBeNull();
    await db.leadIntake.update({
      where: { id: r.id },
      data: { assignedAt: new Date(Date.now() - 30 * 60_000) },
    });
    const res = await sweepEscalations(db);
    expect(res.reassigned).toBeGreaterThanOrEqual(1);
    const after = await intake(r.id);
    expect(after.assigneeId).not.toBe(before.assigneeId);
    expect([consultantA, consultantB]).toContain(after.assigneeId);
    expect(after.escalations).toBe(1);
    const events = await db.leadAssignmentEvent.findMany({ where: { intakeId: r.id } });
    expect(events.map((e) => e.method)).toContain('escalation');
  });

  it('shows the dashboard with the rule behind each lead', async () => {
    const d = (await admin.get('/api/v1/lead-automation/dashboard?days=7').expect(200))
      .body as LeadDashboardView;
    expect(d.total).toBeGreaterThan(10);
    expect(d.byRule.some((r) => r.label === 'Golden visa campaign')).toBe(true);
    expect(d.manuallyAssigned).toBeGreaterThanOrEqual(1);
  });
});

describe('tenant isolation', () => {
  it('never shows or changes another company’s leads', async () => {
    const other = await db.organization.create({ data: { name: 'Other Co' } });
    const branch = await db.branch.create({
      data: { organizationId: other.id, name: 'Main', code: 'OTHER' },
    });
    const c = await db.contact.create({
      data: { organizationId: other.id, branchId: branch.id, displayName: 'Hidden' },
    });
    const foreign = await db.leadIntake.create({
      data: {
        organizationId: other.id,
        source: 'website',
        sourceRef: 'api:foreign-1',
        contactId: c.id,
        facts: {},
        status: 'unassigned',
      },
    });
    const list = (await admin.get('/api/v1/lead-automation/leads?status=all').expect(200)).body as {
      rows: IntakeView[];
    };
    expect(list.rows.some((r) => r.id === foreign.id)).toBe(false);
    await admin
      .post(`/api/v1/lead-automation/leads/${foreign.id}/assign`)
      .send({ userId: consultantA, reason: 'Trying across companies' })
      .expect(404);
    await admin.get(`/api/v1/lead-automation/leads/${foreign.id}/history`).expect(404);
  });
});
