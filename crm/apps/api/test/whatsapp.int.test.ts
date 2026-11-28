import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import { signMetaPayload } from '@flydesk/inbox';
import type { ChannelCheck, WhatsAppSetupView } from '@flydesk/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * WhatsApp connection over real HTTP, with a stand-in for graph.facebook.com that behaves as the
 * docs describe (docs/integrations/meta-whatsapp.md).
 */
const PASSWORD = 'a long enough password 1';
const APP_ID = '1234567890123';
const APP_SECRET = 'abcdef0123456789abcdef0123456789';
const GOOD_TOKEN = 'EAAG-good-system-user-token-000000';

let app: INestApplication;
let db: PrismaClient;
let graph: Server;
let founder: Agent;
let hr: Agent;
const graphCalls: string[] = [];
const subscribed = new Set<string>();

function startGraph(): Promise<string> {
  graph = createServer((req, res) => {
    const auth = req.headers.authorization;
    graphCalls.push(`${req.method ?? ''} ${req.url ?? ''}`);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    if (auth !== `Bearer ${GOOD_TOKEN}`) {
      send(401, { error: { message: 'Invalid OAuth access token', code: 190 } });
      return;
    }
    const url = req.url ?? '';
    if (req.method === 'GET' && url === '/v25.0/100200300400') {
      send(200, {
        id: '100200300400',
        display_phone_number: '+971 4 555 0100',
        verified_name: 'OmniX Global Ai LLC',
        quality_rating: 'GREEN',
      });
      return;
    }
    if (url === '/v25.0/500600700800/subscribed_apps') {
      if (req.method === 'POST') {
        subscribed.add(APP_ID);
        send(200, { success: true });
        return;
      }
      send(200, {
        data: [
          { whatsapp_business_api_data: { id: '999', name: 'Respond.io' } },
          ...[...subscribed].map((id) => ({ whatsapp_business_api_data: { id, name: 'FlyDesk' } })),
        ],
      });
      return;
    }
    send(404, { error: { message: 'Unknown path', code: 100 } });
  });
  return new Promise((resolve) => {
    graph.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${String((graph.address() as AddressInfo).port)}`);
    });
  });
}

async function staff(email: string, roleKey: string): Promise<Agent> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  await db.user.upsert({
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
  return (await signInAndEnroll(app, email, PASSWORD)).agent;
}

beforeAll(async () => {
  applyTestEnv({ META_GRAPH_BASE_URL: await startGraph(), WEBHOOK_BASE_URL: undefined });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  // Other test files share this database and may have saved the app already.
  await db.metaApp.deleteMany();
  founder = await staff('wa.founder@demo.test', 'founder');
  hr = await staff('wa.hr@demo.test', 'team_leader');
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
  await new Promise((r) => graph.close(r));
});

const meta = () => request(app.getHttpServer() as never);

describe('before anything is connected', () => {
  it('refuses webhooks and callback checks', async () => {
    await meta()
      .get('/api/v1/webhooks/meta')
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'x', 'hub.challenge': '1' })
      .expect(403);
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
    await meta()
      .post('/api/v1/webhooks/meta')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signMetaPayload(body, APP_SECRET))
      .send(body)
      .expect(503);
  });
});

describe('connection screen', () => {
  let verifyToken = '';

  it('is for the Founder only', async () => {
    await hr.get('/api/v1/whatsapp/setup').expect(403);
    await hr.put('/api/v1/whatsapp/app').send({ appId: APP_ID, appSecret: APP_SECRET }).expect(403);
  });

  it('saves the app keys and shows what to paste into Meta', async () => {
    await founder.put('/api/v1/whatsapp/app').send({ appId: APP_ID }).expect(400);
    await founder
      .put('/api/v1/whatsapp/app')
      .send({ appId: APP_ID, appSecret: APP_SECRET })
      .expect(204);
    const view = (await founder.get('/api/v1/whatsapp/setup').expect(200))
      .body as WhatsAppSetupView;
    expect(view.app).toEqual({ appId: APP_ID, secretSet: true, signupConfigId: null });
    expect(view.callbackUrl).toBe('http://crm.demo.test/api/v1/webhooks/meta');
    expect(view.verifyToken).toMatch(/^[\w-]{24,}$/);
    verifyToken = view.verifyToken ?? '';
    expect(JSON.stringify(view)).not.toContain(APP_SECRET);
    const row = await db.metaApp.findFirstOrThrow();
    expect(Buffer.from(row.appSecretEnc).toString('utf8')).not.toContain(APP_SECRET);
  });

  it('answers Meta’s callback check only with our verify token', async () => {
    const ok = await meta()
      .get('/api/v1/webhooks/meta')
      .query({
        'hub.mode': 'subscribe',
        'hub.verify_token': verifyToken,
        'hub.challenge': '8675309',
      })
      .expect(200);
    expect(ok.text).toBe('8675309');
    await meta()
      .get('/api/v1/webhooks/meta')
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '1' })
      .expect(403);
  });

  it('a wrong token is reported plainly', async () => {
    const res = await founder
      .post('/api/v1/whatsapp/accounts')
      .send({
        name: 'Main number',
        wabaId: '500600700800',
        phoneNumberId: '100200300400',
        accessToken: 'EAAG-wrong-token-00000000000',
        departmentKey: 'sales',
      })
      .expect(201);
    const { check } = res.body as { id: string; check: ChannelCheck };
    expect(check.ok).toBe(false);
    expect(check.steps[0]).toEqual({
      key: 'token',
      ok: false,
      detail: 'Invalid OAuth access token',
    });
  });

  it('with the right token it checks the number and subscribes next to Respond.io', async () => {
    const view = (await founder.get('/api/v1/whatsapp/setup').expect(200))
      .body as WhatsAppSetupView;
    const id = view.accounts.find((a) => a.phoneNumberId === '100200300400')?.id ?? '';
    const res = await founder
      .put(`/api/v1/whatsapp/accounts/${id}`)
      .send({
        name: 'Main number',
        wabaId: '500600700800',
        phoneNumberId: '100200300400',
        accessToken: GOOD_TOKEN,
        departmentKey: 'sales',
      })
      .expect(200);
    const { check } = res.body as { check: ChannelCheck };
    expect(check).toEqual({
      ok: true,
      steps: [
        { key: 'token', ok: true, detail: 'Meta accepted the access token.' },
        { key: 'number', ok: true, detail: '+971 4 555 0100 · OmniX Global Ai LLC' },
        { key: 'subscription', ok: true, detail: 'The CRM now receives this number’s messages.' },
      ],
    });
    expect(graphCalls).toContain('POST /v25.0/500600700800/subscribed_apps');
    const after = (await founder.get('/api/v1/whatsapp/setup').expect(200))
      .body as WhatsAppSetupView;
    expect(after.accounts.find((a) => a.phoneNumberId === '100200300400')).toMatchObject({
      displayPhone: '+971 4 555 0100',
      department: { key: 'sales' },
      tokenSet: true,
      enabled: true,
    });
    expect(JSON.stringify(after)).not.toContain(GOOD_TOKEN);
  });

  it('refuses a number that is already connected', async () => {
    await founder
      .post('/api/v1/whatsapp/accounts')
      .send({
        name: 'Copy',
        wabaId: '500600700800',
        phoneNumberId: '100200300400',
        accessToken: GOOD_TOKEN,
      })
      .expect(400);
  });
});

describe('webhooks', () => {
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '500600700800',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '97145550100', phone_number_id: '100200300400' },
              contacts: [{ profile: { name: 'Ravi' }, wa_id: '971501234567', user_id: 'AE.1234' }],
              messages: [
                {
                  from: '971501234567',
                  from_user_id: 'AE.1234',
                  id: 'wamid.ABC',
                  timestamp: '1790000000',
                  type: 'text',
                  text: { body: 'Hello, I need a UK visa' },
                },
              ],
            },
          },
        ],
      },
    ],
  });

  it('rejects an unsigned or wrongly signed webhook', async () => {
    await meta()
      .post('/api/v1/webhooks/meta')
      .set('Content-Type', 'application/json')
      .send(payload)
      .expect(401);
    await meta()
      .post('/api/v1/webhooks/meta')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signMetaPayload(payload, 'not-the-secret'))
      .send(payload)
      .expect(401);
    // Re-serialised JSON would not match; only the exact bytes count.
    await meta()
      .post('/api/v1/webhooks/meta')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signMetaPayload(payload, APP_SECRET))
      .send(JSON.stringify(JSON.parse(payload), null, 2))
      .expect(401);
  });

  it('stores a signed webhook and queues it, without an Origin header or cookies', async () => {
    const before = await db.webhookInbox.count();
    await meta()
      .post('/api/v1/webhooks/meta')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signMetaPayload(payload, APP_SECRET))
      .send(payload)
      .expect(200);
    expect(await db.webhookInbox.count()).toBe(before + 1);
    const row = await db.webhookInbox.findFirstOrThrow({ orderBy: { receivedAt: 'desc' } });
    expect(row.provider).toBe('meta');
    expect(row.processedAt).toBeNull();
    const event = await db.outboxEvent.findFirstOrThrow({
      where: { topic: 'webhook.meta' },
      orderBy: { createdAt: 'desc' },
    });
    expect(event.payload).toEqual({ inboxId: row.id });
  });

  it('accepts payloads larger than the normal 1 MB limit', async () => {
    const big = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [],
      padding: 'x'.repeat(2 * 1024 * 1024),
    });
    await meta()
      .post('/api/v1/webhooks/meta')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signMetaPayload(big, APP_SECRET))
      .send(big)
      .expect(200);
  });

  it('the connection steps are in the audit log, without secrets', async () => {
    const rows = await db.auditLog.findMany({
      where: { action: { startsWith: 'integration.' } },
      select: { action: true, metadata: true },
    });
    const actions = rows.map((r) => r.action);
    for (const a of [
      'integration.meta_app_saved',
      'integration.whatsapp_number_added',
      'integration.whatsapp_number_updated',
      'integration.whatsapp_checked',
    ])
      expect(actions).toContain(a);
    const text = JSON.stringify(rows);
    expect(text).not.toContain(APP_SECRET);
    expect(text).not.toContain(GOOD_TOKEN);
  });
});
