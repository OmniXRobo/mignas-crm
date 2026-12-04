import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import type { ClientBoard, ClientFieldView, ConversationDetail } from '@flydesk/shared';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * Client details and the client board (ADR 0044): managers keep the list of details, whoever can
 * reply fills them in, and the board shows each visible client once, with status and consultant.
 */
const PASSWORD = 'a long enough password 1';
const DEPT = 'board-tests';

let app: INestApplication;
let db: PrismaClient;
let manager: Agent;
let exec: Agent;
let other: Agent;
let execId = '';
let mineChat = '';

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

async function chat(
  name: string,
  assigneeId: string | null,
  contactId?: string,
  number = 'Board test number',
) {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const dept = await db.department.findFirstOrThrow({ where: { key: DEPT } });
  const account =
    (await db.channelAccount.findFirst({ where: { name: number } })) ??
    (await db.channelAccount.create({
      data: {
        organizationId: org.id,
        branchId: branch.id,
        kind: 'wa_number',
        name: number,
      },
    }));
  const contact = contactId
    ? { id: contactId }
    : await db.contact.create({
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
  return { id: conv.id, contactId: contact.id };
}

const fields = async (a: Agent) =>
  (await a.get('/api/v1/inbox/client-fields').expect(200)).body as ClientFieldView[];

const board = async (a: Agent, query: Record<string, string> = {}) => {
  const b = (await a.get('/api/v1/inbox/client-board').query(query).expect(200))
    .body as ClientBoard;
  return { ...b, cards: b.cards.filter((c) => c.name.startsWith('Board Client')) };
};

beforeAll(async () => {
  applyTestEnv();
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  await staff('cb.manager@demo.test', 'team_leader');
  execId = await staff('cb.exec@demo.test', 'staff');
  const otherId = await staff('cb.other@demo.test', 'staff');
  manager = (await signInAndEnroll(app, 'cb.manager@demo.test', PASSWORD)).agent;
  exec = (await signInAndEnroll(app, 'cb.exec@demo.test', PASSWORD)).agent;
  other = (await signInAndEnroll(app, 'cb.other@demo.test', PASSWORD)).agent;
  const mine = await chat('Board Client One', execId);
  mineChat = mine.id;
  // An older, second chat with the same client: still one card.
  await chat('Board Client One', execId, mine.contactId, 'Board second number');
  await chat('Board Client Two', otherId);
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
});

describe('client details', () => {
  let interest = '';
  let kind = '';

  it('only managers keep the list; a choice needs choices', async () => {
    await exec.post('/api/v1/inbox/client-fields').send({ label: 'Interest' }).expect(403);
    await manager
      .post('/api/v1/inbox/client-fields')
      .send({ label: 'New or existing', kind: 'choice', options: ['New'] })
      .expect(400);
    interest = (
      (
        await manager
          .post('/api/v1/inbox/client-fields')
          .send({ label: 'Business interested in' })
          .expect(201)
      ).body as { id: string }
    ).id;
    kind = (
      (
        await manager
          .post('/api/v1/inbox/client-fields')
          .send({
            label: 'New or existing',
            kind: 'choice',
            options: ['New business', 'Existing business'],
          })
          .expect(201)
      ).body as { id: string }
    ).id;
    await manager
      .post('/api/v1/inbox/client-fields')
      .send({ label: 'business interested IN' })
      .expect(400);
    const list = await fields(exec);
    expect(list.map((f) => [f.label, f.kind, f.onCard])).toEqual(
      expect.arrayContaining([
        ['Business interested in', 'text', true],
        ['New or existing', 'choice', true],
      ]),
    );
  });

  it('whoever can reply fills them in; choices are checked; changes are audited', async () => {
    await exec
      .patch(`/api/v1/inbox/conversations/${mineChat}/contact`)
      .send({ fields: { [kind]: 'Factory' } })
      .expect(400);
    await other
      .patch(`/api/v1/inbox/conversations/${mineChat}/contact`)
      .send({ fields: { [interest]: 'Restaurant' } })
      .expect(404);
    await exec
      .patch(`/api/v1/inbox/conversations/${mineChat}/contact`)
      .send({ fields: { [interest]: 'Restaurant in Dubai', [kind]: 'Existing business' } })
      .expect(204);
    const d = (await exec.get(`/api/v1/inbox/conversations/${mineChat}`).expect(200))
      .body as ConversationDetail;
    expect(d.contact.fields).toEqual({
      [interest]: 'Restaurant in Dubai',
      [kind]: 'Existing business',
    });
    // Clearing one keeps the other.
    await exec
      .patch(`/api/v1/inbox/conversations/${mineChat}/contact`)
      .send({ fields: { [kind]: null } })
      .expect(204);
    const after = (await exec.get(`/api/v1/inbox/conversations/${mineChat}`).expect(200))
      .body as ConversationDetail;
    expect(after.contact.fields).toEqual({ [interest]: 'Restaurant in Dubai' });
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'contact.updated', actorId: execId },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit.diff).toMatchObject({
      'field:New or existing': { from: 'Existing business', to: null },
    });
  });

  it('the board shows each visible client once, with status, consultant and details', async () => {
    const st = (
      (
        await manager
          .post('/api/v1/inbox/client-statuses')
          .send({ name: 'Board Meeting', color: 'purple' })
          .expect(201)
      ).body as { id: string }
    ).id;
    await exec
      .patch(`/api/v1/inbox/conversations/${mineChat}/contact`)
      .send({ statusId: st })
      .expect(204);

    const mgr = await board(manager);
    expect(mgr.cards.map((c) => c.name).sort()).toEqual(['Board Client One', 'Board Client Two']);
    const one = mgr.cards.find((c) => c.name === 'Board Client One');
    expect(one).toMatchObject({
      status: { name: 'Board Meeting', color: 'purple', closed: false },
      consultant: { id: execId, name: 'cb.exec' },
      fields: { [interest]: 'Restaurant in Dubai' },
    });
    expect(mgr.fields.map((f) => f.id)).toEqual(expect.arrayContaining([interest, kind]));
    expect(mgr.statuses.some((s) => s.id === st)).toBe(true);

    // A consultant sees only their own clients.
    expect((await board(exec)).cards.map((c) => c.name)).toEqual(['Board Client One']);
    expect((await board(other)).cards.map((c) => c.name)).toEqual(['Board Client Two']);
    expect((await board(manager, { search: 'client two' })).cards.map((c) => c.name)).toEqual([
      'Board Client Two',
    ]);
  });

  it('closed statuses can be left off the board', async () => {
    const won = (
      (
        await manager
          .post('/api/v1/inbox/client-statuses')
          .send({ name: 'Board Won', color: 'green', closed: true })
          .expect(201)
      ).body as { id: string }
    ).id;
    await exec
      .patch(`/api/v1/inbox/conversations/${mineChat}/contact`)
      .send({ statusId: won })
      .expect(204);
    expect((await board(manager, { closed: 'false' })).cards.map((c) => c.name)).toEqual([
      'Board Client Two',
    ]);
  });

  it('removing a detail hides it but keeps what was entered', async () => {
    await manager.delete(`/api/v1/inbox/client-fields/${interest}`).expect(204);
    expect((await fields(exec)).some((f) => f.id === interest)).toBe(false);
    await exec
      .patch(`/api/v1/inbox/conversations/${mineChat}/contact`)
      .send({ fields: { [interest]: 'Hotel' } })
      .expect(400);
    const c = await db.contact.findFirstOrThrow({ where: { displayName: 'Board Client One' } });
    expect(c.fields).toMatchObject({ [interest]: 'Restaurant in Dubai' });
  });
});
