import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import { processWebhookInbox, signMetaPayload } from '@flydesk/inbox';
import type {
  ConversationDetail,
  ImportChatExportResult,
  MessagePage,
  WhatsAppSetupView,
} from '@flydesk/shared';
import { strToU8, zipSync } from 'fflate';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * Consultants' WhatsApp Business app numbers (ADR 0034) over real HTTP: linking through Embedded
 * Signup against a stand-in for graph.facebook.com, then the chats in the inbox, which the owner
 * can answer from the CRM (ADR 0053).
 */
const PASSWORD = 'a long enough password 1';
// The Meta app is one per organization and the test database is shared: same keys as the others.
const APP_ID = '1234567890123';
const APP_SECRET = 'abcdef0123456789abcdef0123456789';
const CONFIG_ID = '998877665544';
const MAIN_TOKEN = 'EAAG-main-system-user-token-000034';
const BIZ_TOKEN = 'EAAG-business-token-from-signup-34';
const GOOD_CODE = 'signup-code-good-0000000034';
const API_ONLY_CODE = 'signup-code-api-only-000034';
const MAIN_WABA = '500600700834';
const MAIN_PHONE = '100200300434';
const PHONE_WABA = '500600700835';
const PHONE_ID = '100200300435';
const API_PHONE = '100200300436';

let app: INestApplication;
let db: PrismaClient;
let graph: Server;
let founder: Agent;
let sara: Agent;
let other: Agent;
let manager: Agent;
let saraId = '';
let otherId = '';
const syncs: { phone: string; body: Record<string, unknown> }[] = [];
const outbound: unknown[] = [];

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
          url.searchParams.get('client_secret') === APP_SECRET;
        const code = url.searchParams.get('code');
        if (ok && code === GOOD_CODE) send(200, { access_token: BIZ_TOKEN, token_type: 'bearer' });
        else if (ok && code === API_ONLY_CODE) send(200, { access_token: `${BIZ_TOKEN}-api` });
        else send(400, { error: { message: 'Invalid verification code format.', code: 100 } });
        return;
      }
      const auth = req.headers.authorization ?? '';
      const token = auth.replace('Bearer ', '');
      if (![MAIN_TOKEN, BIZ_TOKEN, `${BIZ_TOKEN}-api`].includes(token)) {
        send(401, { error: { message: 'Invalid OAuth access token', code: 190 } });
        return;
      }
      const path = url.pathname;
      if (
        req.method === 'GET' &&
        (path === `/v25.0/${PHONE_ID}` || path === `/v25.0/${API_PHONE}`)
      ) {
        send(200, {
          id: path.endsWith(PHONE_ID) ? PHONE_ID : API_PHONE,
          display_phone_number: '+971 50 000 0435',
          verified_name: 'Mignas LLC',
          is_on_biz_app: path.endsWith(PHONE_ID),
          platform_type: 'CLOUD_API',
        });
        return;
      }
      if (req.method === 'GET' && path === `/v25.0/${MAIN_PHONE}`) {
        send(200, { id: MAIN_PHONE, display_phone_number: '+971 4 555 0434' });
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
        syncs.push({ phone: PHONE_ID, body: JSON.parse(raw) as Record<string, unknown> });
        send(200, { messaging_product: 'whatsapp', request_id: `req-${String(syncs.length)}` });
        return;
      }
      if (req.method === 'POST' && path.endsWith('/messages')) {
        outbound.push(JSON.parse(raw));
        send(200, {
          messaging_product: 'whatsapp',
          messages: [{ id: `wamid.OUT-PA-${String(outbound.length)}` }],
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

async function webhook(wabaId: string, field: string, value: Record<string, unknown>) {
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: wabaId,
        changes: [
          {
            field,
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '971500000435', phone_number_id: PHONE_ID },
              ...value,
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

beforeAll(async () => {
  applyTestEnv({ META_GRAPH_BASE_URL: await startGraph(), WEBHOOK_BASE_URL: undefined });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  founder = (await staff('pa.founder@demo.test', 'founder')).agent;
  const s = await staff('pa.sara@demo.test', 'staff', 'sales');
  sara = s.agent;
  saraId = s.id;
  const o = await staff('pa.other@demo.test', 'staff', 'sales');
  other = o.agent;
  otherId = o.id;
  manager = (await staff('pa.manager@demo.test', 'team_leader', 'sales')).agent;
  await founder
    .put('/api/v1/whatsapp/app')
    .send({ appId: APP_ID, appSecret: APP_SECRET })
    .expect(204);
  await founder
    .post('/api/v1/whatsapp/accounts')
    .send({
      name: 'Main API number',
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

const link = (a: Agent, code: string, phoneNumberId = PHONE_ID) =>
  a.post('/api/v1/whatsapp/business-app').send({
    code,
    wabaId: PHONE_WABA,
    phoneNumberId,
    name: 'Sara phone',
    ownerUserId: saraId,
  });

describe('linking a consultant’s phone', () => {
  it('says “not configured” until the Embedded Signup configuration is saved', async () => {
    const res = await link(founder, GOOD_CODE).expect(503);
    expect(JSON.stringify(res.body)).toMatch(/Embedded Signup/);
    await founder
      .put('/api/v1/whatsapp/app')
      .send({ appId: APP_ID, signupConfigId: CONFIG_ID })
      .expect(204);
    const view = (await founder.get('/api/v1/whatsapp/setup').expect(200))
      .body as WhatsAppSetupView;
    expect(view.app?.signupConfigId).toBe(CONFIG_ID);
    expect(view.graphVersion).toBe('v25.0');
    // The owner picker never lists the Founder.
    expect(view.staff.map((u) => u.name)).toContain('pa.sara');
    expect(view.staff.map((u) => u.name)).not.toContain('pa.founder');
  });

  it('only the Founder links phones', async () => {
    await link(manager, GOOD_CODE).expect(403);
    await link(sara, GOOD_CODE).expect(403);
  });

  it('refuses a bad code and a number that is not on the phone app', async () => {
    await link(founder, 'signup-code-expired-000000').expect(409);
    const res = await link(founder, API_ONLY_CODE, API_PHONE).expect(409);
    expect(JSON.stringify(res.body)).toMatch(/not on the WhatsApp Business app/);
    expect(await db.channelAccount.count({ where: { phoneNumberId: API_PHONE } })).toBe(0);
  });

  it('links the number to the consultant and asks Meta for contacts and history once', async () => {
    const res = await link(founder, GOOD_CODE).expect(201);
    expect((res.body as { check: { ok: boolean } }).check.ok).toBe(true);
    const account = await db.channelAccount.findUniqueOrThrow({
      where: { phoneNumberId: PHONE_ID },
    });
    expect(account).toMatchObject({
      onBusinessApp: true,
      ownerUserId: saraId,
      autoAssignUserIds: [saraId],
      wabaId: PHONE_WABA,
      callingEnabled: false,
    });
    // The business token is stored encrypted, never as text.
    expect(Buffer.from(account.accessTokenEnc ?? []).toString()).not.toContain(BIZ_TOKEN);
    expect(account.contactsSyncAt).not.toBeNull();
    expect(account.historySyncAt).not.toBeNull();
    expect(syncs.map((s) => s.body)).toEqual([
      { messaging_product: 'whatsapp', sync_type: 'smb_app_state_sync' },
      { messaging_product: 'whatsapp', sync_type: 'history' },
    ]);
    // Both done: asking again sends nothing more.
    await founder.post(`/api/v1/whatsapp/accounts/${account.id}/business-app-sync`).expect(409);
    expect(syncs).toHaveLength(2);

    const view = (await founder.get('/api/v1/whatsapp/setup').expect(200))
      .body as WhatsAppSetupView;
    const row = view.accounts.find((a) => a.phoneNumberId === PHONE_ID);
    expect(row?.businessApp).toMatchObject({
      owner: { id: saraId, name: 'pa.sara' },
      canSync: false,
    });
    expect(view.accounts.find((a) => a.phoneNumberId === MAIN_PHONE)?.businessApp).toBeNull();

    const audit = await db.auditLog.findMany({
      where: { entityId: account.id, action: { startsWith: 'integration.business_app' } },
    });
    expect(audit.map((a) => a.action).sort()).toEqual([
      'integration.business_app_linked',
      'integration.business_app_sync_requested',
    ]);
  });

  it('never lets calling be switched on for a phone-app number', async () => {
    const account = await db.channelAccount.findUniqueOrThrow({
      where: { phoneNumberId: PHONE_ID },
    });
    await founder
      .put(`/api/v1/whatsapp/accounts/${account.id}/calling`)
      .send({ enabled: true })
      .expect(409);
  });
});

describe('phone-app chats in the inbox', () => {
  let chatId = '';

  it('shows what the consultant sent from the phone, to them and to managers only', async () => {
    await webhook(PHONE_WABA, 'smb_message_echoes', {
      contacts: [{ wa_id: '971501239901', user_id: 'AE.PA1' }],
      message_echoes: [
        {
          from: '971500000435',
          to: '971501239901',
          to_user_id: 'AE.PA1',
          id: 'wamid.PA-echo1',
          timestamp: String(Math.floor(Date.now() / 1000)),
          type: 'text',
          text: { body: 'Hello from my phone' },
        },
      ],
    });
    const chat = await db.conversation.findFirstOrThrow({
      where: { channelAccount: { phoneNumberId: PHONE_ID } },
    });
    chatId = chat.id;
    expect(chat.assigneeId).toBe(saraId);

    const d = (await sara.get(`/api/v1/inbox/conversations/${chatId}`).expect(200))
      .body as ConversationDetail;
    expect(d.businessApp).toBe(true);
    // Only the consultant wrote so far: WhatsApp's 24-hour rule applies as on any API number.
    expect(d.replyBlockedReason).toBe('window_closed');
    // Another test file's API number may be the oldest in Sales; any API number will do.
    expect(d.handover?.channelName).toBeTruthy();
    expect(d.handover?.channelName).not.toBe('Sara phone');
    expect(d.can).toMatchObject({ assign: false, claim: false, call: false });
    const page = (await sara.get(`/api/v1/inbox/conversations/${chatId}/messages`).expect(200))
      .body as MessagePage;
    expect(page.messages.map((m) => [m.direction, m.origin, m.sentBy?.name])).toEqual([
      ['outbound', 'business_app', 'pa.sara'],
    ]);

    await other.get(`/api/v1/inbox/conversations/${chatId}`).expect(404);
    await manager.get(`/api/v1/inbox/conversations/${chatId}`).expect(200);
  });

  it('stays with its owner: no reassigning, and only the owner starts chats on the number', async () => {
    // Outside the 24-hour window nothing but a template goes out, as on any API number.
    await sara
      .post(`/api/v1/inbox/conversations/${chatId}/messages`)
      .send({ clientId: '01937b6e-0000-7000-8000-000000000034', body: 'from the CRM' })
      .expect(409);
    expect(outbound).toHaveLength(0);
    await manager
      .post(`/api/v1/inbox/conversations/${chatId}/assign`)
      .send({ assigneeId: otherId })
      .expect(409);
    const names = async (a: Agent) =>
      ((await a.get('/api/v1/inbox/channels').expect(200)).body as { name: string }[]).map(
        (c) => c.name,
      );
    expect(await names(sara)).toEqual(expect.arrayContaining(['Main API number', 'Sara phone']));
    expect(await names(other)).not.toContain('Sara phone');
    const phone = await db.channelAccount.findUniqueOrThrow({ where: { phoneNumberId: PHONE_ID } });
    await other
      .post('/api/v1/inbox/conversations')
      .send({ channelAccountId: phone.id, phone: '+971501239977' })
      .expect(409);
    // Opening it never sends a read receipt from the CRM.
    await sara.post(`/api/v1/inbox/conversations/${chatId}/read`).expect(204);
    expect(outbound).toHaveLength(0);
  });

  it('continues on the main number, still with the same consultant', async () => {
    const res = await sara
      .post(`/api/v1/inbox/conversations/${chatId}/continue-on-main`)
      .expect(200);
    const r = res.body as { conversationId: string; created: boolean };
    expect(r.created).toBe(true);
    const moved = await db.conversation.findUniqueOrThrow({
      where: { id: r.conversationId },
      include: { channelAccount: true },
    });
    expect(moved).toMatchObject({ assigneeId: saraId });
    expect(moved.channelAccount.onBusinessApp).toBe(false);
    const d = (await sara.get(`/api/v1/inbox/conversations/${r.conversationId}`).expect(200))
      .body as ConversationDetail;
    // A new chat on the API number: WhatsApp only allows a template until the customer writes.
    expect(d.replyBlockedReason).toBe('window_closed');
    const again = (
      await sara.post(`/api/v1/inbox/conversations/${chatId}/continue-on-main`).expect(200)
    ).body as { conversationId: string; created: boolean };
    expect(again).toEqual({ conversationId: r.conversationId, created: false });
  });

  it('imports older messages from WhatsApp’s “Export chat” zip, once, without duplicates', async () => {
    // Two years ago, in Dubai time; and one line newer than the chat's oldest message (skipped).
    const txt = [
      '[12/01/2024, 10:00:05] ‎PA customer: ‎Messages and calls are end-to-end encrypted.',
      '[12/01/2024, 10:00:05] Sara Phone: Good morning, this is Sara',
      '[12/01/2024, 10:01:00] PA customer: Hi Sara',
      'Can you send the brochure?',
      '[12/01/2024, 10:02:00] Sara Phone: ‎<attached: 00000003-PHOTO-2024-01-12-10-02-00.jpg>',
      '[12/01/2024, 10:03:00] PA customer: ‎image omitted',
      '[01/01/2099, 09:00:00] Sara Phone: from the future',
    ].join('\n');
    const zip = zipSync({
      '_chat.txt': strToU8(txt),
      '00000003-PHOTO-2024-01-12-10-02-00.jpg': new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]),
    });
    const send = (fields: Record<string, string> = {}) => {
      const r = sara
        .post(`/api/v1/inbox/conversations/${chatId}/import-export`)
        .attach('file', Buffer.from(zip), 'WhatsApp Chat - PA customer.zip');
      for (const [k, v] of Object.entries(fields)) void r.field(k, v);
      return r;
    };
    // The customer's name is not in the CRM yet, so the CRM asks which side is ours.
    const ask = (await send().expect(200)).body as ImportChatExportResult;
    expect(ask).toMatchObject({ needsSender: true, participants: ['Sara Phone', 'PA customer'] });
    expect(await db.message.count({ where: { conversationId: chatId, origin: 'export' } })).toBe(0);

    const done = (await send({ businessName: 'Sara Phone' }).expect(200))
      .body as ImportChatExportResult;
    expect(done).toMatchObject({ needsSender: false, imported: 4, skipped: 1, files: 1 });
    expect(done.from).toBe('2024-01-12T06:00:05.000Z');

    const page = (await sara.get(`/api/v1/inbox/conversations/${chatId}/messages`).expect(200))
      .body as MessagePage;
    // Oldest first: the imported past, then the live message from the phone.
    expect(page.messages.map((m) => [m.direction, m.origin, m.content.kind])).toEqual([
      ['outbound', 'export', 'text'],
      ['inbound', 'export', 'text'],
      ['outbound', 'export', 'image'],
      ['inbound', 'export', 'unsupported'],
      ['outbound', 'business_app', 'text'],
    ]);
    expect(page.messages[1]?.content).toEqual({
      kind: 'text',
      body: 'Hi Sara\nCan you send the brochure?',
    });
    expect(page.messages[0]?.sentBy?.name).toBe('pa.sara');
    expect(page.messages[2]?.attachments[0]).toMatchObject({ status: 'stored', kind: 'image' });

    const again = (await send({ businessName: 'Sara Phone' }).expect(200))
      .body as ImportChatExportResult;
    expect(again).toMatchObject({ imported: 0, skipped: 5 });
    expect(
      await db.auditLog.count({
        where: { action: 'conversation.export_imported', entityId: chatId },
      }),
    ).toBe(2);
    // Someone who cannot see the chat cannot import into it.
    await other
      .post(`/api/v1/inbox/conversations/${chatId}/import-export`)
      .attach('file', Buffer.from(txt), '_chat.txt')
      .expect(404);
  });

  it('answers from the CRM on the consultant’s number once the customer writes', async () => {
    await webhook(PHONE_WABA, 'messages', {
      contacts: [{ profile: { name: 'PA customer' }, wa_id: '971501239901' }],
      messages: [
        {
          from: '971501239901',
          id: 'wamid.PA-in1',
          timestamp: String(Math.floor(Date.now() / 1000)),
          type: 'text',
          text: { body: 'Is the brochure ready?' },
        },
      ],
    });
    const d = (await sara.get(`/api/v1/inbox/conversations/${chatId}`).expect(200))
      .body as ConversationDetail;
    expect(d).toMatchObject({ businessApp: true, replyBlockedReason: null });
    // Someone else's consultant number stays hidden, so they cannot answer on it either.
    await other
      .post(`/api/v1/inbox/conversations/${chatId}/messages`)
      .send({ clientId: crypto.randomUUID(), body: 'not mine' })
      .expect(404);
    const sent = (
      await sara
        .post(`/api/v1/inbox/conversations/${chatId}/messages`)
        .send({ clientId: crypto.randomUUID(), body: 'Yes, sending it now' })
        .expect(201)
    ).body as { status: string };
    expect(sent.status).not.toBe('failed');
    expect(outbound.at(-1)).toMatchObject({
      messaging_product: 'whatsapp',
      to: '971501239901',
      type: 'text',
      text: { body: 'Yes, sending it now' },
    });
    // Managers can answer too, as on every chat they see.
    await manager
      .post(`/api/v1/inbox/conversations/${chatId}/messages`)
      .send({ clientId: crypto.randomUUID(), body: 'Manager here' })
      .expect(201);
    expect((await db.conversation.findUniqueOrThrow({ where: { id: chatId } })).assigneeId).toBe(
      saraId,
    );
  });

  it('a new owner takes the number and every chat on it', async () => {
    const account = await db.channelAccount.findUniqueOrThrow({
      where: { phoneNumberId: PHONE_ID },
    });
    await sara
      .put(`/api/v1/whatsapp/accounts/${account.id}/owner`)
      .send({ userId: otherId })
      .expect(403);
    await founder
      .put(`/api/v1/whatsapp/accounts/${account.id}/owner`)
      .send({ userId: otherId })
      .expect(204);
    expect((await db.conversation.findUniqueOrThrow({ where: { id: chatId } })).assigneeId).toBe(
      otherId,
    );
    await other.get(`/api/v1/inbox/conversations/${chatId}`).expect(200);
    await sara.get(`/api/v1/inbox/conversations/${chatId}`).expect(404);
  });
});
