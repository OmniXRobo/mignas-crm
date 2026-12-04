import { createVerify, generateKeyPairSync } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import { processWebhookInbox, signMetaPayload } from '@flydesk/inbox';
import type { ConversationSummary, MeetingLinkView, MeetingProvidersView } from '@flydesk/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * Meeting links (ADR 0046): a business connects its own Zoom (Server-to-Server OAuth) and Google
 * Workspace (service account with domain-wide delegation) accounts, and consultants make a link
 * for an appointment. Zoom, Google and graph.facebook.com are stand-ins on one local server.
 */
const PASSWORD = 'a long enough password 1';
const APP_ID = '1234567890124';
const APP_SECRET = 'abcdef0123456789abcdef0123456789';
const TOKEN = 'EAAG-meeting-links-token-00000000000';
const WABA = '500600704646';
const PHONE_ID = '100200304646';
const CUSTOMER = '447700906601';
const ZOOM_ACCOUNT = 'zoomAcct123';
const ZOOM_CLIENT = 'zoomClient123';
const ZOOM_SECRET = 'zoom-secret-value-1';
const SA_EMAIL = 'crm-links@biz-project.iam.gserviceaccount.com';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const SA_KEY = JSON.stringify({
  type: 'service_account',
  client_email: SA_EMAIL,
  private_key: PEM,
  private_key_id: 'kid-1',
});

let app: INestApplication;
let db: PrismaClient;
let fake: Server;
let founder: Agent;
let manager: Agent;
let exec: Agent;
let outsider: Agent;
let execId = '';
let chatId = '';
const zoomCalls: { user: string; body: Record<string, unknown> }[] = [];
const googleCalls: { claims: Record<string, unknown>; body?: Record<string, unknown> }[] = [];

function startFake(): Promise<string> {
  fake = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? '/', 'http://fake.test');
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString();
      // Zoom token: Basic client:secret, form account_credentials.
      if (req.method === 'POST' && url.pathname === '/zoom/oauth/token') {
        const form = new URLSearchParams(raw);
        const basic = `Basic ${Buffer.from(`${ZOOM_CLIENT}:${ZOOM_SECRET}`).toString('base64')}`;
        if (
          req.headers.authorization !== basic ||
          form.get('grant_type') !== 'account_credentials' ||
          form.get('account_id') !== ZOOM_ACCOUNT
        ) {
          send(400, { reason: 'Invalid client_id or client_secret', error: 'invalid_client' });
          return;
        }
        send(200, { access_token: 'zoom-at', token_type: 'bearer', expires_in: 3599 });
        return;
      }
      const zm = /^\/zoom\/v2\/users\/([^/]+)\/meetings$/.exec(url.pathname);
      if (req.method === 'POST' && zm) {
        if (req.headers.authorization !== 'Bearer zoom-at') {
          send(401, { code: 124, message: 'Invalid access token.' });
          return;
        }
        const user = decodeURIComponent(zm[1] ?? '');
        if (user === 'nobody@biz.test') {
          send(404, { code: 1001, message: 'User does not exist: nobody@biz.test.' });
          return;
        }
        zoomCalls.push({ user, body: JSON.parse(raw) as Record<string, unknown> });
        send(201, {
          id: 81234567890 + zoomCalls.length,
          join_url: `https://zoom.us/j/8123456789${String(zoomCalls.length)}`,
        });
        return;
      }
      // Google token: a JWT signed with the service account's key.
      if (req.method === 'POST' && url.pathname === '/google/token') {
        const form = new URLSearchParams(raw);
        const [h, c, sig] = (form.get('assertion') ?? '').split('.');
        const ok =
          form.get('grant_type') === 'urn:ietf:params:oauth:grant-type:jwt-bearer' &&
          h &&
          c &&
          sig &&
          createVerify('RSA-SHA256').update(`${h}.${c}`).verify(publicKey, sig, 'base64url');
        if (!ok) {
          send(400, { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' });
          return;
        }
        const header = JSON.parse(Buffer.from(h, 'base64url').toString()) as Record<
          string,
          unknown
        >;
        const claims = JSON.parse(Buffer.from(c, 'base64url').toString()) as Record<
          string,
          unknown
        >;
        if (claims.sub === 'outside@gmail.com') {
          send(401, {
            error: 'unauthorized_client',
            error_description:
              'Client is unauthorized to retrieve access tokens using this method.',
          });
          return;
        }
        googleCalls.push({ claims: { ...claims, kid: header.kid, alg: header.alg } });
        send(200, {
          access_token: `g-at-${String(claims.sub)}`,
          expires_in: 3599,
          token_type: 'Bearer',
        });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/meet/v2/spaces') {
        if (!req.headers.authorization?.startsWith('Bearer g-at-')) {
          send(401, {
            error: { code: 401, message: 'Request had invalid authentication credentials.' },
          });
          return;
        }
        const last = googleCalls.at(-1);
        if (last) last.body = JSON.parse(raw) as Record<string, unknown>;
        send(200, {
          name: 'spaces/jQCFfuBOdN5z',
          meetingUri: 'https://meet.google.com/abc-mnop-xyz',
          meetingCode: 'abc-mnop-xyz',
        });
        return;
      }
      // Meta Graph, for connecting the WhatsApp number.
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        send(401, { error: { message: 'Invalid OAuth access token', code: 190 } });
        return;
      }
      const path = url.pathname.replace(/^\/v[\d.]+\//, '');
      if (req.method === 'GET' && path === PHONE_ID) {
        send(200, { id: PHONE_ID, display_phone_number: '+971 4 555 0146', verified_name: 'MB' });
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
      send(404, { error: { message: 'Unknown path', code: 100 } });
    });
  });
  return new Promise((resolve) => {
    fake.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${String((fake.address() as AddressInfo).port)}`);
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
              metadata: { display_phone_number: '97145550146', phone_number_id: PHONE_ID },
              contacts: [{ profile: { name: 'Olivia Client' }, wa_id: CUSTOMER }],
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

const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

const link = (a: Agent, body: Record<string, unknown>) =>
  a.post('/api/v1/appointments/meeting-link').send({
    conversationId: chatId,
    customerTimeZone: 'Europe/London',
    startsAt: inHours(24),
    durationMin: 45,
    ...body,
  });

beforeAll(async () => {
  const base = await startFake();
  applyTestEnv({
    META_GRAPH_BASE_URL: base,
    WEBHOOK_BASE_URL: undefined,
    ZOOM_OAUTH_URL: `${base}/zoom/oauth/token`,
    ZOOM_API_BASE_URL: `${base}/zoom/v2`,
    GOOGLE_TOKEN_URL: `${base}/google/token`,
    GOOGLE_MEET_BASE_URL: `${base}/meet/v2`,
  });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  founder = (await staff('ml.founder@demo.test', 'founder')).agent;
  manager = (await staff('ml.manager@demo.test', 'team_leader', 'ml-sales')).agent;
  const e = await staff('ml.exec@biz.test', 'staff', 'ml-sales');
  exec = e.agent;
  execId = e.id;
  outsider = (await staff('ml.outsider@demo.test', 'staff', 'ml-other')).agent;
  await founder
    .put('/api/v1/whatsapp/app')
    .send({ appId: APP_ID, appSecret: APP_SECRET })
    .expect(204);
  const res = await founder.post('/api/v1/whatsapp/accounts').send({
    name: 'Meeting links number',
    wabaId: WABA,
    phoneNumberId: PHONE_ID,
    accessToken: TOKEN,
    departmentKey: 'ml-sales',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const accountId = (res.body as { id: string }).id;
  await customerWrites('wamid.MLIN1', 'Can we do a Zoom call?');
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
  await new Promise((r) => fake.close(r));
});

describe('meeting links', () => {
  it('says "not connected" until a manager connects an account', async () => {
    const v = (await exec.get('/api/v1/appointments/meeting-providers').expect(200))
      .body as MeetingProvidersView;
    expect(v).toEqual({ zoom: null, googleMeet: null, can: { edit: false } });
    const r = await link(exec, { provider: 'zoom' }).expect(503);
    expect((r.body as { detail: string }).detail).toMatch(/Zoom is not connected/);
  });

  it('only managers connect Zoom, and wrong credentials are refused', async () => {
    const zoom = {
      provider: 'zoom',
      accountId: ZOOM_ACCOUNT,
      clientId: ZOOM_CLIENT,
      clientSecret: ZOOM_SECRET,
      hostUser: 'me',
    };
    await exec.put('/api/v1/appointments/meeting-providers').send(zoom).expect(403);
    const bad = await founder
      .put('/api/v1/appointments/meeting-providers')
      .send({ ...zoom, clientSecret: 'wrong-secret-xx' })
      .expect(400);
    expect(JSON.stringify(bad.body)).toMatch(/Invalid client_id or client_secret/);
    const ok = await founder.put('/api/v1/appointments/meeting-providers').send(zoom);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const v = ok.body as MeetingProvidersView;
    expect(v.zoom).toMatchObject({
      accountId: ZOOM_ACCOUNT,
      clientId: ZOOM_CLIENT,
      hostUser: 'me',
    });
    expect(JSON.stringify(v)).not.toContain(ZOOM_SECRET);
    // The secret is stored encrypted, and saving again without it keeps it.
    const row = await db.meetingProvider.findFirstOrThrow({ where: { provider: 'zoom' } });
    expect(Buffer.from(row.secretEnc).toString()).not.toContain(ZOOM_SECRET);
    await founder
      .put('/api/v1/appointments/meeting-providers')
      .send({ ...zoom, clientSecret: '' })
      .expect(200);
    const audit = await db.auditLog.findMany({ where: { action: 'meeting_provider.saved' } });
    expect(audit.length).toBe(2);
    expect(JSON.stringify(audit.map((a) => a.diff))).not.toContain(ZOOM_SECRET);
  });

  it('a consultant makes a Zoom link; overlapping meetings on one host are flagged', async () => {
    const startsAt = inHours(24);
    const r = await link(exec, { provider: 'zoom', startsAt });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const v = r.body as MeetingLinkView;
    expect(v).toEqual({ joinUrl: 'https://zoom.us/j/81234567891', host: 'me', overlapping: 0 });
    expect(zoomCalls.at(-1)).toEqual({
      user: 'me',
      body: {
        topic: 'Meeting with Olivia Client',
        type: 2,
        start_time: startsAt.replace(/\.\d{3}Z$/, 'Z'),
        duration: 45,
        timezone: 'Europe/London',
      },
    });
    await exec
      .post('/api/v1/appointments')
      .send({
        conversationId: chatId,
        startsAt,
        durationMin: 45,
        customerTimeZone: 'Europe/London',
        kind: 'zoom',
        joinUrl: v.joinUrl,
      })
      .expect(201);
    const again = (await link(exec, { provider: 'zoom', startsAt: inHours(24.5) }).expect(201))
      .body as MeetingLinkView;
    expect(again.overlapping).toBe(1);
    await link(outsider, { provider: 'zoom' }).expect(404);
    const audit = await db.auditLog.count({ where: { action: 'appointment.link_created' } });
    expect(audit).toBe(2);
  });

  it('with per-consultant hosts the meeting is the consultant’s; Zoom’s errors are shown', async () => {
    const base = { provider: 'zoom', accountId: ZOOM_ACCOUNT, clientId: ZOOM_CLIENT };
    await founder
      .put('/api/v1/appointments/meeting-providers')
      .send({ ...base, hostUser: 'nobody@biz.test', perConsultant: true })
      .expect(200);
    const v = (await link(exec, { provider: 'zoom', startsAt: inHours(24.5) }).expect(201))
      .body as MeetingLinkView;
    expect(v.host).toBe('ml.exec@biz.test');
    expect(zoomCalls.at(-1)?.user).toBe('ml.exec@biz.test');
    // Without an email the consultant falls back to the business's host, which Zoom doesn't know.
    await db.user.update({ where: { id: execId }, data: { email: null, loginId: 'mlexec' } });
    const r = await link(exec, { provider: 'zoom' }).expect(502);
    expect((r.body as { detail: string }).detail).toMatch(/User does not exist/);
    await db.user.update({
      where: { id: execId },
      data: { email: 'ml.exec@biz.test', loginId: null },
    });
  });

  it('Google Meet: a service account acting as a Workspace user makes a Meet space', async () => {
    const meet = { provider: 'google_meet', hostEmail: 'meetings@biz.test', openAccess: false };
    const missing = await founder
      .put('/api/v1/appointments/meeting-providers')
      .send(meet)
      .expect(400);
    expect(JSON.stringify(missing.body)).toMatch(/service account key/);
    await founder
      .put('/api/v1/appointments/meeting-providers')
      .send({ ...meet, serviceAccountKey: '{"type":"authorized_user"}' })
      .expect(400);
    const refused = await founder
      .put('/api/v1/appointments/meeting-providers')
      .send({ ...meet, serviceAccountKey: SA_KEY, hostEmail: 'outside@gmail.com' })
      .expect(400);
    expect(JSON.stringify(refused.body)).toMatch(/unauthorized/);
    const ok = await founder
      .put('/api/v1/appointments/meeting-providers')
      .send({ ...meet, serviceAccountKey: SA_KEY });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const view = ok.body as MeetingProvidersView;
    expect(view.googleMeet).toMatchObject({
      clientEmail: SA_EMAIL,
      hostEmail: 'meetings@biz.test',
      openAccess: false,
    });
    expect(JSON.stringify(view)).not.toContain('PRIVATE KEY');
    const row = await db.meetingProvider.findFirstOrThrow({ where: { provider: 'google_meet' } });
    expect(Buffer.from(row.secretEnc).toString()).not.toContain('PRIVATE KEY');

    const r = await link(exec, { provider: 'google_meet' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toEqual({
      joinUrl: 'https://meet.google.com/abc-mnop-xyz',
      host: 'meetings@biz.test',
      overlapping: 0,
    });
    const call = googleCalls.at(-1);
    expect(call?.claims).toMatchObject({
      iss: SA_EMAIL,
      sub: 'meetings@biz.test',
      scope: 'https://www.googleapis.com/auth/meetings.space.created',
      aud: 'https://oauth2.googleapis.com/token',
      kid: 'kid-1',
      alg: 'RS256',
    });
    expect(Number(call?.claims.exp) - Number(call?.claims.iat)).toBe(3600);
    expect(call?.body).toEqual({ config: { accessType: 'TRUSTED' } });
  });

  it('removing a provider is for managers and is audited', async () => {
    await exec.delete('/api/v1/appointments/meeting-providers/zoom').expect(403);
    await founder.delete('/api/v1/appointments/meeting-providers/zoom').expect(204);
    await founder.delete('/api/v1/appointments/meeting-providers/zoom').expect(404);
    await founder.delete('/api/v1/appointments/meeting-providers/teams').expect(400);
    await link(exec, { provider: 'zoom' }).expect(503);
    expect(await db.auditLog.count({ where: { action: 'meeting_provider.removed' } })).toBe(1);
  });
});
