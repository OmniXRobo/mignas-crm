import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import {
  createPrismaClient,
  encryptField,
  hashPassword,
  parseKeyring,
  type PrismaClient,
} from '@flydesk/db';
import { ingestQrMessage } from '@flydesk/inbox';
import {
  type ApiKeyCreated,
  type ChannelOption,
  type ConversationDetail,
  type ConversationSummary,
  type MessagePage,
  type MessageView,
  type MyWhatsAppView,
  type QrChannelView,
  qrCodeContext,
  type QrCodeView,
  type QrLogPage,
  type QrNumberView,
  type QrSetupView,
  type StartChatResult,
  type WhatsAppSetupView,
} from '@flydesk/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, server, signInAndEnroll } from './harness.js';

/**
 * Consultants' WhatsApp by QR code (ADR 0073) over real HTTP: who may link and see a code, chats
 * and sending from the CRM and the API, and the limits. The gateway's side is played by the test.
 */
const PASSWORD = 'a long enough password 1';
const PHONE = '971500730073';
const QR = '/api/v1/whatsapp/qr';

let app: INestApplication;
let db: PrismaClient;
let founder: { agent: Agent; id: string };
let sara: { agent: Agent; id: string };
let omar: { agent: Agent; id: string };
let manager: { agent: Agent; id: string };
let numberId = '';
let orgId = '';
let next = 0;

async function staff(email: string, roleKey: string) {
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  const dept = await db.department.findFirstOrThrow({ where: { key: 'sales' } });
  const user = await db.user.create({
    data: {
      organizationId: orgId,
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

const customer = () => `9715573${String(10_000 + next++)}`;

/** What the gateway does with a message from the phone. */
const receive = (waId: string, body: string) =>
  ingestQrMessage(db, numberId, {
    message: {
      id: randomUUID(),
      timestamp: String(Math.floor(Date.now() / 1000)),
      type: 'text',
      text: { body },
    },
    peer: { waId, lid: undefined, name: `Customer ${waId.slice(-3)}` },
    fromMe: false,
  });

const chatWith = async (waId: string) => {
  const i = await db.contactIdentity.findFirstOrThrow({ where: { organizationId: orgId, waId } });
  return db.conversation.findFirstOrThrow({
    where: { contactId: i.contactId, channelAccountId: numberId },
  });
};

const start = (a: Agent, phone: string) =>
  a
    .post('/api/v1/inbox/conversations')
    .send({ channelAccountId: numberId, phone: `+${phone}`, name: 'New person' });

const say = (a: Agent, id: string, body: string, clientId = randomUUID()) =>
  a.post(`/api/v1/inbox/conversations/${id}/messages`).send({ body, clientId });

const detailOf = (r: { body: unknown }) => (r.body as { detail?: string }).detail ?? '';
const setCap = (dailyCap: number | null) =>
  founder.agent.put(`${QR}/${numberId}/cap`).send({ dailyCap }).expect(200);

beforeAll(async () => {
  applyTestEnv({ WEBHOOK_BASE_URL: undefined });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  orgId = (await db.organization.findFirstOrThrow()).id;
  founder = await staff('qr.founder@demo.test', 'founder');
  sara = await staff('qr.sara@demo.test', 'staff');
  omar = await staff('qr.omar@demo.test', 'staff');
  manager = await staff('qr.manager@demo.test', 'sales_manager');
});

afterAll(async () => {
  await founder.agent
    .put(`${QR}/settings`)
    .send({ enabled: false, defaultDailyCap: 30 })
    .expect(204);
  await db.$disconnect();
  await app.close();
});

describe('switching it on', () => {
  it('is off, administrator only, and needs the risk accepted', async () => {
    await sara.agent.post(`${QR}/link`).send({}).expect(409);
    await sara.agent.get(`${QR}/setup`).expect(403);
    await manager.agent
      .put(`${QR}/settings`)
      .send({ enabled: true, defaultDailyCap: 30, acceptRisk: true })
      .expect(403);
    const refused = await founder.agent
      .put(`${QR}/settings`)
      .send({ enabled: true, defaultDailyCap: 30 })
      .expect(400);
    expect(JSON.stringify(refused.body)).toContain('acceptRisk');
    await founder.agent
      .put(`${QR}/settings`)
      .send({ enabled: true, defaultDailyCap: 30, acceptRisk: true })
      .expect(204);
    const view = (await founder.agent.get(`${QR}/setup`).expect(200)).body as QrSetupView;
    expect(view).toMatchObject({ enabled: true, defaultDailyCap: 30, numbers: [] });
    expect(view.staff.map((s) => s.name)).toContain('qr.sara');
    expect(view.staff.map((s) => s.name)).not.toContain('qr.founder');
    const log = await db.auditLog.findFirstOrThrow({
      where: { action: 'integration.whatsapp_qr_settings_saved', actorId: founder.id },
    });
    expect(log.metadata).toMatchObject({ riskAccepted: true });
  });

  it('copies older chats unless the administrator says no, and remembers it', async () => {
    const put = (body: object) => founder.agent.put(`${QR}/settings`).send(body).expect(204);
    const now = async () =>
      ((await founder.agent.get(`${QR}/setup`)).body as QrSetupView).copyHistory;
    expect(await now()).toBe(true);
    await put({ enabled: true, defaultDailyCap: 30, copyHistory: false });
    await put({ enabled: true, defaultDailyCap: 30 });
    expect(await now()).toBe(false);
    await put({ enabled: true, defaultDailyCap: 30, copyHistory: true });
  });
});

describe('linking', () => {
  it('shows the code to the owner and the administrator only', async () => {
    const n = (await sara.agent.post(`${QR}/link`).send({}).expect(200)).body as QrNumberView;
    numberId = n.id;
    expect(n).toMatchObject({ status: 'connecting', dailyCap: 30, ownCap: false });
    // Asking twice does not leave empty numbers behind.
    const again = (await sara.agent.post(`${QR}/link`).send({}).expect(200)).body as QrNumberView;
    expect(again.id).toBe(numberId);

    const keyring = parseKeyring(`1:${inject('encryptionKey')}`, 1);
    await db.whatsAppQrSession.update({
      where: { channelAccountId: numberId },
      data: {
        status: 'qr',
        qrEnc: new Uint8Array(encryptField(keyring, '2@code', qrCodeContext(numberId))),
        qrExpiresAt: new Date(Date.now() + 30_000),
      },
    });
    const mine = await sara.agent.get(`${QR}/${numberId}/code`).expect(200);
    expect((mine.body as QrCodeView).code).toBe('2@code');
    expect(mine.headers['cache-control']).toBe('no-store');
    const admin = await founder.agent.get(`${QR}/${numberId}/code`).expect(200);
    expect((admin.body as QrCodeView).code).toBe('2@code');
    for (const a of [omar.agent, manager.agent]) {
      await a.get(`${QR}/${numberId}/code`).expect(404);
      await a.post(`${QR}/${numberId}/unlink`).expect(404);
      await a.post(`${QR}/${numberId}/reconnect`).expect(404);
    }
    await omar.agent.post(`${QR}/link`).send({ accountId: numberId }).expect(404);
    await omar.agent.post(`${QR}/link`).send({ ownerUserId: sara.id }).expect(403);
    expect(((await omar.agent.get(`${QR}/mine`)).body as QrChannelView).numbers).toEqual([]);
    // Nothing secret in the number's own view.
    expect(JSON.stringify((await sara.agent.get(`${QR}/mine`)).body)).not.toContain('2@code');
  });

  it('a code that ran out is not shown', async () => {
    await db.whatsAppQrSession.update({
      where: { channelAccountId: numberId },
      data: { qrExpiresAt: new Date(Date.now() - 1000) },
    });
    const r = await sara.agent.get(`${QR}/${numberId}/code`).expect(200);
    expect((r.body as QrCodeView).code).toBeNull();
  });

  it('another business cannot see or use the number', async () => {
    const org = await db.organization.create({
      data: { name: 'Other' },
    });
    await db.whatsAppQrSession.update({
      where: { channelAccountId: numberId },
      data: { organizationId: org.id },
    });
    await founder.agent.get(`${QR}/${numberId}/code`).expect(404);
    await founder.agent.put(`${QR}/${numberId}/cap`).send({ dailyCap: 5 }).expect(404);
    expect(((await founder.agent.get(`${QR}/setup`)).body as QrSetupView).numbers).toEqual([]);
    await db.whatsAppQrSession.update({
      where: { channelAccountId: numberId },
      data: { organizationId: orgId },
    });
    await db.organization.delete({ where: { id: org.id } });
  });

  it('a linked number is not mixed up with Meta’s', async () => {
    await db.whatsAppQrSession.update({
      where: { channelAccountId: numberId },
      data: { wanted: 'on', status: 'connected', waId: PHONE, qrEnc: null },
    });
    await db.channelAccount.update({
      where: { id: numberId },
      data: { displayPhone: `+${PHONE}`, linkedAt: new Date() },
    });
    const meta = (await founder.agent.get('/api/v1/whatsapp/setup')).body as WhatsAppSetupView;
    expect(meta.accounts.map((a) => a.id)).not.toContain(numberId);
    const own = (await sara.agent.get('/api/v1/whatsapp/mine')).body as MyWhatsAppView;
    expect(own.numbers).toEqual([]);
    await founder.agent.post(`/api/v1/whatsapp/accounts/${numberId}/check`).expect(404);
    await sara.agent.post(`${QR}/link`).send({ accountId: numberId }).expect(409);
  });
});

describe('chats', () => {
  it('received messages are in the owner’s inbox and replies wait in the queue', async () => {
    const waId = customer();
    await receive(waId, 'Is it available?');
    const c = await chatWith(waId);
    const rows = (await sara.agent.get('/api/v1/inbox/conversations').expect(200))
      .body as ConversationSummary[];
    expect(rows.map((r) => r.id)).toContain(c.id);
    await omar.agent.get(`/api/v1/inbox/conversations/${c.id}`).expect(404);
    const d = (await sara.agent.get(`/api/v1/inbox/conversations/${c.id}`))
      .body as ConversationDetail;
    expect(d).toMatchObject({ qr: true, businessApp: true, replyBlockedReason: null });

    const clientId = randomUUID();
    const m = (await say(sara.agent, c.id, 'Yes it is', clientId).expect(201)).body as MessageView;
    expect(m.status).toBe('queued');
    await say(sara.agent, c.id, 'Yes it is', clientId).expect(201);
    const queued = await db.whatsAppQrSend.findMany({ where: { conversationId: c.id } });
    expect(queued).toMatchObject([
      { id: clientId, sentByUserId: sara.id, paced: false, status: 'queued', apiKeyId: null },
    ]);
    await omar.agent
      .post(`/api/v1/inbox/conversations/${c.id}/messages`)
      .send({ body: 'x', clientId: randomUUID() })
      .expect(404);
  });

  it('are seen by the owner and managers only, even while nobody holds them', async () => {
    const waId = customer();
    await receive(waId, 'Private question');
    const { id } = await chatWith(waId);
    const sees = async (a: Agent, path = '') =>
      (
        (await a.get(`/api/v1/inbox/conversations${path}`).expect(200))
          .body as ConversationSummary[]
      )
        .map((r) => r.id)
        .includes(id);
    for (const assigneeId of [sara.id, null]) {
      await db.conversation.update({ where: { id }, data: { assigneeId } });
      for (const path of ['', '?view=queue', `?q=${waId}`])
        expect(await sees(omar.agent, path)).toBe(false);
      for (const part of ['', '/messages', '/files', '/notes', '/export'])
        await omar.agent.get(`/api/v1/inbox/conversations/${id}${part}`).expect(404);
      await omar.agent
        .post(`/api/v1/inbox/conversations/${id}/assign`)
        .send({ assigneeId: omar.id })
        .expect(404);
      for (const a of [sara.agent, manager.agent, founder.agent]) expect(await sees(a)).toBe(true);
    }
    await db.conversation.update({ where: { id }, data: { assigneeId: sara.id } });
  });

  it('new chats belong to the owner, whoever starts them, and find the lead', async () => {
    const waId = customer();
    const contact = await db.contact.create({
      data: {
        organizationId: orgId,
        branchId: (await db.branch.findFirstOrThrow()).id,
        displayName: 'Lead',
        identities: {
          create: { organizationId: orgId, channel: 'whatsapp', waId, phoneE164: `+${waId}` },
        },
      },
    });
    const lead = await db.leadIntake.create({
      data: {
        organizationId: orgId,
        source: 'website',
        sourceRef: randomUUID(),
        contactId: contact.id,
        status: 'assigned',
        assigneeId: sara.id,
      },
    });
    await start(omar.agent, waId).expect(409);
    const r = (await start(manager.agent, waId).expect(201)).body as StartChatResult;
    const c = await db.conversation.findUniqueOrThrow({ where: { id: r.conversationId } });
    expect(c).toMatchObject({ assigneeId: sara.id, contactId: contact.id });
    expect((await db.leadIntake.findUniqueOrThrow({ where: { id: lead.id } })).conversationId).toBe(
      c.id,
    );
    const options = (await sara.agent.get('/api/v1/inbox/channels')).body as ChannelOption[];
    expect(options.find((o) => o.id === numberId)?.link).toBe('qr');
    const omars = (await omar.agent.get('/api/v1/inbox/channels')).body as ChannelOption[];
    expect(omars.map((o) => o.id)).not.toContain(numberId);
  });
});

describe('limits', () => {
  it('refuses the same message to a fourth cold customer, but not a personal one', async () => {
    const chats: string[] = [];
    for (let i = 0; i < 4; i++)
      chats.push(
        ((await start(sara.agent, customer()).expect(201)).body as StartChatResult).conversationId,
      );
    for (const id of chats.slice(0, 3)) await say(sara.agent, id, 'Big offer today!').expect(201);
    const r = await say(sara.agent, chats[3] ?? '', 'BIG offer, today').expect(409);
    expect(detailOf(r)).toContain('same message');
    await say(sara.agent, chats[3] ?? '', 'Hello Mona, about the cafe you asked for').expect(201);
    const cold = await db.whatsAppQrSend.findMany({ where: { conversationId: { in: chats } } });
    expect(cold.every((s) => s.paced)).toBe(true);
  });

  it('spaces out forwards even to people who just wrote', async () => {
    const [a, b] = [customer(), customer()];
    await receive(a, 'Hi');
    await receive(b, 'Hi');
    const [ca, cb] = [await chatWith(a), await chatWith(b)];
    const m = (await say(sara.agent, ca.id, 'The brochure').expect(201)).body as MessageView;
    await sara.agent
      .post(`/api/v1/inbox/messages/${m.id}/forward`)
      .send({ conversationIds: [cb.id], clientId: randomUUID() })
      .expect(200);
    const f = await db.whatsAppQrSend.findFirstOrThrow({ where: { conversationId: cb.id } });
    expect(f.paced).toBe(true);
  });

  it('stops at the daily limit, also when messages come at the same moment', async () => {
    const waId = customer();
    await receive(waId, 'Hi');
    const c = await chatWith(waId);
    const today = (await sara.agent.get(`${QR}/mine`)).body as QrChannelView;
    const sent = today.numbers[0]?.sentToday ?? 0;
    await sara.agent.put(`${QR}/${numberId}/cap`).send({ dailyCap: 100 }).expect(403);
    await founder.agent.put(`${QR}/${numberId}/cap`).send({ dailyCap: 101 }).expect(400);
    await setCap(sent + 2);
    const all = await Promise.all(
      Array.from({ length: 5 }, (_, i) => say(sara.agent, c.id, `Message ${String(i)}`)),
    );
    expect(all.map((r) => r.status).sort()).toEqual([201, 201, 429, 429, 429]);
    // Messages that never got a turn do not use up the day.
    const one = await db.whatsAppQrSend.findFirstOrThrow({ where: { conversationId: c.id } });
    await db.whatsAppQrSend.update({ where: { id: one.id }, data: { status: 'failed' } });
    await say(sara.agent, c.id, 'One more').expect(201);
    await setCap(null);
  });

  it('sends nothing after STOP and says why', async () => {
    const waId = customer();
    await receive(waId, 'إيقاف');
    const c = await chatWith(waId);
    const d = (await sara.agent.get(`/api/v1/inbox/conversations/${c.id}`))
      .body as ConversationDetail;
    expect(d.replyBlockedReason).toBe('opted_out');
    expect(detailOf(await say(sara.agent, c.id, 'But wait').expect(409))).toContain('STOP');
    await receive(waId, 'START');
    await say(sara.agent, c.id, 'Welcome back').expect(201);
  });

  it('holds back cold messages while WhatsApp limits the number, not replies', async () => {
    const cold = ((await start(sara.agent, customer())).body as StartChatResult).conversationId;
    const waId = customer();
    await receive(waId, 'Hi');
    await db.whatsAppQrSession.update({
      where: { channelAccountId: numberId },
      data: { problem: `limited:${new Date(Date.now() + 3_600_000).toISOString()}` },
    });
    expect(detailOf(await say(sara.agent, cold, 'Hello').expect(409))).toContain('new people');
    await say(sara.agent, (await chatWith(waId)).id, 'Hello').expect(201);
    await db.whatsAppQrSession.update({
      where: { channelAccountId: numberId },
      data: { problem: null },
    });
  });
});

describe('connected apps', () => {
  let key = '';
  const call = (method: 'get' | 'post', path: string, k = key) =>
    request(server(app))[method](`/api/v1/external${path}`).set('Authorization', `Bearer ${k}`);
  const makeKey = async (actsAsUserId: string, access: string[]) =>
    (
      (
        await founder.agent
          .post('/api/v1/api-keys')
          .send({ name: 'Muse test', actsAsUserId, access })
          .expect(201)
      ).body as ApiKeyCreated
    ).key;

  it('reads and sends over the QR number with the same endpoints', async () => {
    key = await makeKey(manager.id, ['chats:read', 'messages:send']);
    const channels = (await call('get', '/channels').expect(200)).body as ChannelOption[];
    expect(channels.find((c) => c.id === numberId)).toMatchObject({ link: 'qr' });
    const opened = (
      await call('post', '/chats')
        .send({ phone: `+${customer()}`, channelId: numberId })
        .expect(201)
    ).body as StartChatResult;
    const m = (
      await call('post', `/chats/${opened.conversationId}/messages`)
        .send({ body: 'Hello from the assistant', clientId: randomUUID() })
        .expect(201)
    ).body as MessageView;
    expect(m.status).toBe('queued');
    const page = (await call('get', `/chats/${opened.conversationId}/messages`).expect(200))
      .body as MessagePage;
    expect(page.messages.map((x) => x.id)).toEqual([m.id]);

    // The log says who, through which app, to whom and how far it got.
    const log = (await founder.agent.get(`${QR}/log`).expect(200)).body as QrLogPage;
    expect(log.rows[0]).toMatchObject({
      id: m.id,
      sentBy: 'qr.manager',
      app: 'Muse test',
      kind: 'text',
      status: 'queued',
    });
    expect((await omar.agent.get(`${QR}/log`).expect(200)).body).toMatchObject({ rows: [] });
    expect(((await sara.agent.get(`${QR}/log`)).body as QrLogPage).rows.length).toBeGreaterThan(5);
  });

  it('needs the permission to send', async () => {
    const reader = await makeKey(manager.id, ['chats:read']);
    await call('get', '/channels', reader).expect(403);
    await call('post', '/chats', reader)
      .send({ phone: '+971501234567', channelId: numberId })
      .expect(403);
    // Keys never reach the linking screens.
    await request(server(app)).get(`${QR}/setup`).set('Authorization', `Bearer ${key}`).expect(401);
  });
});

describe('unlinking', () => {
  it('stops sending at once, keeps the chats, and lets an administrator move them', async () => {
    const waId = customer();
    await receive(waId, 'Hi');
    const c = await chatWith(waId);
    const move = () =>
      founder.agent.put(`/api/v1/whatsapp/accounts/${numberId}/owner`).send({ userId: omar.id });
    await move().expect(409);
    const n = (await sara.agent.post(`${QR}/${numberId}/unlink`).expect(200)).body as QrNumberView;
    expect(n.unlinking).toBe(true);
    await say(sara.agent, c.id, 'Hello?').expect(409);
    const d = (await sara.agent.get(`/api/v1/inbox/conversations/${c.id}`))
      .body as ConversationDetail;
    expect(d.replyBlockedReason).toBe('channel_unavailable');
    await db.whatsAppQrSession.update({
      where: { channelAccountId: numberId },
      data: { wanted: 'off', status: 'unlinked' },
    });
    await move().expect(204);
    await omar.agent.get(`/api/v1/inbox/conversations/${c.id}`).expect(200);
  });
});
