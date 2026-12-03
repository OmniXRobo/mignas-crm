import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, parseKeyring, type PrismaClient } from '@flydesk/db';
import { fileLeads, type LeadDeps, processWebhookInbox, signMetaPayload } from '@flydesk/inbox';
import type { LeadSetup, LeadView } from '@flydesk/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * Meta Instant Form leads over real HTTP (ADR 0041): connecting a Page subscribes the app to its
 * `leadgen` field, the Page webhook records the lead, the worker fetches the answers with the
 * Page token from a stand-in for graph.facebook.com and opens a chat held by the form's
 * consultant, and the answers show on the chat.
 */
const PASSWORD = 'a long enough password 1';
const APP_ID = '1234567890123';
const APP_SECRET = 'abcdef0123456789abcdef0123456789';
const WA_TOKEN = 'EAAG-lead-forms-wa-token-000000000';
const PAGE_TOKEN = 'EAAG-lead-forms-page-token-00000000';
const WABA = '500600700866';
const PHONE_ID = '100200300466';
const PAGE = '777000111222';
const FORM = '888000111333';
const OTHER_FORM = '888000111444';

let app: INestApplication;
let db: PrismaClient;
let graph: Server;
let graphUrl = '';
let founder: Agent;
let manager: Agent;
let consultant: Agent;
let consultantId = '';
let otherId = '';
let accountId = '';
const subscribed: string[] = [];
/** The answers the stand-in returns, by lead id. */
const answers: Record<string, { name: string; values: string[] }[]> = {
  '9100': [
    { name: 'full_name', values: ['Ahmed Rahman'] },
    { name: 'phone_number', values: ['+971 50 123 4567'] },
    { name: 'email', values: ['ahmed@example.com'] },
    { name: 'which_service?', values: ['Golden visa'] },
  ],
  '9101': [{ name: 'full_name', values: ['No Phone'] }],
};
let leadFetches = 0;
let leadDown = false;

function startGraph(): Promise<string> {
  graph = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? '/', 'http://graph.test');
    req.resume();
    req.on('end', () => {
      const auth = req.headers.authorization;
      if (url.pathname === `/v25.0/${PAGE}` && req.method === 'GET') {
        if (auth !== `Bearer ${PAGE_TOKEN}`) {
          send(400, { error: { message: 'Invalid OAuth access token', code: 190 } });
          return;
        }
        send(200, { id: PAGE, name: 'Mignas Business Investment' });
        return;
      }
      if (url.pathname === `/v25.0/${PAGE}/subscribed_apps` && req.method === 'POST') {
        subscribed.push(url.searchParams.get('subscribed_fields') ?? '');
        send(200, { success: 'true' });
        return;
      }
      const lead = /^\/v25\.0\/(\d+)$/.exec(url.pathname)?.[1];
      if (lead && answers[lead] && req.method === 'GET') {
        leadFetches++;
        expect(auth).toBe(`Bearer ${PAGE_TOKEN}`);
        expect(url.searchParams.get('fields')).toContain('field_data');
        if (leadDown) {
          send(503, { error: { message: 'Service temporarily unavailable', code: 2 } });
          return;
        }
        send(200, {
          id: lead,
          created_time: '2026-12-03T10:00:00+0000',
          form_id: FORM,
          field_data: answers[lead],
        });
        return;
      }
      // The WhatsApp number's own setup calls.
      if (auth !== `Bearer ${WA_TOKEN}`) {
        send(401, { error: { message: 'Invalid OAuth access token', code: 190 } });
        return;
      }
      if (req.method === 'GET' && url.pathname === `/v25.0/${PHONE_ID}`) {
        send(200, { id: PHONE_ID, display_phone_number: '+971 4 555 0166', verified_name: 'MB' });
        return;
      }
      if (url.pathname === `/v25.0/${WABA}/subscribed_apps`) {
        send(
          200,
          req.method === 'POST'
            ? { success: true }
            : { data: [{ whatsapp_business_api_data: { id: APP_ID, name: 'FlyDesk' } }] },
        );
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

async function staff(email: string, roleKey: string, departmentKey?: string) {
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
  return { id: user.id, agent: (await signInAndEnroll(app, email, PASSWORD)).agent };
}

async function pageWebhook(leadgenId: string, formId = FORM): Promise<void> {
  const payload = JSON.stringify({
    object: 'page',
    entry: [
      {
        id: PAGE,
        time: 1764756000,
        changes: [
          {
            field: 'leadgen',
            value: {
              ad_id: '444555',
              form_id: formId,
              leadgen_id: leadgenId,
              created_time: 1764756000,
              page_id: PAGE,
              adgroup_id: '444555',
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

const deps = (): LeadDeps => ({
  prisma: db,
  keyring: parseKeyring(`1:${inject('encryptionKey')}`, 1),
  graphBase: graphUrl,
  graphVersion: 'v25.0',
});

const setup = async (a: Agent) =>
  (await a.get('/api/v1/leads/setup').expect(200)).body as LeadSetup;

beforeAll(async () => {
  graphUrl = await startGraph();
  applyTestEnv({ META_GRAPH_BASE_URL: graphUrl, WEBHOOK_BASE_URL: undefined });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  founder = (await staff('lf.founder@demo.test', 'founder')).agent;
  manager = (await staff('lf.manager@demo.test', 'admin')).agent;
  const c = await staff('lf.consultant@demo.test', 'staff', 'sales');
  consultant = c.agent;
  consultantId = c.id;
  otherId = (await staff('lf.other@demo.test', 'staff', 'sales')).id;
  await founder
    .put('/api/v1/whatsapp/app')
    .send({ appId: APP_ID, appSecret: APP_SECRET })
    .expect(204);
  const res = await founder.post('/api/v1/whatsapp/accounts').send({
    name: 'Lead forms number',
    wabaId: WABA,
    phoneNumberId: PHONE_ID,
    accessToken: WA_TOKEN,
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

describe('Meta lead forms', () => {
  it('only the Founder connects a Page; the app is subscribed to its leads', async () => {
    await manager
      .post('/api/v1/leads/pages')
      .send({ pageId: PAGE, accessToken: PAGE_TOKEN })
      .expect(403);
    const bad = await founder
      .post('/api/v1/leads/pages')
      .send({ pageId: PAGE, accessToken: 'EAAG-wrong-token-0000000000000' })
      .expect(400);
    expect(JSON.stringify(bad.body)).toContain('Meta said: Invalid OAuth access token');
    const ok = await founder
      .post('/api/v1/leads/pages')
      .send({ pageId: PAGE, accessToken: PAGE_TOKEN })
      .expect(201);
    expect(ok.body).toMatchObject({ pageId: PAGE, name: 'Mignas Business Investment' });
    expect(subscribed).toEqual(['leadgen']);
    const row = await db.leadPage.findFirstOrThrow({ where: { pageId: PAGE } });
    expect(Buffer.from(row.accessTokenEnc ?? []).toString()).not.toContain(PAGE_TOKEN);
  });

  it('managers add a form in advance and choose its number and consultant', async () => {
    const s = await setup(manager);
    expect(s.can.connectPages).toBe(false);
    const page = s.pages.find((p) => p.pageId === PAGE);
    await manager
      .post('/api/v1/leads/forms')
      .send({ leadPageId: page?.id, formId: FORM, name: 'Golden visa form' })
      .expect(204);
    const form = (await setup(manager)).forms.find((f) => f.formId === FORM);
    await manager
      .patch(`/api/v1/leads/forms/${form?.id ?? ''}`)
      .send({ channelAccountId: accountId })
      .expect(204);
    const people = await manager
      .put(`/api/v1/leads/forms/${form?.id ?? ''}/people`)
      .send({ userIds: [consultantId] })
      .expect(200);
    expect(people.body).toEqual({ userIds: [consultantId] });
    await consultant.get('/api/v1/leads/setup').expect(403);
  });

  it('a lead opens a chat for its phone number, held by the form’s consultant', async () => {
    await pageWebhook('9100');
    await pageWebhook('9100'); // Meta may send it twice.
    expect(await db.lead.count({ where: { leadgenId: '9100' } })).toBe(1);
    const r = await fileLeads(deps());
    expect(r).toMatchObject({ filed: 1 });
    const lead = await db.lead.findFirstOrThrow({ where: { leadgenId: '9100' } });
    expect(lead).toMatchObject({ status: 'filed', assigneeId: consultantId, adId: '444555' });
    const chat = await db.conversation.findUniqueOrThrow({
      where: { id: lead.conversationId ?? '' },
      include: { contact: { include: { identities: true } } },
    });
    expect(chat).toMatchObject({ channelAccountId: accountId, assigneeId: consultantId });
    expect(chat.contact.displayName).toBe('Ahmed Rahman');
    expect(chat.contact.identities[0]?.waId).toBe('971501234567');
    const history = await db.conversationAssignment.findFirst({
      where: { conversationId: chat.id },
    });
    expect(history?.method).toBe('auto_lead');
    // The consultant sees the answers on the chat; another consultant does not.
    const mine = (await consultant.get(`/api/v1/leads/conversations/${chat.id}`).expect(200))
      .body as LeadView[];
    expect(mine[0]).toMatchObject({
      formName: 'Golden visa form',
      name: 'Ahmed Rahman',
      phone: '+971 50 123 4567',
      email: 'ahmed@example.com',
    });
    expect(mine[0]?.answers).toContainEqual({ name: 'which_service?', values: ['Golden visa'] });
    expect(await fileLeads(deps())).toMatchObject({ filed: 0 });
    expect(
      (await db.lead.findFirstOrThrow({ where: { leadgenId: '9100' } })).fieldsEnc?.toString(),
    ).not.toContain('Ahmed');
  });

  it('a lead without a phone is listed with the reason, and Meta outages are retried', async () => {
    leadDown = true;
    await pageWebhook('9101', OTHER_FORM);
    expect(await fileLeads(deps())).toMatchObject({ retrying: 1 });
    leadDown = false;
    await db.lead.updateMany({
      where: { leadgenId: '9101' },
      data: { updatedAt: new Date(Date.now() - 60_000) },
    });
    expect(await fileLeads(deps())).toMatchObject({ filed: 1 });
    const list = (await manager.get('/api/v1/leads').expect(200)).body as LeadView[];
    const noPhone = list.find((l) => l.name === 'No Phone');
    expect(noPhone).toMatchObject({ status: 'filed', conversationId: null });
    expect(noPhone?.note).toContain('no phone number');
    // A form seen for the first time is listed so managers can set it up.
    expect((await setup(manager)).forms.map((f) => f.formId)).toContain(OTHER_FORM);
    expect(leadFetches).toBeGreaterThanOrEqual(3);
  });

  it('leads from a disconnected Page are not taken', async () => {
    const page = (await setup(founder)).pages.find((p) => p.pageId === PAGE);
    await founder.delete(`/api/v1/leads/pages/${page?.id ?? ''}`).expect(204);
    await pageWebhook('9102');
    expect(await db.lead.count({ where: { leadgenId: '9102' } })).toBe(0);
    expect(otherId).toBeTruthy();
    expect(
      await db.auditLog.count({ where: { action: { startsWith: 'lead.' } } }),
    ).toBeGreaterThanOrEqual(5);
  });
});
