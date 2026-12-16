import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import type {
  ClientBoard,
  ClientStatusView,
  ConsultantReport,
  ConversationDetail,
  DashboardView,
} from '@flydesk/shared';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * The brokerage pipeline and the consultant report (ADR 0063): status stages, the client's deal,
 * the status history, and leads, signed clients and sales per consultant.
 */
const PASSWORD = 'a long enough password 1';
const DEPT = 'report-tests';

let app: INestApplication;
let db: PrismaClient;
let manager: Agent;
let exec: Agent;
let execId = '';
let otherId = '';
let execChat = '';
let otherChat = '';
const started = new Date();

async function staff(email: string, roleKey: string): Promise<string> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  const dept = await db.department.upsert({
    where: { organizationId_key: { organizationId: org.id, key: DEPT } },
    update: {},
    create: { organizationId: org.id, key: DEPT, name: DEPT },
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
  return user.id;
}

async function chat(name: string, assigneeId: string): Promise<string> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const dept = await db.department.findFirstOrThrow({ where: { key: DEPT } });
  const account =
    (await db.channelAccount.findFirst({ where: { name: 'Report test number' } })) ??
    (await db.channelAccount.create({
      data: {
        organizationId: org.id,
        branchId: branch.id,
        kind: 'wa_number',
        name: 'Report test number',
      },
    }));
  const contact = await db.contact.create({
    data: { organizationId: org.id, branchId: branch.id, displayName: name },
  });
  const conv = await db.conversation.create({
    data: {
      organizationId: org.id,
      branchId: branch.id,
      channelAccountId: account.id,
      contactId: contact.id,
      departmentId: dept.id,
      assigneeId,
      lastMessageAt: new Date(),
    },
  });
  return conv.id;
}

async function lead(ref: string, assigneeId: string, answeredAfterMin: number | null) {
  const org = await db.organization.findFirstOrThrow();
  const at = new Date(Date.now() - 60 * 60_000);
  await db.leadIntake.create({
    data: {
      organizationId: org.id,
      source: 'website',
      sourceRef: ref,
      status: 'assigned',
      assigneeId,
      assignedAt: at,
      firstResponseAt:
        answeredAfterMin === null ? null : new Date(at.getTime() + answeredAfterMin * 60_000),
    },
  });
}

const report = async (a: Agent, query: Record<string, string> = {}) =>
  (
    await a
      .get('/api/v1/inbox/consultant-report')
      .query({ tz: 'Asia/Dubai', ...query })
      .expect(200)
  ).body as ConsultantReport;

/** Looks the status up first: a request must not wait on another one before it is sent. */
const setStatus = async (a: Agent, conversationId: string, name: string) => {
  const id = await statusId(name);
  await a
    .patch(`/api/v1/inbox/conversations/${conversationId}/contact`)
    .send({ statusId: id })
    .expect(204);
};

const statusId = async (name: string) => {
  const list = (await manager.get('/api/v1/inbox/client-statuses').expect(200))
    .body as ClientStatusView[];
  const s = list.find((x) => x.name === name);
  if (!s) throw new Error(`no status ${name}`);
  return s.id;
};

beforeAll(async () => {
  applyTestEnv();
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  await staff('rep.manager@demo.test', 'team_leader');
  execId = await staff('rep.exec@demo.test', 'staff');
  otherId = await staff('rep.other@demo.test', 'staff');
  manager = (await signInAndEnroll(app, 'rep.manager@demo.test', PASSWORD)).agent;
  exec = (await signInAndEnroll(app, 'rep.exec@demo.test', PASSWORD)).agent;
  execChat = await chat('Report Seller', execId);
  otherChat = await chat('Report Buyer', otherId);
  await lead('rep-1', execId, 10);
  await lead('rep-2', execId, 30);
  await lead('rep-3', execId, null);
  await lead('rep-4', otherId, null);
});

afterAll(async () => {
  // Other test files count the business's statuses: take ours away again.
  await db.clientStatus.updateMany({
    where: { createdAt: { gte: started }, deletedAt: null },
    data: { deletedAt: new Date() },
  });
  await db.$disconnect();
  await app.close();
});

describe('brokerage statuses', () => {
  it('only managers add them, once, with their stages', async () => {
    await exec.post('/api/v1/inbox/client-statuses/brokerage').expect(403);
    const first = (await manager.post('/api/v1/inbox/client-statuses/brokerage').expect(201))
      .body as { added: number };
    expect(first.added).toBeGreaterThan(0);
    const again = (await manager.post('/api/v1/inbox/client-statuses/brokerage').expect(201))
      .body as { added: number };
    expect(again.added).toBe(0);
    const list = (await exec.get('/api/v1/inbox/client-statuses').expect(200))
      .body as ClientStatusView[];
    const by = new Map(list.map((s) => [s.name, s]));
    expect(by.get('Agreement signed')).toMatchObject({ stage: 'signed', closed: false });
    expect(by.get('Deal closed')).toMatchObject({ stage: 'won', closed: true });
    expect(by.get('Not interested')).toMatchObject({ stage: 'lost', closed: true });
  });

  it('a status form sets the stage; closed follows it', async () => {
    const id = (
      (
        await manager
          .post('/api/v1/inbox/client-statuses')
          .send({ name: 'Report heads of terms', color: 'purple', stage: 'signed' })
          .expect(201)
      ).body as { id: string }
    ).id;
    const row = await db.clientStatus.findUniqueOrThrow({ where: { id } });
    expect([row.stage, row.closed]).toEqual(['signed', false]);
  });
});

describe('the deal and the report', () => {
  it('the consultant keeps the deal; it is audited and shown on the card', async () => {
    await exec
      .patch(`/api/v1/inbox/conversations/${execChat}/contact`)
      .send({ deal: { side: 'seller', valueMinor: 450_000_000, commissionMinor: 13_500_000 } })
      .expect(204);
    const d = (await exec.get(`/api/v1/inbox/conversations/${execChat}`).expect(200))
      .body as ConversationDetail;
    expect(d.contact.deal).toEqual({
      side: 'seller',
      valueMinor: 450_000_000,
      currency: 'AED',
      commissionMinor: 13_500_000,
    });
    await exec
      .patch(`/api/v1/inbox/conversations/${execChat}/contact`)
      .send({ deal: { valueMinor: -5 } })
      .expect(400);
    const audit = await db.auditLog.findFirst({
      where: { action: 'contact.updated', entityId: d.contact.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(JSON.stringify(audit?.diff)).toContain('deal.value');
  });

  it('signed, then closed, counts once each and credits the consultant', async () => {
    await setStatus(exec, execChat, 'Agreement signed');
    await setStatus(exec, execChat, 'Due diligence');
    await setStatus(exec, execChat, 'Deal closed');
    const r = await report(manager);
    expect(r.ownOnly).toBe(false);
    const me = r.consultants.find((c) => c.id === execId);
    expect(me).toMatchObject({
      leadsReceived: 3,
      leadsAnswered: 2,
      medianFirstReplyMin: 20,
      signedInPeriod: 1,
      wonInPeriod: 1,
      lostInPeriod: 0,
      sales: [{ currency: 'AED', minor: 450_000_000 }],
      commission: [{ currency: 'AED', minor: 13_500_000 }],
      conversionPct: 33.3,
    });
    expect(me?.clients.won).toBe(1);
    expect(r.recentDeals.find((d) => d.name === 'Report Seller')).toMatchObject({
      side: 'seller',
      consultant: 'rep.exec',
      value: { currency: 'AED', minor: 450_000_000 },
    });
    const other = r.consultants.find((c) => c.id === otherId);
    expect(other).toMatchObject({ leadsReceived: 1, wonInPeriod: 0, sales: [] });
  });

  it('a lost client counts as lost; a deal reopened stops counting as a sale', async () => {
    await setStatus(manager, otherChat, 'Not interested');
    let r = await report(manager);
    expect(r.consultants.find((c) => c.id === otherId)?.lostInPeriod).toBe(1);

    await setStatus(exec, execChat, 'Sale contract');
    r = await report(manager);
    const me = r.consultants.find((c) => c.id === execId);
    expect(me).toMatchObject({ signedInPeriod: 1, wonInPeriod: 0, sales: [] });
    expect(me?.pipelineValue).toEqual([{ currency: 'AED', minor: 450_000_000 }]);

    await setStatus(exec, execChat, 'Deal closed');
    r = await report(manager);
    expect(r.consultants.find((c) => c.id === execId)?.wonInPeriod).toBe(1);
  });

  it('a consultant sees only their own numbers', async () => {
    const r = await report(exec);
    expect(r.ownOnly).toBe(true);
    expect(r.consultants.map((c) => c.id)).toEqual([execId]);
  });

  it('nothing from last month', async () => {
    const r = await report(manager, { period: 'last_month' });
    expect(r.consultants.find((c) => c.id === execId)).toMatchObject({
      leadsReceived: 0,
      wonInPeriod: 0,
    });
    await manager
      .get('/api/v1/inbox/consultant-report')
      .query({ period: 'custom', from: '2026-02-01' })
      .expect(400);
  });

  it('the dashboard and the board show the pipeline', async () => {
    const d = (await exec.get('/api/v1/inbox/dashboard').query({ tz: 'Asia/Dubai' }).expect(200))
      .body as DashboardView;
    expect(d.pipeline.wonThisMonth).toBe(1);
    expect(d.pipeline.salesThisMonth).toEqual([{ currency: 'AED', minor: 450_000_000 }]);
    expect(d.pipeline.stages.won).toBe(1);
    const b = (await exec.get('/api/v1/inbox/client-board').expect(200)).body as ClientBoard;
    const card = b.cards.find((c) => c.name === 'Report Seller');
    expect(card?.status?.stage).toBe('won');
    expect(card?.deal?.side).toBe('seller');
  });
});
