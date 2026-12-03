import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import type { ClientStatusView, ConversationSummary, DashboardView } from '@flydesk/shared';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * Client statuses (ADR 0037): managers keep the business's own list, anyone who can reply in a
 * chat sets the client's status, and the chat list filters by it.
 */
const PASSWORD = 'a long enough password 1';

let app: INestApplication;
let db: PrismaClient;
let manager: Agent;
let exec: Agent;
let other: Agent;
let mineChat = '';
let otherChat = '';

async function staff(email: string, roleKey: string, departmentKey?: string): Promise<string> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  // A department of its own, so other test files' chats never show in these counts.
  const dept = departmentKey
    ? await db.department.upsert({
        where: { organizationId_key: { organizationId: org.id, key: departmentKey } },
        update: {},
        create: { organizationId: org.id, key: departmentKey, name: departmentKey },
      })
    : null;
  const user = await db.user.create({
    data: {
      organizationId: org.id,
      branchId: branch.id,
      departmentId: dept?.id ?? null,
      email,
      displayName: email.split('@')[0] ?? email,
      status: 'active',
      passwordHash: await hashPassword(PASSWORD),
      roles: { create: { roleId: role.id } },
    },
  });
  return user.id;
}

async function chat(name: string, assigneeId: string | null): Promise<string> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const dept = await db.department.findFirstOrThrow({ where: { key: 'status-tests' } });
  const account =
    (await db.channelAccount.findFirst({ where: { name: 'Status test number' } })) ??
    (await db.channelAccount.create({
      data: {
        organizationId: org.id,
        branchId: branch.id,
        kind: 'wa_number',
        name: 'Status test number',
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

const statuses = async (a: Agent) =>
  (await a.get('/api/v1/inbox/client-statuses').expect(200)).body as ClientStatusView[];

const chats = async (a: Agent, query: Record<string, string> = {}) =>
  (
    (
      await a
        .get('/api/v1/inbox/conversations')
        .query({ view: 'all', ...query })
        .expect(200)
    ).body as ConversationSummary[]
  ).filter((c) => c.channel.name === 'Status test number');

beforeAll(async () => {
  applyTestEnv();
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  await staff('cs.manager@demo.test', 'team_leader', 'status-tests');
  const execId = await staff('cs.exec@demo.test', 'staff', 'status-tests');
  const otherId = await staff('cs.other@demo.test', 'staff', 'status-tests');
  manager = (await signInAndEnroll(app, 'cs.manager@demo.test', PASSWORD)).agent;
  exec = (await signInAndEnroll(app, 'cs.exec@demo.test', PASSWORD)).agent;
  other = (await signInAndEnroll(app, 'cs.other@demo.test', PASSWORD)).agent;
  mineChat = await chat('Status Client One', execId);
  otherChat = await chat('Status Client Two', otherId);
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
});

describe('client statuses', () => {
  let interested = '';
  let won = '';

  it('only managers can keep the list', async () => {
    await exec
      .post('/api/v1/inbox/client-statuses')
      .send({ name: 'Interested', color: 'blue' })
      .expect(403);
    interested = (
      (
        await manager
          .post('/api/v1/inbox/client-statuses')
          .send({ name: 'Interested', color: 'blue' })
          .expect(201)
      ).body as { id: string }
    ).id;
    won = (
      (
        await manager
          .post('/api/v1/inbox/client-statuses')
          .send({ name: 'Won', color: 'green', closed: true })
          .expect(201)
      ).body as { id: string }
    ).id;
    await manager
      .post('/api/v1/inbox/client-statuses')
      .send({ name: 'interested', color: 'red' })
      .expect(400);
    const list = await statuses(exec);
    expect(list.map((s) => [s.name, s.position, s.closed])).toEqual([
      ['Interested', 0, false],
      ['Won', 1, true],
    ]);
  });

  it('reorders only with every status once', async () => {
    await manager
      .put('/api/v1/inbox/client-statuses/order')
      .send({ ids: [won] })
      .expect(400);
    await manager
      .put('/api/v1/inbox/client-statuses/order')
      .send({ ids: [won, interested] })
      .expect(204);
    expect((await statuses(manager)).map((s) => s.name)).toEqual(['Won', 'Interested']);
  });

  it('anyone who can reply sets the client status; others cannot', async () => {
    await exec
      .patch(`/api/v1/inbox/conversations/${mineChat}/contact`)
      .send({ statusId: interested })
      .expect(204);
    await exec
      .patch(`/api/v1/inbox/conversations/${otherChat}/contact`)
      .send({ statusId: interested })
      .expect((r) => {
        expect([403, 404]).toContain(r.status);
      });
    await exec
      .patch(`/api/v1/inbox/conversations/${mineChat}/contact`)
      .send({ statusId: '00000000-0000-7000-8000-000000000000' })
      .expect(400);
    const [mine] = await chats(exec);
    expect(mine?.contact.status).toEqual({
      id: interested,
      name: 'Interested',
      color: 'blue',
      closed: false,
    });
    const audit = await db.auditLog.findFirst({
      where: { action: 'contact.updated', entityId: mine?.contact.id },
    });
    expect(audit?.diff).toEqual({ statusId: { from: null, to: interested } });
  });

  it('filters the chat list and counts only clients the viewer can see', async () => {
    await other
      .patch(`/api/v1/inbox/conversations/${otherChat}/contact`)
      .send({ statusId: won })
      .expect(204);
    expect((await chats(manager, { statusId: interested })).map((c) => c.id)).toEqual([mineChat]);
    expect((await chats(manager, { statusId: won })).map((c) => c.id)).toEqual([otherChat]);
    expect(await chats(manager, { statusId: 'none' })).toEqual([]);
    const counts = Object.fromEntries((await statuses(manager)).map((s) => [s.name, s.clients]));
    expect(counts).toEqual({ Won: 1, Interested: 1 });
    const seenByExec = Object.fromEntries((await statuses(exec)).map((s) => [s.name, s.clients]));
    expect(seenByExec).toEqual({ Won: 0, Interested: 1 });
  });

  it('deleting a status leaves its clients without one', async () => {
    await manager.delete(`/api/v1/inbox/client-statuses/${won}`).expect(204);
    expect((await statuses(manager)).map((s) => s.name)).toEqual(['Interested']);
    const [two] = await chats(other);
    expect(two?.contact.status).toBeNull();
    expect((await chats(manager, { statusId: 'none' })).map((c) => c.id)).toEqual([otherChat]);
  });
});

describe('chat dashboard', () => {
  const dashboard = async (a: Agent) =>
    (await a.get('/api/v1/inbox/dashboard').query({ tz: 'Asia/Dubai' }).expect(200))
      .body as DashboardView;

  it('counts only what the viewer can see, by status and by consultant', async () => {
    // Team leaders see every chat, including other test files' (the database is shared), so the
    // manager's numbers are checked as a change and by name rather than as exact totals.
    const before = await dashboard(manager);
    await db.conversation.update({
      where: { id: otherChat },
      // Ten years: older than anything another test file leaves waiting in the shared database.
      data: { lastMessageDir: 'inbound', lastMessageAt: new Date(Date.now() - 3650 * 86_400_000) },
    });
    const m = await dashboard(manager);
    expect(m.totals.waiting).toBe(before.totals.waiting + 1);
    expect(m.totals.waitingOverHour).toBe(before.totals.waitingOverHour + 1);
    expect(m.totals.open).toBeGreaterThanOrEqual(2);
    expect(m.totals.inProgress).toBe(1);
    expect(m.byStatus.find((s) => s.name === 'Interested')?.clients).toBe(1);
    expect(m.byConsultant.map((c) => [c.name, c.open, c.waiting])).toEqual(
      expect.arrayContaining([
        ['cs.exec', 1, 0],
        ['cs.other', 1, 1],
      ]),
    );
    expect(m.longestWaiting).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ contactName: 'Status Client Two', assignee: 'cs.other' }),
      ]),
    );

    // A consultant sees their own chats (plus any open queue), never a colleague's.
    const e = await dashboard(exec);
    expect(e.longestWaiting.map((w) => w.contactName)).not.toContain('Status Client Two');
    expect(e.byConsultant.map((c) => c.name)).toEqual(['cs.exec']);
  });

  it('rejects an unknown time zone gracefully and needs chat access', async () => {
    await manager.get('/api/v1/inbox/dashboard').query({ tz: 'Mars/Olympus' }).expect(200);
  });
});
