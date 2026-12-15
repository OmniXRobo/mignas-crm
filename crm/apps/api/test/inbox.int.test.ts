import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import { processWebhookInbox, signMetaPayload } from '@flydesk/inbox';
import {
  chatListCursor,
  type AssignmentEventView,
  type BulkAssignResult,
  type AdSourceView,
  type AutoAssignView,
  type InboxCounts,
  type LabelView,
  type ConversationDetail,
  type ConversationSummary,
  type MessagePage,
  type MessageView,
  type NoteView,
  type StaffOption,
  type TypingNow,
} from '@flydesk/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * The shared inbox over real HTTP. Chats arrive the way they do in production: a signed webhook,
 * filed by the worker's own code. Sending goes to a stand-in for graph.facebook.com.
 */
const PASSWORD = 'a long enough password 1';
const APP_ID = '1234567890123';
const APP_SECRET = 'abcdef0123456789abcdef0123456789';
const TOKEN = 'EAAG-good-system-user-token-000000';
const WABA = '500600700811';
const PHONE_ID = '100200300411';
/** Meta refuses messages to this number (for the failure path). */
const BLOCKED = '971509999999';

let app: INestApplication;
let db: PrismaClient;
let graph: Server;
let founder: Agent;
let exec1: Agent;
let exec2: Agent;
let visaExec: Agent;
let manager: Agent;
let hr: Agent;
const sent: Record<string, unknown>[] = [];
let wamidSeq = 0;

function startGraph(): Promise<string> {
  graph = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      send(401, { error: { message: 'Invalid OAuth access token', code: 190 } });
      return;
    }
    const url = req.url ?? '';
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      if (req.method === 'GET' && url === `/v25.0/${PHONE_ID}`) {
        send(200, {
          id: PHONE_ID,
          display_phone_number: '+971 4 555 0111',
          verified_name: 'Mignas LLC',
        });
        return;
      }
      if (url === `/v25.0/${WABA}/subscribed_apps`) {
        send(
          200,
          req.method === 'POST'
            ? { success: true }
            : {
                data: [{ whatsapp_business_api_data: { id: APP_ID, name: 'FlyDesk' } }],
              },
        );
        return;
      }
      if (req.method === 'POST' && url === `/v25.0/${PHONE_ID}/messages`) {
        const body = JSON.parse(raw) as Record<string, unknown>;
        sent.push(body);
        if (body.status === 'read') {
          send(200, { success: true });
          return;
        }
        // Meta refusing a free-form message outside the 24-hour window (ADR 0055).
        if ((body.text as { body?: string } | undefined)?.body === 'Hello after a day') {
          send(400, {
            error: { message: 'Re-engagement message', code: 131047 },
          });
          return;
        }
        if (body.to === BLOCKED) {
          send(400, {
            error: { message: 'Recipient phone number not in allowed list', code: 131030 },
          });
          return;
        }
        wamidSeq += 1;
        send(200, {
          messaging_product: 'whatsapp',
          contacts: [{ input: body.to, wa_id: body.to }],
          messages: [{ id: `wamid.OUT${String(wamidSeq)}` }],
        });
        return;
      }
      send(404, { error: { message: 'Unknown path', code: 100 } });
    });
  });
  return new Promise((resolve) => {
    graph.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${String((graph.address() as AddressInfo).port)}`);
    });
  });
}

async function staff(email: string, roleKey: string, departmentKey?: string): Promise<Agent> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  const dept = departmentKey
    ? await db.department.findFirstOrThrow({ where: { key: departmentKey } })
    : null;
  await db.user.upsert({
    where: { organizationId_email: { organizationId: org.id, email } },
    update: {},
    create: {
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
  return (await signInAndEnroll(app, email, PASSWORD)).agent;
}

const meta = () => request(app.getHttpServer() as never);
let ts = 1_790_000_000;

/** Delivers a signed webhook with one inbound message and files it as the worker would. */
async function inbound(
  from: string,
  name: string,
  wamid: string,
  message: Record<string, unknown>,
): Promise<void> {
  ts += 60;
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: WABA,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '97145550111', phone_number_id: PHONE_ID },
              contacts: [{ profile: { name }, wa_id: from }],
              messages: [{ from, id: wamid, timestamp: String(ts), ...message }],
            },
          },
        ],
      },
    ],
  });
  await meta()
    .post('/api/v1/webhooks/meta')
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', signMetaPayload(payload, APP_SECRET))
    .send(payload)
    .expect(200);
  const rows = await db.webhookInbox.findMany({ where: { processedAt: null } });
  for (const r of rows) await processWebhookInbox(db, r.id);
}

/** Makes the chat's last inbound message recent, so the 24-hour window is open. */
async function openWindow(conversationId: string, at = new Date()): Promise<void> {
  await db.conversation.update({ where: { id: conversationId }, data: { lastInboundAt: at } });
}

let ravi = '';
let sara = '';
let blocked = '';

beforeAll(async () => {
  applyTestEnv({ META_GRAPH_BASE_URL: await startGraph(), WEBHOOK_BASE_URL: undefined });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  founder = await staff('ib.founder@demo.test', 'founder');
  exec1 = await staff('ib.exec1@demo.test', 'staff', 'sales');
  exec2 = await staff('ib.exec2@demo.test', 'staff', 'sales');
  visaExec = await staff('ib.visa@demo.test', 'staff', 'support');
  manager = await staff('ib.manager@demo.test', 'team_leader', 'sales');
  hr = await staff('ib.hr@demo.test', 'team_leader', 'support');

  await founder
    .put('/api/v1/whatsapp/app')
    .send({ appId: APP_ID, appSecret: APP_SECRET })
    .expect(204);
  const res = await founder
    .post('/api/v1/whatsapp/accounts')
    .send({
      name: 'Inbox test number',
      wabaId: WABA,
      phoneNumberId: PHONE_ID,
      accessToken: TOKEN,
      departmentKey: 'sales',
    })
    .expect(201);
  expect((res.body as { check: { ok: boolean } }).check.ok).toBe(true);

  await inbound('971501110001', 'Ravi Kumar', 'wamid.IN-R1', {
    type: 'text',
    text: { body: 'Hello, I need a UK visa' },
  });
  await inbound('971501110002', 'Sara Ali', 'wamid.IN-S1', {
    type: 'text',
    text: { body: 'Hotel in Baku please' },
  });
  await inbound(BLOCKED, 'Blocked Number', 'wamid.IN-B1', { type: 'text', text: { body: 'Hi' } });
  const convs = await db.conversation.findMany({
    where: { channelAccount: { phoneNumberId: PHONE_ID } },
    include: { contact: true },
  });
  const by = (n: string) => convs.find((c) => c.contact.displayName === n)?.id ?? '';
  ravi = by('Ravi Kumar');
  sara = by('Sara Ali');
  blocked = by('Blocked Number');
  for (const id of [ravi, sara, blocked]) await openWindow(id);
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
  await new Promise((r) => graph.close(r));
});

const list = async (a: Agent, query: Record<string, string> = {}) =>
  (
    (await a.get('/api/v1/inbox/conversations').query(query).expect(200))
      .body as ConversationSummary[]
  ).filter((c) => c.channel.name === 'Inbox test number');

describe('who sees which chats', () => {
  it('new chats wait in the sales queue for the sales team', async () => {
    const queue = await list(exec1, { view: 'queue' });
    expect(queue.map((c) => c.contact.displayName).sort()).toEqual([
      'Blocked Number',
      'Ravi Kumar',
      'Sara Ali',
    ]);
    const r = queue.find((c) => c.id === ravi);
    expect(r).toMatchObject({
      status: 'open',
      assignee: null,
      unreadCount: 1,
      lastMessagePreview: 'Hello, I need a UK visa',
      lastMessageDirection: 'inbound',
      contact: { phone: '+971501110001' },
    });
    expect(await list(exec1, { view: 'mine' })).toEqual([]);
    const counts = (await exec1.get('/api/v1/inbox/counts').expect(200)).body as { queue: number };
    expect(counts.queue).toBeGreaterThanOrEqual(3);
  });

  it('staff in other departments do not see them; every Admin does', async () => {
    expect(await list(visaExec)).toEqual([]);
    await visaExec.get(`/api/v1/inbox/conversations/${ravi}`).expect(404);
    // The HR Manager is an Admin too: Admins see every chat, whichever department it came in on.
    expect((await list(hr)).map((c) => c.id)).toContain(ravi);
  });

  it('search finds a chat by name or phone digits', async () => {
    expect((await list(exec1, { search: 'ravi' })).map((c) => c.id)).toEqual([ravi]);
    expect((await list(exec1, { search: '0002' })).map((c) => c.id)).toEqual([sara]);
  });

  it('quick filters, paging and new-message alerts', async () => {
    expect((await list(exec1, { filter: 'unread' })).map((c) => c.id).sort()).toEqual(
      [ravi, sara, blocked].sort(),
    );
    // Waiting for a reply: the longest-waiting customer comes first.
    const waiting = await list(exec1, { filter: 'waiting' });
    expect(waiting.map((c) => c.id).sort()).toEqual([ravi, sara, blocked].sort());
    const times = waiting.map((c) => c.lastMessageAt ?? '');
    expect(times).toEqual([...times].sort());

    // The next page starts after the given row, without repeating it.
    const all = (await exec1.get('/api/v1/inbox/conversations').expect(200))
      .body as ConversationSummary[];
    const first = all[0];
    if (!first) throw new Error('no chats');
    const rest = (
      await exec1
        .get('/api/v1/inbox/conversations')
        .query({ cursor: chatListCursor(first) })
        .expect(200)
    ).body as ConversationSummary[];
    expect(rest.map((c) => c.id)).toEqual(all.slice(1).map((c) => c.id));
    await exec1.get('/api/v1/inbox/conversations').query({ cursor: 'nope' }).expect(400);
    expect((await list(exec1, { contactType: 'lead' })).map((c) => c.id)).toContain(ravi);
    expect(await list(exec1, { contactType: 'corporate' })).toEqual([]);

    const counts = (await exec1.get('/api/v1/inbox/counts').expect(200)).body as InboxCounts;
    expect(counts.alertUnread).toBeGreaterThanOrEqual(3);
    expect(counts.latestInboundAt).not.toBeNull();
    // Other departments' customers never alert this person.
    const visa = (await visaExec.get('/api/v1/inbox/counts').expect(200)).body as InboxCounts;
    expect(visa).toMatchObject({ alertUnread: 0, latestInboundAt: null });
  });

  it('opening a chat shows messages and what the viewer may do', async () => {
    const d = (await exec1.get(`/api/v1/inbox/conversations/${ravi}`).expect(200))
      .body as ConversationDetail;
    expect(d.department).toEqual({ key: 'sales', name: expect.any(String) as string });
    expect(d.can).toEqual({ reply: true, assign: false, claim: true, call: false });
    expect(d.replyBlockedReason).toBeNull();
    const page = (await exec1.get(`/api/v1/inbox/conversations/${ravi}/messages`).expect(200))
      .body as MessagePage;
    expect(page.nextBefore).toBeNull();
    expect(page.messages).toHaveLength(1);
    expect(page.messages[0]).toMatchObject({
      direction: 'inbound',
      status: 'received',
      content: { kind: 'text', body: 'Hello, I need a UK visa' },
    });
    await exec1.post(`/api/v1/inbox/conversations/${ravi}/read`).expect(204);
    const after = (await exec1.get(`/api/v1/inbox/conversations/${ravi}`).expect(200))
      .body as ConversationDetail;
    expect(after.unreadCount).toBe(0);
    // WhatsApp is told, so the customer sees blue ticks; only once, while nothing new arrived.
    const reads = () => sent.filter((b) => b.status === 'read');
    expect(reads()).toEqual([
      { messaging_product: 'whatsapp', status: 'read', message_id: page.messages[0]?.externalId },
    ]);
    await exec1.post(`/api/v1/inbox/conversations/${ravi}/read`).expect(204);
    expect(reads()).toHaveLength(1);
  });
});

describe('replying', () => {
  let firstId = '';

  it('sends to Meta, claims the chat and never sends twice for one click', async () => {
    const inbound = (
      (await exec1.get(`/api/v1/inbox/conversations/${ravi}/messages`).expect(200))
        .body as MessagePage
    ).messages[0];
    firstId = randomUUID();
    const body = { body: 'Sure, which UK visa?', clientId: firstId, replyToMessageId: inbound?.id };
    const m = (
      await exec1.post(`/api/v1/inbox/conversations/${ravi}/messages`).send(body).expect(201)
    ).body as MessageView;
    expect(m).toMatchObject({
      id: firstId,
      direction: 'outbound',
      status: 'sent',
      externalId: 'wamid.OUT1',
      sentBy: { name: 'ib.exec1' },
      replyToExternalId: 'wamid.IN-R1',
    });
    expect(sent.at(-1)).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '971501110001',
      type: 'text',
      text: { body: 'Sure, which UK visa?', preview_url: false },
      context: { message_id: 'wamid.IN-R1' },
    });
    const count = sent.length;
    await exec1.post(`/api/v1/inbox/conversations/${ravi}/messages`).send(body).expect(201);
    expect(sent.length).toBe(count);

    const mine = await list(exec1, { view: 'mine' });
    expect(mine.map((c) => c.id)).toEqual([ravi]);
    expect(mine[0]?.assignee).toEqual({ id: expect.any(String) as string, name: 'ib.exec1' });
  });

  it('a claimed chat leaves the other executive’s view', async () => {
    await exec2.get(`/api/v1/inbox/conversations/${ravi}`).expect(404);
    await exec2
      .post(`/api/v1/inbox/conversations/${ravi}/messages`)
      .send({ body: 'hi', clientId: randomUUID() })
      .expect(404);
  });

  it('delivery ticks and the customer’s reaction show on the message', async () => {
    const payload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: WABA,
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { display_phone_number: '97145550111', phone_number_id: PHONE_ID },
                statuses: [
                  {
                    id: 'wamid.OUT1',
                    status: 'read',
                    timestamp: String(ts + 5),
                    recipient_id: '971501110001',
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    await meta()
      .post('/api/v1/webhooks/meta')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signMetaPayload(payload, APP_SECRET))
      .send(payload)
      .expect(200);
    await inbound('971501110001', 'Ravi Kumar', 'wamid.IN-R2', {
      type: 'reaction',
      reaction: { message_id: 'wamid.OUT1', emoji: '👍' },
    });
    const page = (await exec1.get(`/api/v1/inbox/conversations/${ravi}/messages`).expect(200))
      .body as MessagePage;
    expect(page.messages.map((m) => m.type)).toEqual(['text', 'text']);
    expect(page.messages[1]).toMatchObject({
      id: firstId,
      status: 'read',
      reactions: [{ emoji: '👍', direction: 'inbound' }],
    });
  });

  it('Meta refusing a message is shown on it, not hidden', async () => {
    const m = (
      await exec1
        .post(`/api/v1/inbox/conversations/${blocked}/messages`)
        .send({ body: 'Hello', clientId: randomUUID() })
        .expect(201)
    ).body as MessageView;
    expect(m).toMatchObject({
      status: 'failed',
      error: 'Recipient phone number not in allowed list',
    });
  });

  it('after 24 hours the CRM still sends and Meta decides (ADR 0055)', async () => {
    await openWindow(sara, new Date(Date.now() - 25 * 60 * 60 * 1000));
    const d = (await exec2.get(`/api/v1/inbox/conversations/${sara}`).expect(200))
      .body as ConversationDetail;
    expect(d).toMatchObject({ replyBlockedReason: null, windowOpen: false });
    const count = sent.length;
    const m = (
      await exec2
        .post(`/api/v1/inbox/conversations/${sara}/messages`)
        .send({ body: 'Hello after a day', clientId: randomUUID() })
        .expect(201)
    ).body as MessageView;
    expect(sent.length).toBe(count + 1);
    expect(m).toMatchObject({
      status: 'failed',
      error:
        'More than 24 hours since the customer last wrote, so WhatsApp refused it. Send a template instead.',
    });
    await openWindow(sara);
    const open = (await exec2.get(`/api/v1/inbox/conversations/${sara}`).expect(200))
      .body as ConversationDetail;
    expect(open.windowOpen).toBe(true);
    // Replying claimed the queued chat; put it back for the tests below.
    await db.message.deleteMany({ where: { id: m.id } });
    await db.conversationAssignment.deleteMany({
      where: { conversationId: sara, method: 'reply' },
    });
    await db.conversation.update({
      where: { id: sara },
      data: { assigneeId: d.assignee?.id ?? null },
    });
  });

  it('rejects an empty message or a missing click id', async () => {
    await exec2
      .post(`/api/v1/inbox/conversations/${sara}/messages`)
      .send({ body: '  ', clientId: randomUUID() })
      .expect(400);
    await exec2
      .post(`/api/v1/inbox/conversations/${sara}/messages`)
      .send({ body: 'Hi' })
      .expect(400);
  });
  it('the Founder can take a chat; others see it as held by Management', async () => {
    const d = (await founder.get(`/api/v1/inbox/conversations/${sara}`).expect(200))
      .body as ConversationDetail;
    expect(d.can.claim).toBe(true);
    const people = (await founder.get('/api/v1/inbox/staff').expect(200)).body as {
      id: string;
      name: string;
    }[];
    const me = people.find((p) => p.name === 'ib.founder');
    expect(me).toBeDefined();
    await founder
      .post(`/api/v1/inbox/conversations/${sara}/messages`)
      .send({ body: 'We will call you shortly.', clientId: randomUUID() })
      .expect(201);
    expect((await list(exec2, { view: 'queue' })).map((c) => c.id)).not.toContain(sara);
    const seen = (await manager.get(`/api/v1/inbox/conversations/${sara}`).expect(200))
      .body as ConversationDetail;
    expect(seen).toMatchObject({ assignee: null, heldByManagement: true });
    expect(JSON.stringify(seen)).not.toContain('ib.founder');
    const page = (await manager.get(`/api/v1/inbox/conversations/${sara}/messages`).expect(200))
      .body as MessagePage;
    expect(page.messages.at(-1)).toMatchObject({ direction: 'outbound', sentBy: null });
    // Only the Founder sees themself in the picker.
    const forManager = (await manager.get('/api/v1/inbox/staff').expect(200)).body as {
      name: string;
    }[];
    expect(forManager.map((p) => p.name)).not.toContain('ib.founder');
    // Hand it back to the queue for the tests below.
    await founder
      .post(`/api/v1/inbox/conversations/${sara}/assign`)
      .send({ assigneeId: null })
      .expect(204);
  });
});

describe('assigning, notes and closing', () => {
  it('executives can claim but not hand chats to others', async () => {
    const other = (await db.user.findFirstOrThrow({ where: { email: 'ib.exec2@demo.test' } })).id;
    await exec1
      .post(`/api/v1/inbox/conversations/${sara}/assign`)
      .send({ assigneeId: other })
      .expect(403);
    await exec1.get('/api/v1/inbox/staff').expect(403);
  });

  it('the manager assigns a chat; the picker never lists the Founder', async () => {
    const people = (await manager.get('/api/v1/inbox/staff').expect(200)).body as {
      id: string;
      name: string;
    }[];
    const names = people.map((p) => p.name);
    expect(names).toContain('ib.exec2');
    expect(names).not.toContain('ib.founder');
    const founderId = (await db.user.findFirstOrThrow({ where: { email: 'ib.founder@demo.test' } }))
      .id;
    await manager
      .post(`/api/v1/inbox/conversations/${sara}/assign`)
      .send({ assigneeId: founderId })
      .expect(400);
    const exec2Id = people.find((p) => p.name === 'ib.exec2')?.id ?? '';
    await manager
      .post(`/api/v1/inbox/conversations/${sara}/assign`)
      .send({ assigneeId: exec2Id })
      .expect(204);
    expect((await list(exec2, { view: 'mine' })).map((c) => c.id)).toEqual([sara]);
    await exec1.get(`/api/v1/inbox/conversations/${sara}`).expect(404);
    const d = (await manager.get(`/api/v1/inbox/conversations/${sara}`).expect(200))
      .body as ConversationDetail;
    expect(d.can.assign).toBe(true);
  });

  it('the chat says who assigned it to whom and when; the Founder shows as System Assign', async () => {
    const log = (await exec2.get(`/api/v1/inbox/conversations/${sara}/assignments`).expect(200))
      .body as AssignmentEventView[];
    // The Founder's reply took the chat, then the Founder put it back, then the manager handed it on.
    expect(log.map((e) => e.method).slice(-3)).toEqual(['reply', 'manual', 'manual']);
    const [took, back, handed] = log.slice(-3);
    expect(took).toMatchObject({ to: null, toManagement: true, by: null, system: true });
    expect(back).toMatchObject({ to: null, toManagement: false, by: null, system: true });
    expect(handed).toMatchObject({ to: { name: 'ib.exec2' }, by: { name: 'ib.manager' } });
    expect(Date.parse(handed?.at ?? '')).toBeGreaterThan(Date.now() - 60_000);
    expect(JSON.stringify(log)).not.toContain('ib.founder');
    // The new holder reads the whole earlier conversation; the previous one cannot open it.
    const page = (await exec2.get(`/api/v1/inbox/conversations/${sara}/messages`).expect(200))
      .body as MessagePage;
    expect(page.messages.length).toBeGreaterThan(1);
    await exec1.get(`/api/v1/inbox/conversations/${sara}/assignments`).expect(404);
  });

  it('internal notes are kept on the chat', async () => {
    const { id } = (
      await exec2
        .post(`/api/v1/inbox/conversations/${sara}/notes`)
        .send({ body: 'Wants 3 nights, budget AED 900' })
        .expect(201)
    ).body as { id: string };
    const notes = (await manager.get(`/api/v1/inbox/conversations/${sara}/notes`).expect(200))
      .body as NoteView[];
    expect(notes).toEqual([
      {
        id,
        body: 'Wants 3 nights, budget AED 900',
        author: { id: expect.any(String) as string, name: 'ib.exec2' },
        createdAt: expect.any(String) as string,
      },
    ]);
  });

  it('closing a chat moves it to Resolved; a new message reopens it', async () => {
    await exec2
      .patch(`/api/v1/inbox/conversations/${sara}/status`)
      .send({ status: 'resolved' })
      .expect(204);
    expect((await list(exec2)).map((c) => c.id)).not.toContain(sara);
    expect((await list(exec2, { status: 'resolved' })).map((c) => c.id)).toEqual([sara]);
    await inbound('971501110002', 'Sara Ali', 'wamid.IN-S2', {
      type: 'text',
      text: { body: 'Any update?' },
    });
    expect((await list(exec2)).map((c) => c.id)).toContain(sara);
  });

  it('an Admin hands many chats to one colleague in one step', async () => {
    const people = (await manager.get('/api/v1/inbox/staff').expect(200)).body as StaffOption[];
    const exec1Id = people.find((p) => p.name === 'ib.exec1')?.id ?? '';
    expect(people.every((p) => Number.isInteger(p.openChats))).toBe(true);
    const unknown = '0190a000-0000-7000-8000-000000000000';
    await exec1
      .post('/api/v1/inbox/conversations/assign')
      .send({ conversationIds: [sara], assigneeId: exec1Id })
      .expect(403);
    const r = (
      await manager
        .post('/api/v1/inbox/conversations/assign')
        .send({ conversationIds: [sara, blocked, unknown], assigneeId: exec1Id })
        .expect(200)
    ).body as BulkAssignResult;
    expect(r.skipped).toBe(1);
    expect(r.assigned + r.unchanged).toBe(2);
    const mine = (await list(exec1, { view: 'mine' })).map((c) => c.id);
    expect(mine).toEqual(expect.arrayContaining([sara, blocked]));
    // Held by exec1 now, so the other executive no longer sees it.
    await exec2.get(`/api/v1/inbox/conversations/${sara}`).expect(404);
    const after = (await manager.get('/api/v1/inbox/staff').expect(200)).body as StaffOption[];
    expect(after.find((p) => p.id === exec1Id)?.openChats).toBeGreaterThanOrEqual(2);
    // Back to the queue, by an Admin of another department.
    const back = (
      await hr
        .post('/api/v1/inbox/conversations/assign')
        .send({ conversationIds: [sara, blocked], assigneeId: null })
        .expect(200)
    ).body as BulkAssignResult;
    expect(back).toEqual({ assigned: 2, unchanged: 0, skipped: 0 });
    expect((await list(exec2, { view: 'queue' })).map((c) => c.id)).toContain(sara);
    await manager
      .post('/api/v1/inbox/conversations/assign')
      .send({ conversationIds: [], assigneeId: null })
      .expect(400);
  });

  it('every action is in the audit log', async () => {
    const actions = (
      await db.auditLog.findMany({
        where: { entityId: { in: [ravi, sara] } },
        select: { action: true },
      })
    ).map((r) => r.action);
    for (const a of [
      'conversation.message_sent',
      'conversation.assigned',
      'conversation.note_added',
      'conversation.status_changed',
    ])
      expect(actions).toContain(a);
  });
});

describe('exporting a client’s chats', () => {
  it('gives every message as text, files left out, notes never included', async () => {
    await inbound('971501110002', 'Sara Ali', 'wamid.EXP-IMG', {
      type: 'image',
      image: { id: 'media-exp-1', mime_type: 'image/jpeg', caption: 'My passport page' },
    });
    const res = await manager
      .get(`/api/v1/inbox/conversations/${sara}/export?tz=Asia/Dubai`)
      .buffer(true)
      .parse((r, cb) => {
        let data = '';
        r.setEncoding('utf8');
        r.on('data', (c: string) => (data += c));
        r.on('end', () => {
          cb(null, data);
        });
      })
      .expect(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.headers['content-disposition']).toContain('attachment');
    const text = res.body as string;
    expect(text).toContain('Chats with Sara Ali');
    expect(text).toContain('(Asia/Dubai) by ib.manager');
    expect(text).toMatch(
      /\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2} - Sara Ali: <photo omitted> My passport page/,
    );
    expect(text).not.toContain('Wants 3 nights');
    expect(text).not.toContain('media-exp-1');
  });

  it('only for people who may see the chat, and it is audited', async () => {
    await visaExec.get(`/api/v1/inbox/conversations/${sara}/export`).expect(404);
    const row = await db.auditLog.findFirst({
      where: { action: 'conversation.exported' },
      orderBy: { createdAt: 'desc' },
    });
    expect(row?.metadata).toMatchObject({ conversations: 1 });
  });
});

describe('starting a chat from a phone number', () => {
  let mona = '';
  const accountId = async () =>
    (await db.channelAccount.findFirstOrThrow({ where: { phoneNumberId: PHONE_ID } })).id;

  it('lists the numbers staff can write from', async () => {
    const channels = (await exec1.get('/api/v1/inbox/channels').expect(200)).body as {
      id: string;
      name: string;
    }[];
    expect(channels.map((c) => c.name)).toContain('Inbox test number');
  });

  it('adds the person and opens a chat that is theirs, waiting for a template', async () => {
    const res = await exec1
      .post('/api/v1/inbox/conversations')
      .send({ channelAccountId: await accountId(), phone: '+971 50 444-0001', name: 'Mona Saeed' })
      .expect(201);
    const r = res.body as { conversationId: string; created: boolean };
    expect(r.created).toBe(true);
    mona = r.conversationId;
    const d = (await exec1.get(`/api/v1/inbox/conversations/${mona}`).expect(200))
      .body as ConversationDetail;
    expect(d.contact).toMatchObject({ displayName: 'Mona Saeed', phone: '+971504440001' });
    expect(d.assignee?.name).toBe('ib.exec1');
    expect(d).toMatchObject({ replyBlockedReason: null, windowOpen: false });
    // The same number written differently finds the same chat.
    const again = (
      await exec1
        .post('/api/v1/inbox/conversations')
        .send({
          channelAccountId: await accountId(),
          phone: '00971504440001',
          name: 'Someone else',
        })
        .expect(201)
    ).body as { conversationId: string; created: boolean };
    expect(again).toEqual({ conversationId: mona, created: false });
    expect(
      (await db.contact.findFirstOrThrow({ where: { displayName: 'Mona Saeed' } })).id,
    ).toBeTruthy();
  });

  it('a colleague cannot open someone else’s customer, and local numbers are refused', async () => {
    const res = await exec2
      .post('/api/v1/inbox/conversations')
      .send({ channelAccountId: await accountId(), phone: '+971504440001' })
      .expect(409);
    expect(JSON.stringify(res.body)).not.toContain('exec1');
    await exec1
      .post('/api/v1/inbox/conversations')
      .send({ channelAccountId: await accountId(), phone: '050 444 0001' })
      .expect(400);
    await exec1
      .post('/api/v1/inbox/conversations')
      .send({ channelAccountId: randomUUID(), phone: '+971504440002' })
      .expect(409);
  });

  it('when the person writes back, it lands in the same chat', async () => {
    await inbound('971504440001', 'Mona S.', 'wamid.IN-M1', {
      type: 'text',
      text: { body: 'Thanks for reaching out' },
    });
    const chats = await db.conversation.findMany({
      where: { contact: { identities: { some: { waId: '971504440001' } } } },
    });
    expect(chats.map((c) => c.id)).toEqual([mona]);
  });

  it('starting a chat is audited', async () => {
    const rows = await db.auditLog.findMany({
      where: { action: 'conversation.started', entityId: mona },
    });
    expect(rows).toHaveLength(1);
  });

  it('whoever handles the chat can fix the person’s name, kind and language', async () => {
    await exec1
      .patch(`/api/v1/inbox/conversations/${mona}/contact`)
      .send({ displayName: 'Mona Al Saeed', type: 'client', preferredLanguage: 'ar' })
      .expect(204);
    const d = (await exec1.get(`/api/v1/inbox/conversations/${mona}`).expect(200))
      .body as ConversationDetail;
    expect(d.contact).toMatchObject({
      displayName: 'Mona Al Saeed',
      type: 'client',
      preferredLanguage: 'ar',
    });
    await exec1
      .patch(`/api/v1/inbox/conversations/${mona}/contact`)
      .send({ displayName: '  ' })
      .expect(400);
    await exec1.patch(`/api/v1/inbox/conversations/${mona}/contact`).send({}).expect(400);
    await exec2
      .patch(`/api/v1/inbox/conversations/${mona}/contact`)
      .send({ displayName: 'Not yours' })
      .expect(404);
    const monaContact = (await db.conversation.findUniqueOrThrow({ where: { id: mona } }))
      .contactId;
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'contact.updated', entityId: monaContact },
    });
    expect(audit.diff).toMatchObject({
      displayName: { from: 'Mona Saeed', to: 'Mona Al Saeed' },
      type: { from: 'lead', to: 'client' },
    });
    // Labels below look the chat up by name.
    await exec1
      .patch(`/api/v1/inbox/conversations/${mona}/contact`)
      .send({ displayName: 'Mona Saeed' })
      .expect(204);
  });

  it('colleagues with the chat open see who is replying; the writer does not see themself', async () => {
    await exec1.post(`/api/v1/inbox/conversations/${mona}/typing`).expect(204);
    const seen = (await manager.get(`/api/v1/inbox/conversations/${mona}/typing`).expect(200))
      .body as TypingNow;
    expect(seen.people).toEqual([{ name: 'ib.exec1' }]);
    const self = (await exec1.get(`/api/v1/inbox/conversations/${mona}/typing`).expect(200))
      .body as TypingNow;
    expect(self.people).toEqual([]);
    await exec2.post(`/api/v1/inbox/conversations/${mona}/typing`).expect(404);
    await exec2.get(`/api/v1/inbox/conversations/${mona}/typing`).expect(404);
  });

  describe('labels', () => {
    let ready = '';
    let follow = '';
    const labelsOf = async (a: Agent, id: string) =>
      ((await a.get(`/api/v1/inbox/conversations/${id}`).expect(200)).body as ConversationDetail)
        .labels;

    it('only managers keep the list; names are unique', async () => {
      await exec1
        .post('/api/v1/inbox/labels')
        .send({ name: 'Visa ready', color: 'green' })
        .expect(403);
      ready = (
        (
          await manager
            .post('/api/v1/inbox/labels')
            .send({ name: 'Visa ready', color: 'green' })
            .expect(201)
        ).body as { id: string }
      ).id;
      follow = (
        (
          await manager
            .post('/api/v1/inbox/labels')
            .send({ name: 'Follow up', color: 'amber' })
            .expect(201)
        ).body as { id: string }
      ).id;
      await manager
        .post('/api/v1/inbox/labels')
        .send({ name: 'visa READY', color: 'blue' })
        .expect(400);
      await manager.post('/api/v1/inbox/labels').send({ name: 'Pink', color: 'pink' }).expect(400);
    });

    it('anyone who can reply labels the chat, and the list filters by label', async () => {
      await exec1
        .put(`/api/v1/inbox/conversations/${mona}/labels`)
        .send({ labelIds: [ready, follow] })
        .expect(204);
      expect((await labelsOf(exec1, mona)).map((l) => l.name)).toEqual(['Follow up', 'Visa ready']);
      const filtered = await list(exec1, { labelId: ready });
      expect(filtered.map((c) => c.id)).toEqual([mona]);
      expect(filtered[0]?.labels.map((l) => l.color)).toEqual(['amber', 'green']);
      const counts = (await exec1.get('/api/v1/inbox/labels').expect(200)).body as LabelView[];
      expect(counts.find((l) => l.id === ready)?.openChats).toBe(1);
      // The visa team cannot see the chat, so it does not count for them.
      const visaCounts = (await visaExec.get('/api/v1/inbox/labels').expect(200))
        .body as LabelView[];
      expect(visaCounts.find((l) => l.id === ready)?.openChats).toBe(0);
    });

    it('others cannot label a chat they cannot see; unknown labels are refused', async () => {
      await exec2
        .put(`/api/v1/inbox/conversations/${mona}/labels`)
        .send({ labelIds: [ready] })
        .expect(404);
      await exec1
        .put(`/api/v1/inbox/conversations/${mona}/labels`)
        .send({ labelIds: [randomUUID()] })
        .expect(400);
    });

    it('renaming shows everywhere; deleting takes the label off every chat', async () => {
      await manager
        .put(`/api/v1/inbox/labels/${ready}`)
        .send({ name: 'Visa issued', color: 'teal' })
        .expect(204);
      expect(await labelsOf(exec1, mona)).toContainEqual({
        id: ready,
        name: 'Visa issued',
        color: 'teal',
      });
      await manager.delete(`/api/v1/inbox/labels/${follow}`).expect(204);
      expect((await labelsOf(exec1, mona)).map((l) => l.name)).toEqual(['Visa issued']);
      const all = (await manager.get('/api/v1/inbox/labels').expect(200)).body as LabelView[];
      expect(all.some((l) => l.id === follow)).toBe(false);
    });

    it('label changes are audited', async () => {
      const actions = (
        await db.auditLog.findMany({
          where: { entityId: { in: [mona, ready, follow] } },
          select: { action: true },
        })
      ).map((r) => r.action);
      for (const a of [
        'label.created',
        'label.updated',
        'label.deleted',
        'conversation.labels_changed',
      ])
        expect(actions).toContain(a);
    });
  });
});

describe('sharing new chats automatically', () => {
  const userId = async (email: string) => (await db.user.findFirstOrThrow({ where: { email } })).id;
  const ours = (views: AutoAssignView[]) =>
    views.find((v) => v.name === 'Inbox test number') ?? null;

  it('a sales manager chooses who gets new sales chats; staff cannot', async () => {
    await exec1.get('/api/v1/inbox/auto-assign').expect(403);
    const view = ours(
      (await manager.get('/api/v1/inbox/auto-assign').expect(200)).body as AutoAssignView[],
    );
    expect(view).toMatchObject({ userIds: [], canEdit: true });
    const id = view?.channelAccountId ?? '';
    const [e1, e2, founderId] = await Promise.all([
      userId('ib.exec1@demo.test'),
      userId('ib.exec2@demo.test'),
      userId('ib.founder@demo.test'),
    ]);
    // Nothing is ever routed to the Founder.
    await manager
      .put(`/api/v1/inbox/auto-assign/${id}`)
      .send({ userIds: [e1, founderId] })
      .expect(400);
    const saved = (
      await manager
        .put(`/api/v1/inbox/auto-assign/${id}`)
        .send({ userIds: [e2, e1] })
        .expect(200)
    ).body as AutoAssignView;
    expect(saved.userIds).toEqual([e2, e1]);

    await inbound('971501110077', 'Zainab New', 'wamid.IN-AUTO1', {
      type: 'text',
      text: { body: 'Hello, new customer here' },
    });
    const chat = await db.conversation.findFirstOrThrow({
      where: { contact: { displayName: 'Zainab New' } },
    });
    expect([e1, e2]).toContain(chat.assigneeId);
    const auto = await db.conversationAssignment.findFirstOrThrow({
      where: { conversationId: chat.id },
    });
    expect(auto).toMatchObject({
      method: 'auto_number',
      byUserId: null,
      toUserId: chat.assigneeId,
    });
    expect(
      (await list(exec1, { view: 'mine' })).length + (await list(exec2, { view: 'mine' })).length,
    ).toBeGreaterThan(0);

    await manager.put(`/api/v1/inbox/auto-assign/${id}`).send({ userIds: [] }).expect(200);
    expect(await db.auditLog.count({ where: { action: 'conversation.auto_assign_changed' } })).toBe(
      2,
    );
  });
});

describe('sharing new chats by ad', () => {
  it('lists the ads customers came from; a manager chooses who answers each, staff cannot', async () => {
    await inbound('971501110088', 'Ali From Ad', 'wamid.IN-AD1', {
      type: 'text',
      text: { body: 'Is the UK visa offer still on?' },
      referral: {
        source_url: 'https://fb.me/uk',
        source_id: '120219999000001',
        source_type: 'ad',
        headline: 'UK visit visa in 15 days',
        body: 'Message us',
        media_type: 'image',
      },
    });
    await exec1.get('/api/v1/inbox/ads').expect(403);
    const ads = (await manager.get('/api/v1/inbox/ads').expect(200)).body as AdSourceView[];
    const ad = ads.find((a) => a.headline === 'UK visit visa in 15 days');
    expect(ad).toMatchObject({
      sourceType: 'ad',
      url: 'https://fb.me/uk',
      chats: 1,
      userIds: [],
      canEdit: true,
    });
    const chat = (await list(manager)).find((c) => c.contact.displayName === 'Ali From Ad');
    expect(chat?.ad).toEqual({
      id: ad?.id,
      headline: 'UK visit visa in 15 days',
      url: 'https://fb.me/uk',
    });

    const e2 = (await db.user.findFirstOrThrow({ where: { email: 'ib.exec2@demo.test' } })).id;
    const founderId = (await db.user.findFirstOrThrow({ where: { email: 'ib.founder@demo.test' } }))
      .id;
    await manager
      .put(`/api/v1/inbox/ads/${ad?.id ?? ''}`)
      .send({ userIds: [founderId] })
      .expect(400);
    await exec1
      .put(`/api/v1/inbox/ads/${ad?.id ?? ''}`)
      .send({ userIds: [e2] })
      .expect(403);
    const saved = (
      await manager
        .put(`/api/v1/inbox/ads/${ad?.id ?? ''}`)
        .send({ userIds: [e2] })
        .expect(200)
    ).body as AdSourceView;
    expect(saved.userIds).toEqual([e2]);

    await inbound('971501110089', 'Huda From Ad', 'wamid.IN-AD2', {
      type: 'text',
      text: { body: 'Hello' },
      referral: {
        source_id: '120219999000001',
        source_type: 'ad',
        headline: 'UK visit visa in 15 days',
      },
    });
    const huda = await db.conversation.findFirstOrThrow({
      where: { contact: { displayName: 'Huda From Ad' } },
    });
    expect(huda.assigneeId).toBe(e2);
    expect(await db.auditLog.count({ where: { action: 'conversation.ad_assign_changed' } })).toBe(
      1,
    );
  });
});
