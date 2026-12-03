import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import { processWebhookInbox, signMetaPayload } from '@flydesk/inbox';
import type { TemplateDraft, TemplateList, TemplateView } from '@flydesk/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * Making templates in FlyDesk (ADR 0040): the request bodies sent to a stand-in for
 * graph.facebook.com are checked against Meta's documented shapes, a media header's example goes
 * through the Resumable Upload API first, Meta's decision arrives by webhook, and deleting removes
 * every language of the name.
 */
const PASSWORD = 'a long enough password 1';
const APP_ID = '1234567890123';
const APP_SECRET = 'abcdef0123456789abcdef0123456789';
const TOKEN = 'EAAG-template-builder-token-0000000';
const WABA = '500600700855';
const PHONE_ID = '100200300455';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

let app: INestApplication;
let db: PrismaClient;
let graph: Server;
let owner: Agent;
let exec: Agent;
let accountId = '';
const created: Record<string, unknown>[] = [];
const deleted: string[] = [];
const uploadSessions: URLSearchParams[] = [];
const uploadedBytes: { auth: string | undefined; offset: string | undefined; size: number }[] = [];
let nextId = 7700;
/** What the stand-in lists: everything created and not deleted. */
let metaList: Record<string, unknown>[] = [];
let refuse: string | null = null;

function startGraph(): Promise<string> {
  graph = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? '/', 'http://graph.test');
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      // The Resumable Upload API takes the token as a query parameter, then as "OAuth".
      if (req.method === 'POST' && url.pathname === `/v25.0/${APP_ID}/uploads`) {
        if (url.searchParams.get('access_token') !== TOKEN) {
          send(401, { error: { message: 'Invalid OAuth access token', code: 190 } });
          return;
        }
        uploadSessions.push(url.searchParams);
        send(200, { id: 'upload:SESSION1' });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v25.0/upload:SESSION1') {
        uploadedBytes.push({
          auth: req.headers.authorization,
          offset: req.headers.file_offset as string | undefined,
          size: raw.length,
        });
        send(200, { h: '2:c2FtcGxlLW1lZGlh' });
        return;
      }
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        send(401, { error: { message: 'Invalid OAuth access token', code: 190 } });
        return;
      }
      if (req.method === 'GET' && url.pathname === `/v25.0/${PHONE_ID}`) {
        send(200, { id: PHONE_ID, display_phone_number: '+971 4 555 0155', verified_name: 'MB' });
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
      if (url.pathname === `/v25.0/${WABA}/message_templates`) {
        if (req.method === 'GET') {
          send(200, { data: metaList, paging: { cursors: {} } });
          return;
        }
        if (req.method === 'POST') {
          if (refuse) {
            send(400, { error: { message: refuse, code: 100 } });
            return;
          }
          const body = JSON.parse(raw.toString()) as Record<string, unknown>;
          created.push(body);
          nextId += 1;
          metaList.push({ ...body, id: String(nextId), status: 'PENDING' });
          send(200, { id: String(nextId), status: 'PENDING', category: body.category });
          return;
        }
        if (req.method === 'DELETE') {
          const name = url.searchParams.get('name') ?? '';
          deleted.push(name);
          metaList = metaList.filter((t) => t.name !== name);
          send(200, { success: true });
          return;
        }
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

async function webhook(field: string, value: Record<string, unknown>): Promise<void> {
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: WABA, time: 1751247548, changes: [{ field, value }] }],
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

function submit(a: Agent, draft: Omit<TemplateDraft, 'channelAccountId'>, file?: Buffer) {
  const r = a
    .post('/api/v1/inbox/templates')
    .field('data', JSON.stringify({ channelAccountId: accountId, ...draft }));
  return file ? r.attach('file', file, { filename: 'offer.png', contentType: 'image/png' }) : r;
}

const list = async (a: Agent) =>
  (await a.get(`/api/v1/inbox/channels/${accountId}/templates`).expect(200)).body as TemplateList;

beforeAll(async () => {
  applyTestEnv({ META_GRAPH_BASE_URL: await startGraph(), WEBHOOK_BASE_URL: undefined });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  const founder = await staff('tb.founder@demo.test', 'founder');
  owner = await staff('tb.owner@demo.test', 'owner');
  exec = await staff('tb.exec@demo.test', 'staff', 'sales');
  await founder
    .put('/api/v1/whatsapp/app')
    .send({ appId: APP_ID, appSecret: APP_SECRET })
    .expect(204);
  const res = await founder.post('/api/v1/whatsapp/accounts').send({
    name: 'Template builder number',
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

describe('making templates', () => {
  it('sends a text template with numbered variables and buttons in Meta’s shape', async () => {
    const res = await submit(owner, {
      name: 'visa_update',
      language: 'en',
      category: 'UTILITY',
      header: { kind: 'text', text: 'Visa update' },
      body: 'Hi {{1}}, your {{2}} visa is ready.',
      examples: { '1': 'Sara', '2': 'Golden' },
      footer: 'Mignas LLC',
      buttons: [
        { type: 'QUICK_REPLY', text: 'Thanks' },
        { type: 'URL', text: 'Our office', url: 'https://example.com/office' },
        { type: 'PHONE_NUMBER', text: 'Call us', phone: '+971585434383' },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const t = res.body as TemplateView;
    expect(t).toMatchObject({ name: 'visa_update', status: 'PENDING', sendable: false });
    expect(created.at(-1)).toEqual({
      name: 'visa_update',
      language: 'en',
      category: 'UTILITY',
      components: [
        { type: 'HEADER', format: 'TEXT', text: 'Visa update' },
        {
          type: 'BODY',
          text: 'Hi {{1}}, your {{2}} visa is ready.',
          example: { body_text: [['Sara', 'Golden']] },
        },
        { type: 'FOOTER', text: 'Mignas LLC' },
        {
          type: 'BUTTONS',
          buttons: [
            { type: 'QUICK_REPLY', text: 'Thanks' },
            { type: 'URL', text: 'Our office', url: 'https://example.com/office' },
            { type: 'PHONE_NUMBER', text: 'Call us', phone_number: '+971585434383' },
          ],
        },
      ],
    });
    expect((await list(owner)).templates.map((x) => x.name)).toContain('visa_update');
    const audit = await db.auditLog.findFirst({
      where: { action: 'template.submitted', entityId: t.id },
    });
    expect(audit).not.toBeNull();
  });

  it('named variables send parameter_format named and their examples', async () => {
    await submit(owner, {
      name: 'welcome_client',
      language: 'ar',
      category: 'MARKETING',
      body: 'Welcome {{first_name}}! Your consultant is {{consultant}}.',
      examples: { first_name: 'Omar', consultant: 'Lina' },
    }).expect(201);
    expect(created.at(-1)).toMatchObject({
      parameter_format: 'named',
      components: [
        {
          type: 'BODY',
          example: {
            body_text_named_params: [
              { param_name: 'first_name', example: 'Omar' },
              { param_name: 'consultant', example: 'Lina' },
            ],
          },
        },
      ],
    });
  });

  it('a photo header uploads its example through the Resumable Upload API first', async () => {
    await submit(
      owner,
      {
        name: 'offer_photo',
        language: 'en',
        category: 'MARKETING',
        header: { kind: 'image' },
        body: 'This week only.',
      },
      PNG,
    ).expect(201);
    const session = uploadSessions.at(-1);
    expect(session?.get('file_type')).toBe('image/png');
    expect(session?.get('file_length')).toBe(String(PNG.length));
    expect(uploadedBytes.at(-1)).toEqual({ auth: `OAuth ${TOKEN}`, offset: '0', size: PNG.length });
    expect(created.at(-1)).toMatchObject({
      components: [
        { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['2:c2FtcGxlLW1lZGlh'] } },
        { type: 'BODY', text: 'This week only.' },
      ],
    });
  });

  it('checks the draft before asking Meta', async () => {
    const before = created.length;
    const bad = async (draft: Omit<TemplateDraft, 'channelAccountId'>, file?: Buffer) =>
      (await submit(owner, draft, file).expect(400)).body as { errors: { path: string }[] };
    const base = { language: 'en', category: 'UTILITY', body: 'Hello' } as const;
    expect((await bad({ ...base, name: 'Bad Name' })).errors[0]?.path).toBe('data.name');
    expect(
      (await bad({ ...base, name: 'gap', body: 'Hi {{2}}', examples: { '2': 'x' } })).errors[0]
        ?.path,
    ).toBe('data.body');
    expect((await bad({ ...base, name: 'no_example', body: 'Hi {{1}}' })).errors[0]?.path).toBe(
      'data.examples.1',
    );
    expect(
      (await bad({ ...base, name: 'no_file', header: { kind: 'image' } })).errors[0]?.path,
    ).toBe('file');
    expect((await bad({ ...base, name: 'visa_update' })).errors[0]?.path).toBe('name');
    expect(created.length).toBe(before);
  });

  it('shows Meta’s reason when Meta refuses', async () => {
    refuse = 'Invalid parameter';
    const res = await submit(owner, {
      name: 'refused_one',
      language: 'en',
      category: 'UTILITY',
      body: 'Hello',
    }).expect(400);
    expect(JSON.stringify(res.body)).toContain('Meta said: Invalid parameter');
    refuse = null;
  });

  it('only staff allowed to submit templates can make or delete them', async () => {
    await submit(exec, { name: 'nope', language: 'en', category: 'UTILITY', body: 'Hi' }).expect(
      403,
    );
    const t = (await list(owner)).templates.find((x) => x.name === 'visa_update');
    await exec.delete(`/api/v1/inbox/templates/${t?.id ?? ''}`).expect(403);
  });

  it('Meta’s decision arrives by webhook', async () => {
    const row = await db.messageTemplate.findFirstOrThrow({ where: { name: 'visa_update' } });
    await webhook('message_template_status_update', {
      event: 'APPROVED',
      message_template_id: Number(row.externalId),
      message_template_name: 'visa_update',
      message_template_language: 'en',
      reason: 'NONE',
    });
    const t = (await list(owner)).templates.find((x) => x.name === 'visa_update');
    expect(t).toMatchObject({ status: 'APPROVED', sendable: true });
  });

  it('deleting removes the template in Meta by name, every language', async () => {
    const t = (await list(owner)).templates.find((x) => x.name === 'welcome_client');
    await owner.delete(`/api/v1/inbox/templates/${t?.id ?? ''}`).expect(204);
    expect(deleted).toEqual(['welcome_client']);
    expect((await list(owner)).templates.map((x) => x.name)).not.toContain('welcome_client');
    expect(await db.auditLog.findFirst({ where: { action: 'template.deleted' } })).not.toBeNull();
  });
});
