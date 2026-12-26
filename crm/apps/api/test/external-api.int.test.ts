import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import { processWebhookInbox, signMetaPayload } from '@flydesk/inbox';
import type {
  ApiAccess,
  ApiKeyCreated,
  ApiKeySetup,
  ConversationSummary,
  MessagePage,
  MessageView,
  RegisterLeadView,
  TemplateList,
} from '@flydesk/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, server, signInAndEnroll } from './harness.js';

/**
 * Connected apps (ADR 0072) over real HTTP: only the Founder makes keys, a key does only what it
 * was given and only what its person may, and leads, chats, messages and templates work without
 * a browser session. Meta is a local stand-in for graph.facebook.com.
 */
const PASSWORD = 'a long enough password 1';
const APP_ID = '1234567890123';
const APP_SECRET = 'abcdef0123456789abcdef0123456789';
const TOKEN = 'EAAG-good-system-user-token-000000';
const WABA = '500600700972';
const PHONE_ID = '100200300972';
const CUSTOMER = '971503339721';
const ALL: ApiAccess[] = ['leads:read', 'leads:write', 'chats:read', 'messages:send'];

let app: INestApplication;
let db: PrismaClient;
let graph: Server;
let founder: { agent: Agent; id: string };
let owner: { agent: Agent; id: string };
let manager: { agent: Agent; id: string };
let consultant: { agent: Agent; id: string };
let accountId = '';
let chatId = '';
let key = '';
let statusId = '';
const sent: Record<string, unknown>[] = [];

function startGraph(): Promise<string> {
  graph = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? '/', 'http://graph.test');
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (url.pathname === `/v25.0/${PHONE_ID}`) {
        send(200, { id: PHONE_ID, display_phone_number: '+971 4 555 0972', verified_name: 'M' });
      } else if (url.pathname === `/v25.0/${WABA}/subscribed_apps`) {
        send(
          200,
          req.method === 'POST'
            ? { success: true }
            : { data: [{ whatsapp_business_api_data: { id: APP_ID, name: 'CRM' } }] },
        );
      } else if (url.pathname === `/v25.0/${WABA}/message_templates`) {
        send(200, {
          data: [
            {
              id: '9721',
              name: 'follow_up',
              language: 'en',
              status: 'APPROVED',
              category: 'UTILITY',
              parameter_format: 'NAMED',
              components: [{ type: 'BODY', text: 'Hello {{first_name}}, any questions?' }],
            },
          ],
          paging: {},
        });
      } else if (req.method === 'POST' && url.pathname === `/v25.0/${PHONE_ID}/messages`) {
        sent.push(JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>);
        send(200, { messages: [{ id: `wamid.EXT${String(sent.length)}` }] });
      } else send(404, { error: { message: 'Unknown path', code: 100 } });
    });
  });
  return new Promise((resolve) => {
    graph.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${String((graph.address() as AddressInfo).port)}`);
    });
  });
}

async function staff(email: string, roleKey: string) {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  const dept = await db.department.findFirstOrThrow({ where: { key: 'sales' } });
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
  return { agent: (await signInAndEnroll(app, email, PASSWORD)).agent, id: user.id };
}

async function makeKey(actsAsUserId: string, access: ApiAccess[]): Promise<ApiKeyCreated> {
  const r = await founder.agent
    .post('/api/v1/api-keys')
    .send({ name: 'Assistant', actsAsUserId, access })
    .expect(201);
  expect(r.headers['cache-control']).toBe('no-store');
  return r.body as ApiKeyCreated;
}

/** A call the way another program makes it: no cookies, no Origin, only the key. */
function call(method: 'get' | 'post' | 'patch', path: string, k = key) {
  const http = request(server(app));
  const url = `/api/v1/external${path}`;
  return http[method](url).set('Authorization', `Bearer ${k}`);
}

beforeAll(async () => {
  applyTestEnv({ META_GRAPH_BASE_URL: await startGraph(), WEBHOOK_BASE_URL: undefined });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  founder = await staff('ext.founder@demo.test', 'founder');
  owner = await staff('ext.owner@demo.test', 'owner');
  manager = await staff('ext.assistant@demo.test', 'sales_manager');
  consultant = await staff('ext.consultant@demo.test', 'staff');
  await founder.agent
    .put('/api/v1/whatsapp/app')
    .send({ appId: APP_ID, appSecret: APP_SECRET })
    .expect(204);
  const res = await founder.agent
    .post('/api/v1/whatsapp/accounts')
    .send({
      name: 'External API number',
      wabaId: WABA,
      phoneNumberId: PHONE_ID,
      accessToken: TOKEN,
      departmentKey: 'sales',
    })
    .expect(201);
  accountId = (res.body as { id: string }).id;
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
              metadata: { display_phone_number: '97145550972', phone_number_id: PHONE_ID },
              contacts: [{ profile: { name: 'Sara Khan' }, wa_id: CUSTOMER }],
              messages: [
                {
                  from: CUSTOMER,
                  id: 'wamid.EXT-IN1',
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: 'Is the cafe still for sale?' },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  await request(server(app))
    .post('/api/v1/webhooks/meta')
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', signMetaPayload(payload, APP_SECRET))
    .send(payload)
    .expect(200);
  for (const r of await db.webhookInbox.findMany({ where: { processedAt: null } }))
    await processWebhookInbox(db, r.id);
  chatId = (await db.conversation.findFirstOrThrow({ where: { channelAccountId: accountId } })).id;
  // Handed to a consultant, so the person the key acts as is not the one holding the chat.
  await db.conversation.update({ where: { id: chatId }, data: { assigneeId: consultant.id } });
  key = (await makeKey(manager.id, ALL)).key;
});

afterAll(async () => {
  // The database is shared with the other test files, which count the business's statuses.
  if (statusId) await founder.agent.delete(`/api/v1/inbox/client-statuses/${statusId}`).expect(204);
  await db.$disconnect();
  await app.close();
  await new Promise((r) => graph.close(r));
});

describe('keys', () => {
  it('only the Founder lists, makes and revokes them', async () => {
    for (const a of [owner.agent, manager.agent, consultant.agent]) {
      await a.get('/api/v1/api-keys').expect(403);
      await a
        .post('/api/v1/api-keys')
        .send({ name: 'x', actsAsUserId: consultant.id, access: ['leads:read'] })
        .expect(403);
      await a.delete(`/api/v1/api-keys/${randomUUID()}`).expect(403);
    }
  });

  it('keeps only a hash, never offers the Founder, and shows no key again', async () => {
    const r = await founder.agent.get('/api/v1/api-keys').expect(200);
    const setup = r.body as ApiKeySetup;
    expect(setup.baseUrl).toBe('http://crm.demo.test/api/v1/external');
    expect(setup.staff.map((s) => s.id)).toContain(manager.id);
    expect(setup.staff.map((s) => s.id)).not.toContain(founder.id);
    expect(JSON.stringify(setup)).not.toContain(key);
    expect(JSON.stringify(await db.apiKey.findMany())).not.toContain(key);
    const audited = await db.auditLog.findMany({ where: { action: 'api_key.created' } });
    expect(audited.length).toBeGreaterThan(0);
    expect(audited.map((a) => JSON.stringify(a.metadata)).join()).not.toContain(key);
    await founder.agent
      .post('/api/v1/api-keys')
      .send({ name: 'x', actsAsUserId: founder.id, access: ['leads:read'] })
      .expect(400);
  });

  it('needs a valid key; a staff session is not one, and a key opens nothing else', async () => {
    await request(server(app)).get('/api/v1/external/me').expect(401);
    await call('get', '/me', 'crmk_wrong').expect(401);
    await founder.agent.get('/api/v1/external/me').expect(401);
    await founder.agent.post('/api/v1/external/leads').send({ name: 'x' }).expect(401);
    for (const path of ['/users', '/inbox/conversations', '/lead-register/export', '/api-keys'])
      await request(server(app))
        .get(`/api/v1${path}`)
        .set('Authorization', `Bearer ${key}`)
        .expect(401);
    const me = await request(server(app))
      .get('/api/v1/external/me')
      .set('X-API-Key', key)
      .expect(200);
    expect(me.body).toEqual({ name: 'Assistant', actsAs: 'ext.assistant', access: ALL });
  });

  it('does only what it was given', async () => {
    const readOnly = (await makeKey(manager.id, ['leads:read'])).key;
    await call('get', '/leads', readOnly).expect(200);
    await call('post', '/leads', readOnly).send({ name: 'x', mobile: '+971501' }).expect(403);
    await call('get', '/chats', readOnly).expect(403);
    await call('post', `/chats/${chatId}/messages`, readOnly)
      .send({ body: 'x', clientId: randomUUID() })
      .expect(403);
  });

  it('does only what its person may, and stops when they leave or it is revoked', async () => {
    const other = await staff('ext.other@demo.test', 'staff');
    const made = await makeKey(other.id, ALL);
    // Another consultant's chat does not exist for them.
    await call('get', `/chats/${chatId}`, made.key).expect(404);
    await call('post', `/chats/${chatId}/messages`, made.key)
      .send({ body: 'x', clientId: randomUUID() })
      .expect(404);
    await db.user.update({ where: { id: other.id }, data: { status: 'suspended' } });
    await call('get', '/me', made.key).expect(401);
    await db.user.update({ where: { id: other.id }, data: { status: 'active' } });
    await call('get', '/me', made.key).expect(200);
    await founder.agent.delete(`/api/v1/api-keys/${made.id}`).expect(204);
    await call('get', '/me', made.key).expect(401);
    await founder.agent.delete(`/api/v1/api-keys/${made.id}`).expect(404);
  });
});

describe('leads', () => {
  it('adds, lists and changes a lead, audited with the key', async () => {
    const status = await founder.agent
      .post('/api/v1/inbox/client-statuses')
      .send({ name: 'Qualified', color: 'green', closed: false })
      .expect(201);
    statusId = (status.body as { id: string }).id;
    const opts = await call('get', '/leads/options').expect(200);
    const { statuses, consultants } = opts.body as {
      statuses: { id: string; name: string }[];
      consultants: { id: string }[];
    };
    expect(consultants.map((c) => c.id)).toContain(consultant.id);
    expect(statuses.map((x) => x.id)).toContain(statusId);
    const created = await call('post', '/leads')
      .send({ name: 'Omar Aziz', mobile: '+971 50 333 9722', consultantId: consultant.id })
      .expect(201);
    const lead = created.body as RegisterLeadView;
    expect(lead).toMatchObject({ name: 'Omar Aziz', consultant: { id: consultant.id } });
    // The same person twice is refused, not doubled.
    await call('post', '/leads').send({ name: 'Omar', mobile: '+971503339722' }).expect(409);
    const changed = await call('patch', `/leads/${lead.id}`)
      .send({ interest: 'Restaurant', statusId })
      .expect(200);
    expect(changed.body).toMatchObject({ interest: 'Restaurant', status: { id: statusId } });
    const list = await call('get', '/leads?name=Omar%20Aziz').expect(200);
    expect((list.body as { rows: RegisterLeadView[] }).rows.map((r) => r.id)).toEqual([lead.id]);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'lead.created', entityId: lead.id },
    });
    expect(audit.actorId).toBe(manager.id);
    expect(audit.metadata).toHaveProperty('apiKeyId');
  });
});

describe('chats and messages', () => {
  it('reads chats without marking them read', async () => {
    const list = await call('get', `/chats?search=${CUSTOMER}`).expect(200);
    const { rows, nextCursor } = list.body as {
      rows: ConversationSummary[];
      nextCursor: string | null;
    };
    expect(rows.map((r) => r.id)).toEqual([chatId]);
    expect(nextCursor).toBeNull();
    const page = await call('get', `/chats/${chatId}/messages`).expect(200);
    expect((page.body as MessagePage).messages[0]?.content).toEqual({
      kind: 'text',
      body: 'Is the cafe still for sale?',
    });
    const row = await db.conversation.findUniqueOrThrow({ where: { id: chatId } });
    expect(row.unreadCount).toBe(1);
  });

  it('sends a message once, however often it is retried', async () => {
    const before = sent.length;
    const body = { body: 'Yes, it is.', clientId: randomUUID() };
    const first = await call('post', `/chats/${chatId}/messages`).send(body).expect(201);
    expect((first.body as MessageView).status).toBe('sent');
    await call('post', `/chats/${chatId}/messages`).send(body).expect(201);
    expect(sent.length).toBe(before + 1);
    expect(sent.at(-1)).toMatchObject({ to: CUSTOMER, type: 'text' });
    // The chat stays with the consultant who has it.
    const row = await db.conversation.findUniqueOrThrow({ where: { id: chatId } });
    expect(row.assigneeId).toBe(consultant.id);
  });

  it('opens a chat by number and sends an approved template there', async () => {
    const started = await call('post', '/chats')
      .send({ phone: '+971503339723', name: 'New Person', channelId: accountId })
      .expect(201);
    const { conversationId } = started.body as { conversationId: string };
    const list = await call('get', `/chats/${conversationId}/templates`).expect(200);
    const template = (list.body as TemplateList).templates[0];
    expect(template).toMatchObject({ name: 'follow_up', sendable: true });
    await call('post', `/chats/${conversationId}/template`)
      .send({ clientId: randomUUID(), templateId: template?.id })
      .expect(400);
    await call('post', `/chats/${conversationId}/template`)
      .send({ clientId: randomUUID(), templateId: template?.id, body: { first_name: 'Ali' } })
      .expect(201);
    expect(sent.at(-1)).toMatchObject({ to: '971503339723', type: 'template' });
  });
});
