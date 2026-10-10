import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import { processWebhookInbox, signMetaPayload } from '@flydesk/inbox';
import type { CallView, ConversationDetail, MessagePage, WhatsAppSetupView } from '@flydesk/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * WhatsApp voice calls over real HTTP: calls arrive as signed `calls` webhooks filed by the
 * worker's code, and every call action goes to a stand-in for graph.facebook.com that checks the
 * request bodies against Meta's documented shapes (docs/integrations/meta-whatsapp.md).
 */
const PASSWORD = 'a long enough password 1';
const APP_ID = '1234567890123';
const APP_SECRET = 'abcdef0123456789abcdef0123456789';
const TOKEN = 'EAAG-good-system-user-token-000000';
const WABA = '500600700833';
const PHONE_ID = '100200300433';
/** Has not allowed calls from us, so Meta refuses a call to them. */
const NO_PERMISSION = '971502220009';
const OFFER =
  'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';
const ANSWER =
  'v=0\r\no=- 3 4 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';

let app: INestApplication;
let db: PrismaClient;
let graph: Server;
let founder: Agent;
let exec1: Agent;
let exec2: Agent;
let visaExec: Agent;
let accountId = '';
const actions: Record<string, unknown>[] = [];
const settings: Record<string, unknown>[] = [];
const sent: Record<string, unknown>[] = [];
let callSeq = 0;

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
          display_phone_number: '+971 4 555 0133',
          verified_name: 'OmniX Global Ai',
        });
        return;
      }
      if (url === `/v25.0/${WABA}/subscribed_apps`) {
        send(
          200,
          req.method === 'POST'
            ? { success: true }
            : { data: [{ whatsapp_business_api_data: { id: APP_ID, name: 'FlyDesk' } }] },
        );
        return;
      }
      if (req.method === 'POST' && url === `/v25.0/${PHONE_ID}/settings`) {
        settings.push(JSON.parse(raw) as Record<string, unknown>);
        send(200, { success: true });
        return;
      }
      if (req.method === 'POST' && url === `/v25.0/${PHONE_ID}/messages`) {
        const body = JSON.parse(raw) as Record<string, unknown>;
        sent.push(body);
        send(200, {
          messaging_product: 'whatsapp',
          messages: [{ id: `wamid.SENT${String(sent.length)}` }],
        });
        return;
      }
      if (req.method === 'POST' && url === `/v25.0/${PHONE_ID}/calls`) {
        const body = JSON.parse(raw) as Record<string, unknown> & {
          session?: { sdp_type: string; sdp: string };
        };
        actions.push(body);
        if (body.messaging_product !== 'whatsapp') {
          send(400, { error: { message: 'messaging_product is required', code: 100 } });
          return;
        }
        if (body.action === 'connect') {
          if (body.to === NO_PERMISSION) {
            send(400, {
              error: { message: 'No approved call permission from the recipient', code: 138006 },
            });
            return;
          }
          callSeq += 1;
          send(200, {
            messaging_product: 'whatsapp',
            calls: [{ id: `wacid.OUT${String(callSeq)}` }],
          });
          return;
        }
        if (body.action === 'accept') {
          // Meta: the accept SDP must match the pre_accept SDP.
          const pre = actions.find(
            (a) => a.action === 'pre_accept' && a.call_id === body.call_id,
          ) as { session?: { sdp: string } } | undefined;
          if (pre && pre.session?.sdp !== body.session?.sdp) {
            send(400, { error: { message: 'SDP answer does not match pre-accept', code: 100 } });
            return;
          }
        }
        send(200, { messaging_product: 'whatsapp', success: true });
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

const now = () => String(Math.floor(Date.now() / 1000));

/** Delivers a signed webhook for one change and files it as the worker would. */
async function webhook(field: 'messages' | 'calls', value: Record<string, unknown>): Promise<void> {
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: WABA,
        changes: [
          {
            field,
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '97145550133', phone_number_id: PHONE_ID },
              ...value,
            },
          },
        ],
      },
    ],
  });
  await request(app.getHttpServer() as never)
    .post('/api/v1/webhooks/meta')
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', signMetaPayload(payload, APP_SECRET))
    .send(payload)
    .expect(200);
  const rows = await db.webhookInbox.findMany({ where: { processedAt: null } });
  for (const r of rows) await processWebhookInbox(db, r.id);
}

const contact = (waId: string, name: string) => ({
  contacts: [{ profile: { name }, wa_id: waId }],
});

function incoming(id: string, from: string, name: string, at = now()) {
  return webhook('calls', {
    ...contact(from, name),
    calls: [
      {
        id,
        from,
        to: '97145550133',
        event: 'connect',
        timestamp: at,
        direction: 'USER_INITIATED',
        session: { sdp_type: 'offer', sdp: OFFER },
      },
    ],
  });
}

function ended(id: string, from: string, status: 'Completed' | 'Failed', duration?: number) {
  return webhook('calls', {
    ...contact(from, 'x'),
    calls: [
      {
        id,
        from,
        to: '97145550133',
        event: 'terminate',
        direction: 'USER_INITIATED',
        timestamp: now(),
        status: [status],
        ...(duration !== undefined
          ? { start_time: String(Number(now()) - duration), end_time: now(), duration }
          : {}),
      },
    ],
  });
}

const active = async (a: Agent) =>
  ((await a.get('/api/v1/inbox/calls/active').expect(200)).body as CallView[]).filter((c) =>
    c.contact.phone?.startsWith('+97150222'),
  );

async function chatOf(waId: string): Promise<string> {
  const c = await db.conversation.findFirstOrThrow({
    where: {
      channelAccount: { phoneNumberId: PHONE_ID },
      contact: { identities: { some: { waId } } },
    },
  });
  return c.id;
}

async function lastMessage(a: Agent, conversationId: string) {
  const page = (await a.get(`/api/v1/inbox/conversations/${conversationId}/messages`).expect(200))
    .body as MessagePage;
  return page.messages[page.messages.length - 1];
}

beforeAll(async () => {
  applyTestEnv({ META_GRAPH_BASE_URL: await startGraph(), WEBHOOK_BASE_URL: undefined });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  founder = await staff('call.founder@demo.test', 'founder');
  exec1 = await staff('call.exec1@demo.test', 'staff', 'sales');
  exec2 = await staff('call.exec2@demo.test', 'staff', 'sales');
  visaExec = await staff('call.visa@demo.test', 'staff', 'support');
  await founder
    .put('/api/v1/whatsapp/app')
    .send({ appId: APP_ID, appSecret: APP_SECRET })
    .expect(204);
  const res = await founder.post('/api/v1/whatsapp/accounts').send({
    name: 'Calls test number',
    wabaId: WABA,
    phoneNumberId: PHONE_ID,
    accessToken: TOKEN,
    departmentKey: 'sales',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  accountId = (res.body as { id: string }).id;
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
  await new Promise((r) => graph.close(r));
});

describe('WhatsApp calls', () => {
  it('only the Founder switches calling on, and Meta is told', async () => {
    await exec1
      .put(`/api/v1/whatsapp/accounts/${accountId}/calling`)
      .send({ enabled: true })
      .expect(403);
    await founder
      .put(`/api/v1/whatsapp/accounts/${accountId}/calling`)
      .send({ enabled: true })
      .expect(204);
    expect(settings.at(-1)).toEqual({
      calling: {
        status: 'ENABLED',
        call_icon_visibility: 'DEFAULT',
        callback_permission_status: 'ENABLED',
      },
    });
    const view = (await founder.get('/api/v1/whatsapp/setup').expect(200))
      .body as WhatsAppSetupView;
    expect(view.accounts.find((a) => a.id === accountId)?.callingEnabled).toBe(true);
  });

  it('an incoming call rings for the sales team only', async () => {
    await incoming('wacid.IN1', '971502220001', 'Omar Haddad');
    const ringing = await active(exec1);
    expect(ringing).toHaveLength(1);
    expect(ringing[0]).toMatchObject({
      direction: 'inbound',
      status: 'ringing',
      remoteSdp: OFFER,
      contact: { displayName: 'Omar Haddad', phone: '+971502220001' },
    });
    expect(await active(exec2)).toHaveLength(1);
    expect(await active(visaExec)).toHaveLength(0);
  });

  it('the first to answer gets the call; pre-accept and accept carry the same SDP', async () => {
    const [call] = await active(exec1);
    const id = call?.id ?? '';
    const answered = (
      await exec1.post(`/api/v1/inbox/calls/${id}/accept`).send({ sdp: ANSWER }).expect(200)
    ).body as CallView;
    expect(answered.status).toBe('in_progress');
    const mine = actions.filter((a) => a.call_id === 'wacid.IN1');
    expect(mine.map((a) => a.action)).toEqual(['pre_accept', 'accept']);
    for (const a of mine) expect(a.session).toEqual({ sdp_type: 'answer', sdp: ANSWER });
    const late = await exec2.post(`/api/v1/inbox/calls/${id}/accept`).send({ sdp: ANSWER });
    expect([404, 409]).toContain(late.status);
    // Answering takes the chat, so it leaves the other executive's view.
    expect(await active(exec2)).toHaveLength(0);
    const chat = await chatOf('971502220001');
    const d = (await exec1.get(`/api/v1/inbox/conversations/${chat}`).expect(200))
      .body as ConversationDetail;
    expect(d.assignee?.name).toBe('call.exec1');
    expect(d.can.call).toBe(true);
  });

  it('when the call ends, Meta’s length goes into the chat once', async () => {
    await ended('wacid.IN1', '971502220001', 'Completed', 95);
    await ended('wacid.IN1', '971502220001', 'Completed', 95);
    const chat = await chatOf('971502220001');
    const m = await lastMessage(exec1, chat);
    expect(m?.content).toEqual({
      kind: 'call',
      direction: 'inbound',
      outcome: 'completed',
      durationSec: 95,
    });
    const page = (await exec1.get(`/api/v1/inbox/conversations/${chat}/messages`).expect(200))
      .body as MessagePage;
    expect(page.messages.filter((x) => x.content.kind === 'call')).toHaveLength(1);
    expect(await active(exec1)).toHaveLength(0);
  });

  it('a declined call is shown as declined', async () => {
    await incoming('wacid.IN2', '971502220002', 'Lina Saeed');
    const [call] = await active(exec2);
    await exec2.post(`/api/v1/inbox/calls/${call?.id ?? ''}/reject`).expect(204);
    expect(actions.at(-1)).toEqual({
      messaging_product: 'whatsapp',
      call_id: 'wacid.IN2',
      action: 'reject',
    });
    expect(await active(exec1)).toHaveLength(0);
    await ended('wacid.IN2', '971502220002', 'Failed');
    const m = await lastMessage(exec2, await chatOf('971502220002'));
    expect(m?.content).toMatchObject({ kind: 'call', outcome: 'rejected' });
  });

  it('a call nobody answered in time is missed and counts as unread', async () => {
    const fiveMinutesAgo = String(Math.floor(Date.now() / 1000) - 300);
    await incoming('wacid.IN3', '971502220003', 'Hassan Ali', fiveMinutesAgo);
    expect(await active(exec1)).toHaveLength(0);
    await ended('wacid.IN3', '971502220003', 'Failed');
    const chat = await chatOf('971502220003');
    const m = await lastMessage(exec1, chat);
    expect(m?.content).toMatchObject({ kind: 'call', direction: 'inbound', outcome: 'missed' });
    const d = (await exec1.get(`/api/v1/inbox/conversations/${chat}`).expect(200))
      .body as ConversationDetail;
    expect(d.unreadCount).toBeGreaterThan(0);
    expect(d.lastMessageKind).toBe('call');
  });

  it('calling a customer: ringing, their answer SDP, accepted, hung up', async () => {
    const chat = await chatOf('971502220001');
    const clientId = randomUUID();
    const placed = (
      await exec1
        .post(`/api/v1/inbox/conversations/${chat}/call`)
        .send({ clientId, sdp: OFFER })
        .expect(200)
    ).body as CallView;
    expect(placed).toMatchObject({ id: clientId, direction: 'outbound', status: 'ringing' });
    expect(actions.at(-1)).toEqual({
      messaging_product: 'whatsapp',
      to: '971502220001',
      action: 'connect',
      session: { sdp_type: 'offer', sdp: OFFER },
    });
    // Pressing Call again (a network retry) never rings the customer twice.
    const again = (
      await exec1
        .post(`/api/v1/inbox/conversations/${chat}/call`)
        .send({ clientId, sdp: OFFER })
        .expect(200)
    ).body as CallView;
    expect(again.id).toBe(clientId);
    expect(actions.filter((a) => a.action === 'connect')).toHaveLength(1);

    const external =
      (await db.call.findUniqueOrThrow({ where: { id: clientId } })).externalId ?? '';
    await webhook('calls', {
      calls: [
        {
          id: external,
          to: '971502220001',
          from: '97145550133',
          event: 'connect',
          timestamp: now(),
          direction: 'BUSINESS_INITIATED',
          session: { sdp_type: 'answer', sdp: ANSWER },
        },
      ],
    });
    await webhook('calls', {
      statuses: [
        {
          id: external,
          type: 'call',
          status: 'ACCEPTED',
          timestamp: now(),
          recipient_id: '971502220001',
        },
      ],
    });
    const live = (await exec1.get(`/api/v1/inbox/calls/${clientId}`).expect(200)).body as CallView;
    expect(live).toMatchObject({ status: 'in_progress', remoteSdp: ANSWER });
    // Only the caller hangs up their own call.
    await exec2.post(`/api/v1/inbox/calls/${clientId}/hang-up`).expect(404);
    await exec1.post(`/api/v1/inbox/calls/${clientId}/hang-up`).expect(204);
    expect(actions.at(-1)).toEqual({
      messaging_product: 'whatsapp',
      call_id: external,
      action: 'terminate',
    });
    const done = (await exec1.get(`/api/v1/inbox/calls/${clientId}`).expect(200)).body as CallView;
    expect(done.status).toBe('completed');
  });

  it('Meta refusing a call is shown on the call and in the chat', async () => {
    await webhook('messages', {
      ...contact(NO_PERMISSION, 'No Permission'),
      messages: [
        {
          from: NO_PERMISSION,
          id: 'wamid.CALL-NP',
          timestamp: now(),
          type: 'text',
          text: { body: 'Hi' },
        },
      ],
    });
    const chat = await chatOf(NO_PERMISSION);
    const placed = (
      await exec1
        .post(`/api/v1/inbox/conversations/${chat}/call`)
        .send({ clientId: randomUUID(), sdp: OFFER })
        .expect(200)
    ).body as CallView;
    expect(placed.status).toBe('failed');
    expect(placed.error).toContain('call permission');
    const m = await lastMessage(exec1, chat);
    expect(m?.content).toMatchObject({ kind: 'call', direction: 'outbound', outcome: 'failed' });
  });

  it('asks the customer to allow calls, and files their answer in the chat', async () => {
    const chat = await chatOf(NO_PERMISSION);
    const asked = (
      await exec1
        .post(`/api/v1/inbox/conversations/${chat}/call-permission`)
        .send({ clientId: randomUUID() })
        .expect(200)
    ).body as { status: string; content: unknown };
    expect(asked.status).toBe('sent');
    expect(sent.at(-1)).toMatchObject({
      messaging_product: 'whatsapp',
      to: NO_PERMISSION,
      type: 'interactive',
      interactive: {
        type: 'call_permission_request',
        action: { name: 'call_permission_request' },
        body: { text: expect.any(String) as string },
      },
    });
    await visaExec
      .post(`/api/v1/inbox/conversations/${chat}/call-permission`)
      .send({ clientId: randomUUID() })
      .expect(404);

    await webhook('messages', {
      ...contact(NO_PERMISSION, 'No Permission'),
      messages: [
        {
          from: NO_PERMISSION,
          id: 'wamid.CALL-PERM',
          timestamp: now(),
          type: 'interactive',
          interactive: {
            type: 'call_permission_reply',
            call_permission_reply: { response: 'accept', is_permanent: false },
          },
        },
      ],
    });
    const m = await lastMessage(exec1, chat);
    expect(m?.content).toEqual({
      kind: 'reply',
      title: 'Allowed calls',
      id: 'call_permission:accept',
    });
  });

  it('with calling switched off, no call can be placed', async () => {
    await founder
      .put(`/api/v1/whatsapp/accounts/${accountId}/calling`)
      .send({ enabled: false })
      .expect(204);
    expect(settings.at(-1)).toEqual({ calling: { status: 'DISABLED' } });
    const chat = await chatOf('971502220001');
    await exec1
      .post(`/api/v1/inbox/conversations/${chat}/call`)
      .send({ clientId: randomUUID(), sdp: OFFER })
      .expect(409);
    const d = (await exec1.get(`/api/v1/inbox/conversations/${chat}`).expect(200))
      .body as ConversationDetail;
    expect(d.can.call).toBe(false);
  });

  it('call actions are audited', async () => {
    const actionsLogged = (
      await db.auditLog.findMany({
        where: { action: { startsWith: 'call.' } },
        select: { action: true },
      })
    ).map((r) => r.action);
    for (const a of ['call.answered', 'call.rejected', 'call.placed'])
      expect(actionsLogged).toContain(a);
  });
});
