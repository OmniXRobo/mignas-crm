import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import { processWebhookInbox, signMetaPayload } from '@flydesk/inbox';
import type {
  ColleagueOption,
  LeadTransferEventView,
  MyLeadView,
  MyWhatsAppView,
  NoticeList,
  TaskCounts,
  TaskView,
  TeamWhatsAppRow,
} from '@flydesk/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * The consultant workspace (ADR 0062) over real HTTP: a consultant connects their own WhatsApp
 * Business app number (Embedded Signup against a stand-in for graph.facebook.com), hands chats
 * and leads to colleagues, keeps follow-ups and tasks, and cannot reach the admin screens.
 */
const PASSWORD = 'a long enough password 1';
// The Meta app is one per organization and the test database is shared: same keys as the others.
const APP_ID = '1234567890123';
const APP_SECRET = 'abcdef0123456789abcdef0123456789';
const CONFIG_ID = '998877665562';
const MAIN_TOKEN = 'EAAG-main-system-user-token-000062';
const BIZ_TOKEN = 'EAAG-business-token-from-signup-62';
const GOOD_CODE = 'signup-code-good-0000000062';
const MAIN_WABA = '500600700862';
const MAIN_PHONE = '100200300462';
const PHONE_WABA = '500600700863';
const PHONE_ID = '100200300463';

let app: INestApplication;
let db: PrismaClient;
let graph: Server;
let founder: Agent;
let nadia: Agent;
let omar: Agent;
let lead: Agent;
let nadiaId = '';
let omarId = '';
let leaderId = '';
let founderId = '';
const syncs: Record<string, unknown>[] = [];

function startGraph(): Promise<string> {
  graph = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? '', 'http://graph');
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      if (url.pathname === '/v25.0/oauth/access_token') {
        const ok =
          url.searchParams.get('client_id') === APP_ID &&
          url.searchParams.get('client_secret') === APP_SECRET &&
          url.searchParams.get('code') === GOOD_CODE;
        if (ok) send(200, { access_token: BIZ_TOKEN, token_type: 'bearer' });
        else send(400, { error: { message: 'Invalid verification code format.', code: 100 } });
        return;
      }
      const token = (req.headers.authorization ?? '').replace('Bearer ', '');
      if (![MAIN_TOKEN, BIZ_TOKEN].includes(token)) {
        send(401, { error: { message: 'Invalid OAuth access token', code: 190 } });
        return;
      }
      const path = url.pathname;
      if (req.method === 'GET' && path === `/v25.0/${PHONE_ID}`) {
        send(200, {
          id: PHONE_ID,
          display_phone_number: '+971 50 000 0463',
          verified_name: 'Demo Travel',
          is_on_biz_app: true,
          platform_type: 'CLOUD_API',
        });
        return;
      }
      if (req.method === 'GET' && path === `/v25.0/${MAIN_PHONE}`) {
        send(200, { id: MAIN_PHONE, display_phone_number: '+971 4 555 0462' });
        return;
      }
      if (path.endsWith('/subscribed_apps')) {
        send(
          200,
          req.method === 'POST'
            ? { success: true }
            : { data: [{ whatsapp_business_api_data: { id: APP_ID, name: 'FlyDesk' } }] },
        );
        return;
      }
      if (req.method === 'POST' && path === `/v25.0/${PHONE_ID}/smb_app_data`) {
        syncs.push(JSON.parse(raw) as Record<string, unknown>);
        send(200, { messaging_product: 'whatsapp', request_id: `req-${String(syncs.length)}` });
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

async function staff(
  email: string,
  roleKey: string,
  departmentKey?: string,
): Promise<{ agent: Agent; id: string }> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  const dept = departmentKey
    ? await db.department.findFirstOrThrow({ where: { key: departmentKey } })
    : null;
  const user = await db.user.upsert({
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
  return { agent: (await signInAndEnroll(app, email, PASSWORD)).agent, id: user.id };
}

const meta = () => request(app.getHttpServer() as never);
let ts = 1_795_000_000;

/** One inbound message on the main number, filed as the worker would. */
async function inbound(from: string, name: string, wamid: string): Promise<string> {
  ts += 60;
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: MAIN_WABA,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '97145550462', phone_number_id: MAIN_PHONE },
              contacts: [{ profile: { name }, wa_id: from }],
              messages: [
                { from, id: wamid, timestamp: String(ts), type: 'text', text: { body: 'Hi' } },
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
  const rows = await db.webhookInbox.findMany({ where: { processedAt: null } });
  for (const r of rows) await processWebhookInbox(db, r.id);
  const msg = await db.message.findFirstOrThrow({ where: { externalId: wamid } });
  return msg.conversationId;
}

beforeAll(async () => {
  applyTestEnv({ META_GRAPH_BASE_URL: await startGraph(), WEBHOOK_BASE_URL: undefined });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  const f = await staff('ws.founder@demo.test', 'founder');
  founder = f.agent;
  founderId = f.id;
  const n = await staff('ws.nadia@demo.test', 'staff', 'sales');
  nadia = n.agent;
  nadiaId = n.id;
  const o = await staff('ws.omar@demo.test', 'staff', 'sales');
  omar = o.agent;
  omarId = o.id;
  const l = await staff('ws.leader@demo.test', 'team_leader', 'sales');
  lead = l.agent;
  leaderId = l.id;
  await founder
    .put('/api/v1/whatsapp/app')
    .send({ appId: APP_ID, appSecret: APP_SECRET, signupConfigId: '' })
    .expect(204);
  await founder
    .post('/api/v1/whatsapp/accounts')
    .send({
      name: 'Main number 62',
      wabaId: MAIN_WABA,
      phoneNumberId: MAIN_PHONE,
      accessToken: MAIN_TOKEN,
      departmentKey: 'sales',
    })
    .expect(201);
});

afterAll(async () => {
  // Leave the shared Meta app as other test files expect it.
  await founder.put('/api/v1/whatsapp/app').send({ appId: APP_ID, signupConfigId: '' }).expect(204);
  await db.$disconnect();
  await app.close();
  await new Promise((r) => graph.close(r));
});

describe('a consultant never reaches the admin screens', () => {
  it.each([
    '/api/v1/lead-automation/options',
    '/api/v1/users',
    '/api/v1/roles',
    '/api/v1/whatsapp/setup',
    '/api/v1/whatsapp/team',
  ])('refuses %s', async (path) => {
    await nadia.get(path).expect(403);
  });

  it('lets a team leader see the team view', async () => {
    await lead.get('/api/v1/whatsapp/team').expect(200);
  });
});

describe('My WhatsApp', () => {
  const connect = (a: Agent) =>
    a.post('/api/v1/whatsapp/mine/connect').send({
      code: GOOD_CODE,
      wabaId: PHONE_WABA,
      phoneNumberId: PHONE_ID,
    });

  it('says it is not set up until an administrator saves the Meta configuration', async () => {
    const view = (await nadia.get('/api/v1/whatsapp/mine').expect(200)).body as MyWhatsAppView;
    expect(view.signup).toBeNull();
    expect(view.numbers).toEqual([]);
    const res = await connect(nadia).expect(503);
    expect(JSON.stringify(res.body)).toMatch(/not set up yet/);
  });

  it('connects the consultant’s own number with no ids or tokens to type', async () => {
    await founder
      .put('/api/v1/whatsapp/app')
      .send({ appId: APP_ID, signupConfigId: CONFIG_ID })
      .expect(204);
    const before = (await nadia.get('/api/v1/whatsapp/mine').expect(200)).body as MyWhatsAppView;
    expect(before.signup).toEqual({ appId: APP_ID, configId: CONFIG_ID, graphVersion: 'v25.0' });

    const res = await connect(nadia).expect(201);
    expect((res.body as { check: { ok: boolean } }).check.ok).toBe(true);
    const account = await db.channelAccount.findUniqueOrThrow({
      where: { phoneNumberId: PHONE_ID },
    });
    expect(account).toMatchObject({ onBusinessApp: true, ownerUserId: nadiaId });
    expect(account.name).toBe('ws.nadia WhatsApp');
    expect(syncs.map((s) => s.sync_type)).toEqual(['smb_app_state_sync', 'history']);

    const view = (await nadia.get('/api/v1/whatsapp/mine').expect(200)).body as MyWhatsAppView;
    expect(view.numbers).toHaveLength(1);
    expect(view.numbers[0]).toMatchObject({
      id: account.id,
      displayPhone: '+971 50 000 0463',
      status: 'synchronizing',
      contactsSynced: true,
    });
    expect(view.mainNumbers.map((m) => m.name)).toContain('Main number 62');

    const audit = await db.auditLog.findFirst({
      where: { entityId: account.id, action: 'integration.business_app_self_linked' },
    });
    expect(audit?.actorId).toBe(nadiaId);
  });

  it('never gives the hidden Founder a number', async () => {
    await connect(founder).expect(403);
  });

  it('keeps a number with the colleague who connected it', async () => {
    const res = await connect(omar).expect(409);
    expect(JSON.stringify(res.body)).toMatch(/connected to a colleague/);
    const account = await db.channelAccount.findUniqueOrThrow({
      where: { phoneNumberId: PHONE_ID },
    });
    expect(account.ownerUserId).toBe(nadiaId);
    await omar.post(`/api/v1/whatsapp/mine/${account.id}/check`).expect(404);
  });

  it('checks the connection and records when', async () => {
    const account = await db.channelAccount.findUniqueOrThrow({
      where: { phoneNumberId: PHONE_ID },
    });
    const res = await nadia.post(`/api/v1/whatsapp/mine/${account.id}/check`).expect(200);
    expect((res.body as { check: { ok: boolean } }).check.ok).toBe(true);
    const fresh = await db.channelAccount.findUniqueOrThrow({ where: { id: account.id } });
    expect(fresh.lastCheckOk).toBe(true);
    expect(fresh.lastCheckAt).not.toBeNull();
  });

  it('shows managers every consultant’s number', async () => {
    const rows = (await lead.get('/api/v1/whatsapp/team').expect(200)).body as TeamWhatsAppRow[];
    const row = rows.find((r) => r.displayPhone === '+971 50 000 0463');
    expect(row?.owner).toEqual({ id: nadiaId, name: 'ws.nadia' });
  });
});

describe('Assign to colleague: chats', () => {
  let chatId = '';

  it('lists colleagues without the hidden Founder or oneself', async () => {
    const list = (await nadia.get('/api/v1/workspace/colleagues').expect(200))
      .body as ColleagueOption[];
    const ids = list.map((c) => c.id);
    expect(ids).toContain(omarId);
    expect(ids).toContain(leaderId);
    expect(ids).not.toContain(nadiaId);
    expect(ids).not.toContain(founderId);
  });

  it('hands a chat the consultant holds to a colleague, with a note and a notice', async () => {
    chatId = await inbound('971501116201', 'Layla Hassan', 'wamid.WS-IN-1');
    await lead
      .post(`/api/v1/inbox/conversations/${chatId}/assign`)
      .send({ assigneeId: nadiaId })
      .expect((r) => {
        expect([200, 201, 204]).toContain(r.status);
      });
    // Someone else's chat cannot be handed over by a consultant.
    await omar
      .post(`/api/v1/workspace/conversations/${chatId}/transfer`)
      .send({ toUserId: omarId })
      .expect((r) => {
        expect([403, 404]).toContain(r.status);
      });
    // Nor to the Founder.
    await nadia
      .post(`/api/v1/workspace/conversations/${chatId}/transfer`)
      .send({ toUserId: founderId })
      .expect(400);

    await nadia
      .post(`/api/v1/workspace/conversations/${chatId}/transfer`)
      .send({ toUserId: omarId, note: 'Wants a Schengen visa quote' })
      .expect(200);
    const chat = await db.conversation.findUniqueOrThrow({ where: { id: chatId } });
    expect(chat.assigneeId).toBe(omarId);
    const event = await db.conversationAssignment.findFirst({
      where: { conversationId: chatId, method: 'transfer' },
    });
    expect(event).toMatchObject({ fromUserId: nadiaId, toUserId: omarId, byUserId: nadiaId });

    const notices = (await omar.get('/api/v1/workspace/notices').expect(200)).body as NoticeList;
    expect(notices.unread).toBeGreaterThanOrEqual(1);
    const n = notices.notices.find((x) => x.kind === 'chat_transferred');
    expect(n?.url).toBe(`/inbox?c=${chatId}`);
    expect(n?.body).toMatch(/Schengen/);
    await omar.post('/api/v1/workspace/notices/read').send({ id: null }).expect(204);
    expect(
      ((await omar.get('/api/v1/workspace/notices').expect(200)).body as NoticeList).unread,
    ).toBe(0);

    const audit = await db.auditLog.findFirst({
      where: { entityId: chatId, action: 'conversation.transferred' },
    });
    expect(audit?.actorId).toBe(nadiaId);
    // Nadia no longer holds it.
    await nadia
      .post(`/api/v1/workspace/conversations/${chatId}/transfer`)
      .send({ toUserId: leaderId })
      .expect((r) => {
        expect([403, 404]).toContain(r.status);
      });
  });
});

describe('My Leads', () => {
  let leadId = '';

  it('lists only the leads given to me, and hands one over with its history', async () => {
    const org = await db.organization.findFirstOrThrow();
    const row = await db.leadIntake.create({
      data: {
        organizationId: org.id,
        source: 'manual',
        sourceRef: `ws-${String(Date.now())}`,
        status: 'assigned',
        assigneeId: nadiaId,
        assignedAt: new Date(),
        method: 'manual_override',
      },
    });
    leadId = row.id;
    const mine = (await nadia.get('/api/v1/workspace/leads?filter=all').expect(200)).body as {
      rows: MyLeadView[];
    };
    expect(mine.rows.map((r) => r.id)).toContain(leadId);
    const theirs = (await omar.get('/api/v1/workspace/leads?filter=all').expect(200)).body as {
      rows: MyLeadView[];
    };
    expect(theirs.rows.map((r) => r.id)).not.toContain(leadId);
    await omar.get(`/api/v1/workspace/leads/${leadId}/history`).expect(404);

    await nadia
      .post(`/api/v1/workspace/leads/${leadId}/transfer`)
      .send({ toUserId: omarId, note: 'Speaks Arabic' })
      .expect(200);
    const fresh = await db.leadIntake.findUniqueOrThrow({ where: { id: leadId } });
    expect(fresh).toMatchObject({ assigneeId: omarId, method: 'transfer' });
    const history = (await omar.get(`/api/v1/workspace/leads/${leadId}/history`).expect(200))
      .body as LeadTransferEventView[];
    expect(history[0]).toMatchObject({
      from: 'ws.nadia',
      to: 'ws.omar',
      by: 'ws.nadia',
      method: 'transfer',
    });
    const notices = (await omar.get('/api/v1/workspace/notices').expect(200)).body as NoticeList;
    expect(notices.notices.some((x) => x.kind === 'lead_transferred')).toBe(true);
  });
});

describe('follow-ups and tasks', () => {
  let taskId = '';

  it('keeps a consultant’s own follow-ups, with counts', async () => {
    const due = new Date(Date.now() - 60_000).toISOString();
    const res = await nadia
      .post('/api/v1/workspace/tasks')
      .send({ kind: 'follow_up', title: 'Call Layla back', notes: 'About the visa', dueAt: due })
      .expect(201);
    const task = res.body as TaskView;
    taskId = task.id;
    expect(task).toMatchObject({ assignee: { id: nadiaId }, overdue: true, status: 'open' });
    const counts = (await nadia.get('/api/v1/workspace/tasks/counts').expect(200))
      .body as TaskCounts;
    expect(counts.overdue).toBeGreaterThanOrEqual(1);
  });

  it('does not let a consultant give work to someone else or touch a colleague’s', async () => {
    await nadia
      .post('/api/v1/workspace/tasks')
      .send({ kind: 'task', title: 'For Omar', assigneeId: omarId })
      .expect(403);
    await omar
      .patch(`/api/v1/workspace/tasks/${taskId}`)
      .send({ status: 'done', version: 1 })
      .expect(404);
    const list = (await omar.get('/api/v1/workspace/tasks?view=open').expect(200)).body as {
      rows: TaskView[];
    };
    expect(list.rows.map((r) => r.id)).not.toContain(taskId);
  });

  it('lets the team leader see the department’s work', async () => {
    const list = (
      await lead.get(`/api/v1/workspace/tasks?view=overdue&assigneeId=${nadiaId}`).expect(200)
    ).body as { rows: TaskView[] };
    expect(list.rows.map((r) => r.id)).toContain(taskId);
  });

  it('marking done changes only the status', async () => {
    const res = await nadia
      .patch(`/api/v1/workspace/tasks/${taskId}`)
      .send({ status: 'done', version: 1 })
      .expect(200);
    expect(res.body as TaskView).toMatchObject({
      status: 'done',
      notes: 'About the visa',
      title: 'Call Layla back',
      assignee: { id: nadiaId },
    });
    expect((res.body as TaskView).dueAt).not.toBeNull();
    // A stale version is refused.
    await nadia
      .patch(`/api/v1/workspace/tasks/${taskId}`)
      .send({ status: 'open', version: 1 })
      .expect(409);
    await nadia.delete(`/api/v1/workspace/tasks/${taskId}`).expect(204);
    const gone = await db.staffTask.findUniqueOrThrow({ where: { id: taskId } });
    expect(gone.deletedAt).not.toBeNull();
  });
});
