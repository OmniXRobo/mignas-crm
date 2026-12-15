import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, parseKeyring, type PrismaClient } from '@flydesk/db';
import { processWebhookInbox, signMetaPayload } from '@flydesk/inbox';
import { sweepGenerate, sweepPublish } from '@flydesk/social';
import type {
  MetaCheckView,
  SocialMetaConnectView,
  SocialMetaPagesView,
  SocialAiWriteView,
  SocialPlanView,
  SocialAiSettingsView,
  SocialPostsView,
  SocialPostView,
  SocialSetupView,
  SocialThreadDetail,
  SocialThreadView,
} from '@flydesk/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * The social inbox and AI posts over real HTTP (ADR 0047): a Social Media Manager connects a
 * Facebook Page (and its Instagram) with a Page token against a stand-in for graph.facebook.com,
 * Page webhooks file DMs and comments, managers give a thread to two consultants who then see
 * and answer it, the 24-hour rule holds, and a post goes out only after approval.
 */
const PASSWORD = 'a long enough password 1';
const APP_ID = '2234567890123';
const APP_SECRET = 'bbcdef0123456789abcdef0123456789';
const PAGE = '777000999111';
const IG = '178400000000001';
const PAGE_TOKEN = 'EAAG-social-page-token-000000000000';
/** A System User token: it reads the Page, but /me answers with the System User. */
const SYSTEM_USER_TOKEN = 'EAAG-system-user-token-0000000000000';
/** A short-lived User token of a Page admin, and the long-lived one Meta swaps it for (ADR 0056). */
const USER_TOKEN = 'EAAG-short-user-token-00000000000000';
const LONG_USER_TOKEN = 'EAAG-long-user-token-000000000000000';
const SHORT_PAGE_TOKEN = 'EAAG-short-page-token-0000000000000';
const exchanges: string[] = [];
const ANTHROPIC_KEY = 'sk-ant-test-key-000000000000';
const GEMINI_KEY = 'AIzaSy-test-gemini-key-0000000000';
/** A 1×1 PNG, standing in for a photo staff upload. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

let app: INestApplication;
let db: PrismaClient;
let graph: Server;
let graphUrl = '';
let founder: Agent;
let manager: Agent;
let consultant: Agent;
let other: Agent;
let consultantId = '';
let colleagueId = '';
const subscribed: string[] = [];
const sent: unknown[] = [];
const published: unknown[] = [];

function startGraph(): Promise<string> {
  graph = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? '/', 'http://graph.test');
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      if (url.pathname === '/v25.0/oauth/access_token') {
        const q = url.searchParams;
        if (
          q.get('grant_type') === 'fb_exchange_token' &&
          q.get('client_id') === APP_ID &&
          q.get('client_secret') === APP_SECRET &&
          q.get('fb_exchange_token') === USER_TOKEN
        ) {
          exchanges.push('ok');
          send(200, { access_token: LONG_USER_TOKEN, token_type: 'bearer', expires_in: 5183944 });
          return;
        }
        send(400, { error: { message: 'Invalid OAuth access token', code: 190 } });
        return;
      }
      const user = [USER_TOKEN, LONG_USER_TOKEN].find(
        (tk) => req.headers.authorization === `Bearer ${tk}`,
      );
      if (user) {
        if (url.pathname === '/v25.0/me') {
          send(200, { id: '10000000000001', name: 'Page Admin' });
          return;
        }
        if (url.pathname === '/v25.0/me/accounts') {
          send(200, {
            data: [
              {
                id: PAGE,
                name: 'Mignas Business Investment',
                access_token: user === LONG_USER_TOKEN ? PAGE_TOKEN : SHORT_PAGE_TOKEN,
              },
              { id: '888000111222', name: 'Another Page', access_token: 'EAAG-other-page-0000000' },
            ],
            paging: { cursors: { before: 'a', after: 'b' } },
          });
          return;
        }
        send(403, { error: { message: '(#210) A page access token is required', code: 210 } });
        return;
      }
      if (req.headers.authorization === `Bearer ${SYSTEM_USER_TOKEN}`) {
        if (url.pathname === '/v25.0/me') {
          send(200, { id: '61550000000001', name: 'CRM System User' });
          return;
        }
        send(403, {
          error: { message: '(#210) A page access token is required', code: 210 },
        });
        return;
      }
      if (req.headers.authorization !== `Bearer ${PAGE_TOKEN}`) {
        send(400, { error: { message: 'Invalid OAuth access token', code: 190 } });
        return;
      }
      if (url.pathname === '/v25.0/me' && req.method === 'GET') {
        send(200, { id: PAGE, name: 'Mignas Business Investment' });
        return;
      }
      if (url.pathname === '/v25.0/debug_token' && req.method === 'GET') {
        send(200, {
          data: {
            type: 'PAGE',
            is_valid: url.searchParams.get('input_token') === PAGE_TOKEN,
            expires_at: 0,
            scopes: [
              'pages_show_list',
              'pages_manage_metadata',
              'pages_messaging',
              'pages_read_engagement',
              'pages_read_user_content',
              'pages_manage_engagement',
              'pages_manage_posts',
              'instagram_basic',
              'instagram_manage_messages',
              'instagram_manage_comments',
              'instagram_content_publish',
            ],
          },
        });
        return;
      }
      if (url.pathname === `/v25.0/${PAGE}/conversations` && req.method === 'GET') {
        send(200, { data: [] });
        return;
      }
      if (url.pathname === `/v25.0/${PAGE}/posts` && req.method === 'GET') {
        send(200, { data: [{ id: `${PAGE}_1` }] });
        return;
      }
      if (url.pathname === `/v25.0/${PAGE}_1/comments` && req.method === 'GET') {
        send(200, { data: [] });
        return;
      }
      if (url.pathname === `/v25.0/${PAGE}` && req.method === 'GET') {
        send(200, {
          id: PAGE,
          name: 'Mignas Business Investment',
          instagram_business_account: { id: IG, username: 'mignas.biz' },
        });
        return;
      }
      if (url.pathname === `/v25.0/${PAGE}/subscribed_apps` && req.method === 'POST') {
        subscribed.push(url.searchParams.get('subscribed_fields') ?? '');
        send(200, { success: true });
        return;
      }
      if (url.pathname === `/v25.0/${PAGE}/messages` && req.method === 'POST') {
        sent.push(JSON.parse(body));
        send(200, { recipient_id: 'PSID1', message_id: `mid.out.${String(sent.length)}` });
        return;
      }
      if (url.pathname === `/v25.0/${PAGE}/feed` && req.method === 'POST') {
        published.push(JSON.parse(body));
        send(200, { id: `${PAGE}_555` });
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

async function staff(email: string, roleKey: string) {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  const user = await db.user.upsert({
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
  return { id: user.id, agent: (await signInAndEnroll(app, email, PASSWORD)).agent };
}

async function webhook(payload: unknown): Promise<void> {
  const raw = JSON.stringify(payload);
  await request(app.getHttpServer() as never)
    .post('/api/v1/webhooks/meta')
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', signMetaPayload(raw, APP_SECRET))
    .send(raw)
    .expect(200);
  const rows = await db.webhookInbox.findMany({ where: { processedAt: null } });
  for (const r of rows) await processWebhookInbox(db, r.id);
}

const threads = async (a: Agent, q = '') =>
  (await a.get(`/api/v1/social/threads${q}`).expect(200)).body as SocialThreadView[];

beforeAll(async () => {
  graphUrl = await startGraph();
  applyTestEnv({ META_GRAPH_BASE_URL: graphUrl, WEBHOOK_BASE_URL: undefined });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  founder = (await staff('so.founder@demo.test', 'founder')).agent;
  manager = (await staff('so.manager@demo.test', 'social_manager')).agent;
  const c = await staff('so.consultant@demo.test', 'staff');
  consultant = c.agent;
  consultantId = c.id;
  other = (await staff('so.other@demo.test', 'staff')).agent;
  colleagueId = (await staff('so.colleague@demo.test', 'staff')).id;
  await founder
    .put('/api/v1/whatsapp/app')
    .send({ appId: APP_ID, appSecret: APP_SECRET })
    .expect(204);
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
  await new Promise((r) => graph.close(r));
});

describe('social accounts', () => {
  it('a Social Media Manager connects a Page and its Instagram; staff cannot', async () => {
    await consultant
      .post('/api/v1/social/setup/meta')
      .send({ pageId: PAGE, accessToken: PAGE_TOKEN })
      .expect(403);
    const bad = await manager
      .post('/api/v1/social/setup/meta')
      .send({ pageId: PAGE, accessToken: 'EAAG-wrong-token-000000000000000' })
      .expect(400);
    expect(JSON.stringify(bad.body)).toContain('Invalid OAuth access token');
    expect(JSON.stringify(bad.body)).toContain('GET /me?fields=id,name');
    // A System User token is refused before anything is saved, with the reason.
    const sys = await manager
      .post('/api/v1/social/setup/meta')
      .send({ pageId: PAGE, accessToken: SYSTEM_USER_TOKEN })
      .expect(400);
    expect(JSON.stringify(sys.body)).toContain('User or System User token');
    expect(JSON.stringify(sys.body)).not.toContain(SYSTEM_USER_TOKEN);
    // The check tests each call on its own and never returns the token.
    const check = (
      await manager
        .post('/api/v1/social/setup/meta/check')
        .send({ pageId: PAGE, accessToken: `  ${PAGE_TOKEN}  ` })
        .expect(200)
    ).body as MetaCheckView;
    expect(check.ok).toBe(true);
    expect(check.tokenType).toBe('PAGE');
    expect(check.steps.map((st) => [st.id, st.result])).toEqual([
      ['me', 'passed'],
      ['token', 'passed'],
      ['page', 'passed'],
      ['subscribe', 'skipped'],
      ['conversations', 'passed'],
      ['posts', 'passed'],
      ['comments', 'passed'],
    ]);
    expect(JSON.stringify(check)).not.toContain(PAGE_TOKEN);
    expect(subscribed).toEqual([]);
    const ok = await manager
      .post('/api/v1/social/setup/meta')
      .send({ pageId: PAGE, accessToken: PAGE_TOKEN })
      .expect(201);
    const connected = ok.body as SocialMetaConnectView;
    expect(connected.accounts.map((a) => a.platform)).toEqual(['facebook', 'instagram']);
    expect(connected.check.steps.find((st) => st.id === 'subscribe')?.result).toBe('passed');
    expect(JSON.stringify(connected)).not.toContain(PAGE_TOKEN);
    expect(subscribed).toEqual(['messages,message_echoes,feed']);
    const fb = connected.accounts.find((a) => a.platform === 'facebook');
    const saved = (
      await manager.post(`/api/v1/social/setup/accounts/${fb?.id ?? ''}/check`).expect(200)
    ).body as MetaCheckView;
    expect(saved.ok).toBe(true);
    await consultant.post(`/api/v1/social/setup/accounts/${fb?.id ?? ''}/check`).expect(403);
    const row = await db.socialAccount.findFirstOrThrow({ where: { externalId: PAGE } });
    expect(Buffer.from(row.credentialsEnc ?? []).toString()).not.toContain(PAGE_TOKEN);
    const setup = (await manager.get('/api/v1/social/setup').expect(200)).body as SocialSetupView;
    expect(setup.redirectUrls.x).toBe('http://crm.demo.test/api/v1/social/oauth/x/callback');
    expect(setup.ai.ready).toEqual({ text: false, image: false });
  });

  it('a User token is made long-lived and swapped for the Page’s own token (ADR 0056)', async () => {
    await consultant
      .post('/api/v1/social/setup/meta/pages')
      .send({ accessToken: USER_TOKEN })
      .expect(403);
    const found = (
      await manager
        .post('/api/v1/social/setup/meta/pages')
        .send({ accessToken: USER_TOKEN })
        .expect(200)
    ).body as SocialMetaPagesView;
    expect(found).toMatchObject({ kind: 'user', exchanged: true, appSaved: true });
    expect(found.pages.map((p) => p.id)).toEqual([PAGE, '888000111222']);
    for (const tk of [USER_TOKEN, LONG_USER_TOKEN, PAGE_TOKEN, APP_SECRET])
      expect(JSON.stringify(found)).not.toContain(tk);
    const page = (
      await manager
        .post('/api/v1/social/setup/meta/pages')
        .send({ accessToken: PAGE_TOKEN })
        .expect(200)
    ).body as SocialMetaPagesView;
    expect(page).toMatchObject({ kind: 'page', pages: [{ id: PAGE }] });
    const wrong = await manager
      .post('/api/v1/social/setup/meta')
      .send({ pageId: '999000111222', accessToken: USER_TOKEN })
      .expect(400);
    expect(JSON.stringify(wrong.body)).toContain('cannot manage Page 999000111222');
    expect(JSON.stringify(wrong.body)).toContain('Another Page (888000111222)');
    const ok = (
      await manager
        .post('/api/v1/social/setup/meta')
        .send({ pageId: PAGE, accessToken: USER_TOKEN })
        .expect(201)
    ).body as SocialMetaConnectView;
    expect(ok.check.ok).toBe(true);
    expect(ok.check.tokenType).toBe('PAGE');
    expect(exchanges.length).toBeGreaterThanOrEqual(2);
    // The stored token is the Page's own long-lived token: the saved-token check passes.
    const fb = ok.accounts.find((a) => a.platform === 'facebook');
    const saved = (
      await manager.post(`/api/v1/social/setup/accounts/${fb?.id ?? ''}/check`).expect(200)
    ).body as MetaCheckView;
    expect(saved.ok).toBe(true);
    expect(fb?.tokenExpiresAt).toBeNull();
  });

  it('OAuth needs the business’s own developer app first', async () => {
    const r = await manager.post('/api/v1/social/oauth/x/start').expect(503);
    expect(JSON.stringify(r.body)).toContain('client id and secret');
    await manager
      .put('/api/v1/social/setup/apps')
      .send({ platform: 'x', clientId: 'x-client-id', clientSecret: 'x-secret-value' })
      .expect(204);
    const start = (await manager.post('/api/v1/social/oauth/x/start').expect(201)).body as {
      url: string;
    };
    const url = new URL(start.url);
    expect(url.origin + url.pathname).toBe('https://x.com/i/oauth2/authorize');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBeTruthy();
    // A state from someone else's sign-in is refused.
    const cb = await consultant
      .get(`/api/v1/social/oauth/x/callback?code=abc&state=${url.searchParams.get('state') ?? ''}`)
      .expect(403);
    expect(cb.status).toBe(403);
  });
});

describe('social inbox', () => {
  it('files Messenger messages and Page comments; staff see none until given them', async () => {
    const now = Math.floor(Date.now() / 1000);
    await webhook({
      object: 'page',
      entry: [
        {
          id: PAGE,
          time: now,
          messaging: [
            {
              sender: { id: 'PSID1' },
              recipient: { id: PAGE },
              timestamp: now * 1000,
              message: { mid: 'mid.in.1', text: 'Is the restaurant still for sale?' },
            },
          ],
        },
        {
          id: PAGE,
          time: now,
          changes: [
            {
              field: 'feed',
              value: {
                item: 'comment',
                verb: 'add',
                comment_id: `${PAGE}_1_C1`,
                post_id: `${PAGE}_1`,
                parent_id: `${PAGE}_1`,
                message: 'Price please',
                from: { id: 'U9', name: 'Sara' },
                created_time: now,
              },
            },
          ],
        },
      ],
    });
    // The same webhook again files nothing twice.
    await webhook({
      object: 'page',
      entry: [
        {
          id: PAGE,
          messaging: [
            {
              sender: { id: 'PSID1' },
              recipient: { id: PAGE },
              timestamp: now * 1000,
              message: { mid: 'mid.in.1', text: 'Is the restaurant still for sale?' },
            },
          ],
        },
      ],
    });
    const all = await threads(manager);
    expect(all.map((t) => [t.kind, t.platform, t.unreadCount]).sort()).toEqual([
      ['comment', 'facebook', 1],
      ['dm', 'facebook', 1],
    ]);
    expect(await threads(consultant)).toEqual([]);
  });

  it('a manager gives a chat to two consultants; they see and answer it, others do not', async () => {
    const dm = (await threads(manager, '?kind=dm'))[0];
    expect(dm).toBeTruthy();
    await consultant
      .put(`/api/v1/social/threads/${dm?.id ?? ''}/assignees`)
      .send({ userIds: [consultantId] })
      .expect(403);
    await manager
      .put(`/api/v1/social/threads/${dm?.id ?? ''}/assignees`)
      .send({ userIds: [consultantId, colleagueId] })
      .expect(204);
    const mine = await threads(consultant);
    expect(mine.map((t) => t.id)).toEqual([dm?.id]);
    expect(mine[0]?.assignees.map((a) => a.id).sort()).toEqual([consultantId, colleagueId].sort());
    expect(await threads(other)).toEqual([]);
    await other.get(`/api/v1/social/threads/${dm?.id ?? ''}`).expect(404);

    const r = (
      await consultant
        .post(`/api/v1/social/threads/${dm?.id ?? ''}/reply`)
        .send({ text: 'Yes, it is. Shall we call you?' })
        .expect(201)
    ).body as SocialThreadDetail;
    expect(r.messages.at(-1)).toMatchObject({ direction: 'outbound', status: 'sent' });
    expect(sent.at(-1)).toEqual({
      recipient: { id: 'PSID1' },
      messaging_type: 'RESPONSE',
      message: { text: 'Yes, it is. Shall we call you?' },
    });
    // Meta's echo of the same message is not filed twice.
    await webhook({
      object: 'page',
      entry: [
        {
          id: PAGE,
          messaging: [
            {
              sender: { id: PAGE },
              recipient: { id: 'PSID1' },
              timestamp: Date.now(),
              message: { mid: 'mid.out.1', text: 'Yes, it is. Shall we call you?', is_echo: true },
            },
          ],
        },
      ],
    });
    const after = (await consultant.get(`/api/v1/social/threads/${dm?.id ?? ''}`).expect(200))
      .body as SocialThreadDetail;
    expect(after.messages.filter((m) => m.direction === 'outbound')).toHaveLength(1);
    const audit = await db.auditLog.findFirst({ where: { action: 'social_inbox.assigned' } });
    expect(audit?.diff).toMatchObject({ after: [consultantId, colleagueId] });
  });

  it('refuses a Messenger reply after the 24-hour window', async () => {
    const dm = (await threads(manager, '?kind=dm'))[0];
    await db.socialThread.update({
      where: { id: dm?.id ?? '' },
      data: { lastInboundAt: new Date(Date.now() - 25 * 3_600_000) },
    });
    const d = (await manager.get(`/api/v1/social/threads/${dm?.id ?? ''}`).expect(200))
      .body as SocialThreadDetail;
    expect(d.replyBlocked).toMatch(/24 hours/);
    await manager
      .post(`/api/v1/social/threads/${dm?.id ?? ''}/reply`)
      .send({ text: 'Hello again' })
      .expect(400);
  });
});

describe('AI posts', () => {
  it('needs the AI keys, stores them encrypted, and keeps staff out', async () => {
    const fb = await db.socialAccount.findFirstOrThrow({ where: { externalId: PAGE } });
    const body = {
      brief: 'A profitable cafe in JLT is for sale',
      accountIds: [fb.id],
      scheduledFor: new Date(Date.now() + 3_600_000).toISOString(),
      withImage: false,
    };
    await manager.post('/api/v1/social/posts').send(body).expect(503);
    await manager
      .put('/api/v1/social/setup/ai')
      .send({
        textProvider: 'anthropic',
        textModel: 'claude-sonnet-5-5',
        imageModel: 'gpt-image-2',
        anthropicKey: ANTHROPIC_KEY,
        language: 'both',
      })
      .expect(200);
    const setting = await db.appSetting.findFirstOrThrow({ where: { key: 'social.ai' } });
    expect(JSON.stringify(setting.value)).not.toContain(ANTHROPIC_KEY);
    await consultant.post('/api/v1/social/posts').send(body).expect(403);
    await consultant.get('/api/v1/social/posts').expect(403);
    const created = await manager.post('/api/v1/social/posts').send(body).expect(201);
    expect(created.body).toMatchObject({ status: 'generating', withImage: false });
  });

  it('publishes only after approval, at its time', async () => {
    const post = await db.socialPost.findFirstOrThrow({ where: { status: 'generating' } });
    // What the worker's drafting step leaves behind.
    await db.socialPostTarget.updateMany({
      where: { postId: post.id },
      data: { caption: 'Cafe for sale in JLT. Message us for details.' },
    });
    await db.socialPost.update({
      where: { id: post.id },
      data: { status: 'awaiting_approval', scheduledFor: new Date(Date.now() - 1000), version: 2 },
    });
    const deps = {
      prisma: db,
      keyring: parseKeyring(`1:${inject('encryptionKey')}`, 1),
      store: null,
      graphBase: graphUrl,
      graphVersion: 'v25.0',
      linkedinVersion: '202605',
      publicApiUrl: null,
    };
    expect(await sweepPublish(deps)).toEqual({ published: 0, failed: 0 });
    const waiting = (await manager.get('/api/v1/social/posts?status=waiting').expect(200))
      .body as SocialPostsView;
    expect(waiting.posts[0]).toMatchObject({ id: post.id, status: 'awaiting_approval' });
    expect((await manager.get('/api/v1/social/posts/waiting').expect(200)).body).toEqual({
      posts: 1,
    });
    await manager
      .post(`/api/v1/social/posts/${post.id}/decision`)
      .send({ version: 1, decision: 'approve' })
      .expect(409);
    await manager
      .post(`/api/v1/social/posts/${post.id}/decision`)
      .send({ version: 2, decision: 'approve' })
      .expect(201);
    expect(await sweepPublish(deps)).toEqual({ published: 1, failed: 0 });
    expect(published).toEqual([{ message: 'Cafe for sale in JLT. Message us for details.' }]);
    const done = await db.socialPost.findUniqueOrThrow({
      where: { id: post.id },
      include: { targets: true },
    });
    expect(done.status).toBe('published');
    expect(done.targets[0]?.url).toBe(`https://www.facebook.com/${PAGE}_555`);
    const actions = (
      await db.auditLog.findMany({ where: { entityId: post.id }, orderBy: { seq: 'asc' } })
    ).map((a) => a.action);
    expect(actions).toEqual([
      'social_post.requested',
      'social_post.approved',
      'social_post.published',
    ]);
  });

  it('writes a library post with the AI, without saving anything (ADR 0056)', async () => {
    await manager
      .put('/api/v1/social/setup/ai')
      .send({
        textProvider: 'anthropic',
        textModel: 'claude-sonnet-5-5',
        imageModel: 'gpt-image-2',
        anthropicKey: ANTHROPIC_KEY,
        language: 'en',
      })
      .expect(200);
    const real = globalThis.fetch;
    const asked: string[] = [];
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith('https://api.anthropic.com/')) return real(input, init);
      asked.push(typeof init?.body === 'string' ? init.body : '');
      return Promise.resolve(
        new Response(
          JSON.stringify({
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  title: 'Company setup in Dubai',
                  caption: 'Start your UAE company this month.\n\nMessage us on WhatsApp.',
                  hashtags: ['Dubai', '#UAE business', 'Dubai'],
                }),
              },
            ],
          }),
          { status: 200 },
        ),
      );
    });
    try {
      await consultant
        .post('/api/v1/social/library/ai-write')
        .send({ brief: 'UAE company setup' })
        .expect(403);
      await manager.post('/api/v1/social/library/ai-write').send({ brief: 'x' }).expect(400);
      const r = (
        await manager
          .post('/api/v1/social/library/ai-write')
          .send({ brief: 'UAE company setup', caption: 'Old caption', hashtags: '#old' })
          .expect(200)
      ).body as SocialAiWriteView;
      expect(r).toEqual({
        title: 'Company setup in Dubai',
        caption: 'Start your UAE company this month.\n\nMessage us on WhatsApp.',
        hashtags: '#Dubai #UAEbusiness',
      });
      expect(asked).toHaveLength(1);
      expect(asked[0]).toContain('UAE company setup');
      expect(asked[0]).toContain('Old caption');
      const audit = await db.auditLog.findFirst({
        where: { action: 'social_content.ai_written' },
        orderBy: { seq: 'desc' },
      });
      expect(audit?.metadata).toMatchObject({ provider: 'anthropic', improved: true });
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps posting plans', async () => {
    const fb = await db.socialAccount.findFirstOrThrow({ where: { externalId: PAGE } });
    const plan = (
      await manager
        .post('/api/v1/social/plans')
        .send({
          name: 'Weekly listings',
          weekdays: [1, 4],
          timeOfDay: '10:00',
          timeZone: 'Asia/Dubai',
          accountIds: [fb.id],
          topics: ['New businesses for sale', 'How we value a business'],
        })
        .expect(201)
    ).body as SocialPlanView;
    expect(plan.nextSlotAt).toBeTruthy();
    const ig = await db.socialAccount.findFirstOrThrow({ where: { externalId: IG } });
    await manager
      .post('/api/v1/social/plans')
      .send({
        name: 'Bad',
        weekdays: [1],
        timeOfDay: '10:00',
        timeZone: 'Asia/Dubai',
        accountIds: [ig.id, '0190a5d2-7c4e-7b1a-9b3c-1234567890ab'],
        topics: ['x x x'],
      })
      .expect(400);
  });

  it('serves no image under an unknown public name', async () => {
    await request(app.getHttpServer() as never)
      .get(`/api/v1/social/media/${'a'.repeat(32)}.jpg`)
      .expect(404);
  });
});

describe('Gemini free tier and our own photos (ADR 0050)', () => {
  const calls: string[] = [];
  /** Gemini answering that the free daily quota is used up. */
  const quotaFetch = ((url: string) => {
    calls.push(url);
    return Promise.resolve(
      new Response(
        JSON.stringify({
          error: {
            code: 429,
            status: 'RESOURCE_EXHAUSTED',
            message: 'You exceeded your current quota.',
            details: [
              {
                '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
                violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }],
              },
            ],
          },
        }),
        { status: 429 },
      ),
    );
  }) as typeof fetch;
  const deps = () => ({
    prisma: db,
    keyring: parseKeyring(`1:${inject('encryptionKey')}`, 1),
    store: null,
    graphBase: graphUrl,
    graphVersion: 'v25.0',
    linkedinVersion: '202605',
    publicApiUrl: null,
    fetch: quotaFetch,
  });
  let postId = '';

  it('saves the Gemini key encrypted and offers free-tier models only', async () => {
    const base = { textProvider: 'gemini', imageModel: 'gpt-image-2', language: 'en' };
    await manager
      .put('/api/v1/social/setup/ai')
      .send({ ...base, textModel: 'gemini-3.1-pro-preview', geminiKey: GEMINI_KEY })
      .expect(400);
    await consultant
      .put('/api/v1/social/setup/ai')
      .send({ ...base, textModel: 'gemini-3.8-flash', geminiKey: GEMINI_KEY })
      .expect(403);
    const saved = (
      await manager
        .put('/api/v1/social/setup/ai')
        .send({ ...base, textModel: 'gemini-3.8-flash', geminiKey: GEMINI_KEY })
        .expect(200)
    ).body as SocialAiSettingsView;
    expect(saved).toMatchObject({
      textProvider: 'gemini',
      textModel: 'gemini-3.8-flash',
      hasGeminiKey: true,
      hasAnthropicKey: true,
      imageProvider: 'none',
      ready: { text: true, image: false },
    });
    const setting = await db.appSetting.findFirstOrThrow({ where: { key: 'social.ai' } });
    expect(JSON.stringify(setting.value)).not.toContain(GEMINI_KEY);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'social_ai.saved' },
      orderBy: { seq: 'desc' },
    });
    expect(audit.metadata).toMatchObject({ textProvider: 'gemini', geminiKeyChanged: true });
    expect(JSON.stringify(audit.metadata)).not.toContain(GEMINI_KEY);
  });

  it('refuses AI photos unless the admin turned them on, and takes our own photo', async () => {
    const fb = await db.socialAccount.findFirstOrThrow({ where: { externalId: PAGE } });
    const body = {
      brief: 'Our new office in Business Bay is open',
      accountIds: [fb.id],
      scheduledFor: new Date(Date.now() + 3_600_000).toISOString(),
    };
    await manager
      .post('/api/v1/social/posts')
      .send({ ...body, withImage: true })
      .expect(400);
    const post = (
      await manager
        .post('/api/v1/social/posts')
        .send({ ...body, withImage: false })
        .expect(201)
    ).body as SocialPostView;
    postId = post.id;
    await manager
      .post(`/api/v1/social/posts/${postId}/photo`)
      .field('version', String(post.version))
      .attach('file', Buffer.from('%PDF-1.4 not a photo'), 'photo.jpg')
      .expect(400);
    await consultant
      .post(`/api/v1/social/posts/${postId}/photo`)
      .field('version', String(post.version))
      .attach('file', PNG, 'office.png')
      .expect(403);
    const withPhoto = (
      await manager
        .post(`/api/v1/social/posts/${postId}/photo`)
        .field('version', String(post.version))
        .attach('file', PNG, { filename: 'office.png', contentType: 'image/png' })
        .expect(201)
    ).body as SocialPostView;
    expect(withPhoto.targets[0]).toMatchObject({
      hasImage: true,
      ownPhoto: true,
      width: 1080,
    });
    expect(withPhoto.version).toBe(post.version + 1);
  });

  it('keeps the draft when the free quota runs out and never calls a paid service', async () => {
    await sweepGenerate(deps());
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((u) => u.startsWith('https://generativelanguage.googleapis.com/'))).toBe(
      true,
    );
    const post = (await manager.get(`/api/v1/social/posts/${postId}`).expect(200))
      .body as SocialPostView;
    expect(post.status).toBe('draft_failed');
    expect(post.error).toContain("Gemini's free quota has run out");
    expect(post.targets[0]).toMatchObject({ ownPhoto: true, hasImage: true });
    const row = await db.socialPost.findUniqueOrThrow({ where: { id: postId } });
    expect(row.attempts).toBe(1);

    // Finish it by hand and send it for approval: the approval step stays as it was.
    const sent = (
      await manager
        .patch(`/api/v1/social/posts/${postId}`)
        .send({
          version: post.version,
          submit: true,
          captions: [{ targetId: post.targets[0]?.id, caption: 'Our new Business Bay office.' }],
        })
        .expect(200)
    ).body as SocialPostView;
    expect(sent).toMatchObject({ status: 'awaiting_approval', error: null });
  });

  it('keeps the previous captions when making it again hits the quota', async () => {
    let post = (await manager.get(`/api/v1/social/posts/${postId}`).expect(200))
      .body as SocialPostView;
    post = (
      await manager
        .post(`/api/v1/social/posts/${postId}/regenerate`)
        .send({ version: post.version })
        .expect(201)
    ).body as SocialPostView;
    expect(post.status).toBe('generating');
    await sweepGenerate(deps());
    post = (await manager.get(`/api/v1/social/posts/${postId}`).expect(200)).body as SocialPostView;
    expect(post.status).toBe('awaiting_approval');
    expect(post.error).toContain('Your draft is kept');
    expect(post.targets[0]).toMatchObject({
      caption: 'Our new Business Bay office.',
      ownPhoto: true,
    });
    await manager
      .post(`/api/v1/social/posts/${postId}/decision`)
      .send({ version: post.version, decision: 'approve' })
      .expect(201);
    const actions = (
      await db.auditLog.findMany({ where: { entityId: postId }, orderBy: { seq: 'asc' } })
    ).map((a) => a.action);
    expect(actions).toEqual([
      'social_post.requested',
      'social_post.photo_uploaded',
      'social_post.draft_failed',
      'social_post.edited',
      'social_post.regenerate',
      'social_post.draft_failed',
      'social_post.approved',
    ]);
  });
});
