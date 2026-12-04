import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import { processWebhookInbox, signMetaPayload } from '@flydesk/inbox';
import type {
  AppointmentPerson,
  AppointmentSettingsView,
  AppointmentView,
  ConversationSummary,
  MessagePage,
} from '@flydesk/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AppointmentRemindersService } from '../src/appointments/appointment-reminders.service.js';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * Appointments (ADR 0045): a consultant books a call from a chat in the client's time zone with
 * a manager; before it starts the client gets a WhatsApp reminder (free text inside the 24-hour
 * window, the business's template outside it) and the manager a template on their own WhatsApp,
 * all sent to a stand-in for graph.facebook.com.
 */
const PASSWORD = 'a long enough password 1';
const APP_ID = '1234567890123';
const APP_SECRET = 'abcdef0123456789abcdef0123456789';
const TOKEN = 'EAAG-appointments-token-0000000000';
const WABA = '500600704545';
const PHONE_ID = '100200304545';
const CUSTOMER = '919800006601';
const MANAGER_PHONE = '+971500006602';

let app: INestApplication;
let db: PrismaClient;
let graph: Server;
let founder: Agent;
let manager: Agent;
let exec: Agent;
let outsider: Agent;
let managerId = '';
let execId = '';
let accountId = '';
let chatId = '';
let reminders: AppointmentRemindersService;
const sent: Record<string, unknown>[] = [];
let wamid = 0;

function startGraph(): Promise<string> {
  graph = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? '/', 'http://graph.test');
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        send(401, { error: { message: 'Invalid OAuth access token', code: 190 } });
        return;
      }
      const path = url.pathname.replace(/^\/v[\d.]+\//, '');
      if (req.method === 'GET' && path === PHONE_ID) {
        send(200, { id: PHONE_ID, display_phone_number: '+971 4 555 0145', verified_name: 'MB' });
        return;
      }
      if (path === `${WABA}/subscribed_apps`) {
        send(
          200,
          req.method === 'POST'
            ? { success: true }
            : { data: [{ whatsapp_business_api_data: { id: APP_ID } }] },
        );
        return;
      }
      if (req.method === 'GET' && path === `${WABA}/message_templates`) {
        send(200, { data: [], paging: {} });
        return;
      }
      if (req.method === 'POST' && path === `${PHONE_ID}/messages`) {
        const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
        sent.push(body);
        wamid += 1;
        send(200, {
          messaging_product: 'whatsapp',
          contacts: [{ input: body.to, wa_id: body.to }],
          messages: [{ id: `wamid.APT${String(wamid)}` }],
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
    ? await db.department.upsert({
        where: { organizationId_key: { organizationId: org.id, key: departmentKey } },
        update: {},
        create: { organizationId: org.id, key: departmentKey, name: departmentKey },
      })
    : null;
  const user = await db.user.create({
    data: {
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

async function customerWrites(id: string, text: string): Promise<void> {
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: WABA,
        time: 1751247548,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '97145550145', phone_number_id: PHONE_ID },
              contacts: [{ profile: { name: 'Ravi Client' }, wa_id: CUSTOMER }],
              messages: [
                {
                  from: CUSTOMER,
                  id,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: text },
                },
              ],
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

const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

const book = (a: Agent, body: Record<string, unknown>) =>
  a.post('/api/v1/appointments').send({
    conversationId: chatId,
    customerTimeZone: 'Asia/Kolkata',
    kind: 'phone',
    ...body,
  });

beforeAll(async () => {
  applyTestEnv({ META_GRAPH_BASE_URL: await startGraph(), WEBHOOK_BASE_URL: undefined });
  app = await createApp({ logger: false });
  await app.init();
  reminders = app.get(AppointmentRemindersService);
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  founder = (await staff('apt.founder@demo.test', 'founder')).agent;
  const m = await staff('apt.manager@demo.test', 'team_leader', 'apt-sales');
  manager = m.agent;
  managerId = m.id;
  const e = await staff('apt.exec@demo.test', 'staff', 'apt-sales');
  exec = e.agent;
  execId = e.id;
  outsider = (await staff('apt.outsider@demo.test', 'staff', 'apt-other')).agent;
  await founder
    .put('/api/v1/whatsapp/app')
    .send({ appId: APP_ID, appSecret: APP_SECRET })
    .expect(204);
  const res = await founder.post('/api/v1/whatsapp/accounts').send({
    name: 'Appointments number',
    wabaId: WABA,
    phoneNumberId: PHONE_ID,
    accessToken: TOKEN,
    departmentKey: 'apt-sales',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  accountId = (res.body as { id: string }).id;
  await customerWrites('wamid.APTIN1', 'Can you call me tomorrow?');
  const chats = (
    await manager
      .get('/api/v1/inbox/conversations')
      .query({ view: 'all', channelAccountId: accountId })
      .expect(200)
  ).body as ConversationSummary[];
  chatId = chats[0]?.id ?? '';
  expect(chatId).not.toBe('');
  await db.conversation.update({ where: { id: chatId }, data: { assigneeId: execId } });
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
  await new Promise((r) => graph.close(r));
});

describe('appointments', () => {
  let apptId = '';

  it('managers can be invited; anyone else is refused', async () => {
    const people = (await exec.get('/api/v1/appointments/people').expect(200))
      .body as AppointmentPerson[];
    expect(people.map((p) => p.id)).toContain(managerId);
    expect(people.map((p) => p.id)).not.toContain(execId);
    await book(exec, { startsAt: inMinutes(20), managerId: execId }).expect(400);
    await book(exec, { startsAt: inMinutes(-60) }).expect(400);
    await book(exec, {
      startsAt: inMinutes(20),
      kind: 'phone',
      joinUrl: 'https://zoom.us/j/1',
    }).expect(400);
    await book(outsider, { startsAt: inMinutes(20) }).expect(404);
  });

  it('the consultant books a call in the client’s time zone with a manager', async () => {
    const res = await book(exec, {
      startsAt: inMinutes(20),
      managerId,
      note: 'Wants a restaurant in Deira',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const v = res.body as AppointmentView;
    apptId = v.id;
    expect(v).toMatchObject({
      owner: { id: execId },
      manager: { id: managerId },
      customerTimeZone: 'Asia/Kolkata',
      kind: 'phone',
      status: 'scheduled',
      customerReminder: { state: 'waiting' },
      managerMessage: { state: 'waiting' },
      leadMinutes: 30,
      can: { edit: true },
    });
    const audit = await db.auditLog.findFirst({
      where: { action: 'appointment.created', entityId: apptId },
    });
    expect(audit).not.toBeNull();
    // The manager sees it among theirs and in their alarm; someone in another team does not.
    const mine = (await manager.get('/api/v1/appointments').query({ mine: 'true' }).expect(200))
      .body as AppointmentView[];
    expect(mine.map((a) => a.id)).toContain(apptId);
    const alarms = (await exec.get('/api/v1/appointments/alarms').expect(200))
      .body as AppointmentView[];
    expect(alarms.map((a) => a.id)).toContain(apptId);
    await outsider.get(`/api/v1/appointments/${apptId}`).expect(404);
  });

  it('30 minutes before: the client gets a reminder with their own time; the manager waits for setup', async () => {
    await reminders.runDue();
    const toClient = sent.filter((m) => m.to === CUSTOMER);
    expect(toClient).toHaveLength(1);
    const body = (toClient[0]?.text as { body: string }).body;
    expect(body).toContain('Ravi Client');
    expect(body).toContain('phone call');
    expect(body).toContain('India Standard Time');
    const v = (await exec.get(`/api/v1/appointments/${apptId}`).expect(200))
      .body as AppointmentView;
    expect(v.customerReminder.state).toBe('sent');
    expect(v.managerMessage).toMatchObject({
      state: 'failed',
      error: 'The manager has not saved their WhatsApp number in Settings.',
    });
    const page = (await exec.get(`/api/v1/inbox/conversations/${chatId}/messages`).expect(200))
      .body as MessagePage;
    expect(page.messages.some((m) => m.direction === 'outbound')).toBe(true);
    // Nothing is sent twice.
    await reminders.runDue();
    expect(sent.filter((m) => m.to === CUSTOMER)).toHaveLength(1);
  });

  it('the manager’s own WhatsApp gets the business’s template once it is set up', async () => {
    await manager
      .put('/api/v1/appointments/my-whatsapp')
      .send({ phone: '971500006602' })
      .expect(400);
    await manager
      .put('/api/v1/appointments/my-whatsapp')
      .send({ phone: MANAGER_PHONE })
      .expect(204);
    const stored = await db.user.findUniqueOrThrow({ where: { id: managerId } });
    expect(Buffer.from(stored.alertPhoneEnc ?? []).toString()).not.toContain('500006602');
    expect((await manager.get('/api/v1/appointments/my-whatsapp').expect(200)).body).toEqual({
      phone: MANAGER_PHONE,
    });
    const org = await db.organization.findFirstOrThrow();
    for (const [name, text] of [
      ['meeting_manager', 'Meeting with {{1}} at {{2}} ({{3}}), consultant {{4}}.'],
      ['meeting_client', 'Hi {{1}}, reminder of your {{3}} on {{2}}. {{4}}'],
    ] as const)
      await db.messageTemplate.create({
        data: {
          organizationId: org.id,
          wabaId: WABA,
          externalId: `apt-${name}`,
          name,
          language: 'en',
          category: 'UTILITY',
          status: 'APPROVED',
          parameterFormat: 'positional',
          components: [{ type: 'BODY', text }],
        },
      });
    const settings = {
      leadMinutes: 30,
      customerTemplateName: 'meeting_client',
      customerTemplateLanguage: 'en',
      managerTemplateName: 'meeting_manager',
      managerTemplateLanguage: 'en',
      managerChannelAccountId: accountId,
    };
    await manager.put('/api/v1/appointments/settings').send(settings).expect(403);
    const saved = (await founder.put('/api/v1/appointments/settings').send(settings).expect(200))
      .body as AppointmentSettingsView;
    expect(saved.templates).toEqual(
      expect.arrayContaining([{ name: 'meeting_manager', language: 'en', bodyVariables: 4 }]),
    );

    // Moving the appointment starts its reminders again.
    const moved = (
      await exec
        .patch(`/api/v1/appointments/${apptId}`)
        .send({ startsAt: inMinutes(25) })
        .expect(200)
    ).body as AppointmentView;
    expect(moved.customerReminder.state).toBe('waiting');
    expect(moved.managerMessage.state).toBe('waiting');
    await reminders.runDue();
    const toManager = sent.filter((m) => m.to === '971500006602');
    expect(toManager).toHaveLength(1);
    expect(toManager[0]).toMatchObject({
      type: 'template',
      template: { name: 'meeting_manager', language: { code: 'en' } },
    });
    const params = (
      (toManager[0]?.template as { components: { parameters: { text: string }[] }[] }).components[0]
        ?.parameters ?? []
    ).map((p) => p.text);
    expect(params[0]).toBe('Ravi Client');
    expect(params[2]).toBe('phone call');
    expect(params[3]).toBe('apt.exec');
    const v = (await manager.get(`/api/v1/appointments/${apptId}`).expect(200))
      .body as AppointmentView;
    expect(v.managerMessage.state).toBe('sent');
  });

  it('outside the 24-hour window the client gets the reminder template', async () => {
    await db.conversation.update({
      where: { id: chatId },
      data: { lastInboundAt: new Date(Date.now() - 2 * 24 * 60 * 60_000) },
    });
    const v = (
      await book(exec, {
        startsAt: inMinutes(10),
        kind: 'google_meet',
        joinUrl: 'https://meet.google.com/abc-defg-hij',
      }).expect(201)
    ).body as AppointmentView;
    await reminders.runDue();
    const last = sent.filter((m) => m.to === CUSTOMER).at(-1);
    expect(last).toMatchObject({ type: 'template', template: { name: 'meeting_client' } });
    const params = (
      (last?.template as { components: { parameters: { text: string }[] }[] }).components[0]
        ?.parameters ?? []
    ).map((p) => p.text);
    expect(params[0]).toBe('Ravi Client');
    expect(params[2]).toBe('Google Meet');
    expect(params[3]).toBe('https://meet.google.com/abc-defg-hij');
    const after = (await exec.get(`/api/v1/appointments/${v.id}`).expect(200))
      .body as AppointmentView;
    expect(after.customerReminder.state).toBe('sent');
  });

  it('a cancelled appointment sends nothing, and only its people can change it', async () => {
    const v = (await book(exec, { startsAt: inMinutes(15), remindCustomer: true }).expect(201))
      .body as AppointmentView;
    await outsider.patch(`/api/v1/appointments/${v.id}`).send({ status: 'cancelled' }).expect(404);
    await exec.patch(`/api/v1/appointments/${v.id}`).send({ status: 'cancelled' }).expect(200);
    const before = sent.length;
    await reminders.runDue();
    expect(sent.length).toBe(before);
    const audit = await db.auditLog.findFirst({
      where: { action: 'appointment.cancelled', entityId: v.id },
    });
    expect(audit).not.toBeNull();
  });
});
