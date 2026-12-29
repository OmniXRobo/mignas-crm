import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import {
  createPrismaClient,
  hashPassword,
  parseKeyring,
  type Prisma,
  type PrismaClient,
} from '@flydesk/db';
import {
  encryptCredentials,
  enqueueBufferJobs,
  type SocialDeps,
  sweepBuffer,
  sweepPublish,
  sweepSchedules,
} from '@flydesk/social';
import {
  type SocialBufferJobsView,
  type SocialBufferTestView,
  type SocialBufferView,
  type SocialContentView,
  type SocialLibraryOptions,
  xWeightedLength,
  zonedTimeToUtc,
} from '@flydesk/shared';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * X publishing through Buffer (ADR 0070) over real HTTP and the worker's sweep, against a stand-in
 * for api.buffer.com that answers like Buffer's GraphQL API (developers.buffer.com, read
 * 2026-12-21): keys, organizations and channels, createPost with each mode, status checks,
 * the 10-post queue, rate limits, lost answers, restarts, duplicates, expiry, cancellations and
 * who may do what. No real post is ever made: publishing a real test post on X needs an
 * administrator's approval and is done by hand (docs/integrations/x-buffer.md).
 */
const PASSWORD = 'a long enough password 1';
const KEY = 'fake-buffer-key-for-tests-0123456789abcdef';
const ORG = 'buf-org-1';
const X1 = 'chan-x-1';
const LI = 'chan-li-1';
const TT = 'chan-tt-1';
const PIN = 'chan-pin-1';
/** The boards Buffer lists for the Pinterest channel. */
let boards = [
  { serviceId: 'board-biz', name: 'Businesses for sale' },
  { serviceId: 'board-tips', name: 'Dubai tips' },
];

interface FakePost {
  id: string;
  channelId: string;
  text: string;
  status: string;
  dueAt: string | null;
  mode: string;
  createdAt: string;
  sentAt: string | null;
  externalLink: string | null;
  assets: unknown;
  metadata: unknown;
}

let app: INestApplication;
let db: PrismaClient;
let fake: Server;
let fakeUrl = '';
let admin: Agent;
let approver: Agent;
let viewer: Agent;
let poster: Agent;
let posterId = '';
let orgId = '';
let xAccountId = '';
let fbAccountId = '';
let keyValid = true;
/** Next createPost: answered normally, with 429, or created and then the connection dropped. */
let nextCreate: 'ok' | '429' | 'drop' = 'ok';
const posts = new Map<string, FakePost>();
const ops: string[] = [];
let seq = 0;

function startFake(): Promise<string> {
  fake = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString('latin1')));
    req.on('end', () => {
      const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
        res
          .writeHead(status, {
            'content-type': 'application/json',
            ratelimit: '"15m";r=140;t=600, "24h";r=590;t=80000',
            'ratelimit-policy': '"15m";q=150;w=900, "24h";q=600;w=86400',
            ...headers,
          })
          .end(JSON.stringify(body));
      };
      if (req.headers.authorization !== `Bearer ${KEY}` || !keyValid) {
        ops.push('unauthorized');
        send(200, {
          data: null,
          errors: [{ message: 'Not authorized', extensions: { code: 'UNAUTHORIZED' } }],
        });
        return;
      }
      if (req.url?.startsWith('/uploads')) {
        ops.push('upload');
        expect(req.headers['tus-resumable']).toBe('1.0.0');
        send(201, { id: `asset-${String(++seq)}`, status: 'ready', mimeType: 'image/jpeg' });
        return;
      }
      const { query, variables } = JSON.parse(raw) as {
        query: string;
        variables: Record<string, unknown>;
      };
      const op = /(?:query|mutation) (\w+)/.exec(query)?.[1] ?? 'unknown';
      ops.push(op);
      if (op === 'CrmAccount') {
        send(200, {
          data: {
            account: {
              id: 'acc-1',
              name: 'Mignas Marketing',
              email: null,
              organizations: [{ id: ORG, name: 'Mignas LLC' }],
            },
          },
        });
        return;
      }
      if (op === 'CrmChannels') {
        expect(variables.organizationId).toBe(ORG);
        send(200, {
          data: {
            channels: [
              {
                id: X1,
                name: 'mignasllc',
                displayName: 'Mignas LLC',
                service: 'twitter',
                avatar: 'https://pbs.twimg.com/a.jpg',
                isQueuePaused: false,
                isDisconnected: false,
                isLocked: false,
              },
              {
                id: LI,
                name: 'Mignas LinkedIn',
                displayName: null,
                service: 'linkedin',
                avatar: null,
                isQueuePaused: false,
                isDisconnected: false,
                isLocked: false,
              },
              ...(
                [
                  [TT, 'tiktok'],
                  [PIN, 'pinterest'],
                ] as const
              ).map(([id, service]) => ({
                id,
                name: `mignas.${service}`,
                displayName: null,
                service,
                avatar: null,
                isQueuePaused: false,
                isDisconnected: false,
                isLocked: false,
              })),
            ],
          },
        });
        return;
      }
      if (op === 'CrmBoards') {
        expect(variables.id).toBe(PIN);
        send(200, { data: { channel: { id: PIN, metadata: { boards } } } });
        return;
      }
      if (op === 'CrmCreatePost') {
        if (nextCreate === '429') {
          nextCreate = 'ok';
          send(
            429,
            {
              errors: [
                {
                  message: 'Too many requests',
                  extensions: { code: 'RATE_LIMIT_EXCEEDED', window: '15m' },
                },
              ],
            },
            { 'retry-after': '600' },
          );
          return;
        }
        const input = variables.input as Record<string, unknown>;
        const pending = [...posts.values()].filter(
          (p) => p.channelId === input.channelId && p.status === 'scheduled',
        ).length;
        if (pending >= 10) {
          send(200, {
            data: {
              createPost: {
                __typename: 'LimitReachedError',
                message: 'Scheduled posts limit reached',
                usageLimit: null,
              },
            },
          });
          return;
        }
        const id = `bp-${String(++seq)}`;
        const now = new Date().toISOString();
        const p: FakePost = {
          id,
          channelId: String(input.channelId),
          text: String(input.text),
          mode: String(input.mode),
          status: input.mode === 'shareNow' ? 'sending' : 'scheduled',
          dueAt: typeof input.dueAt === 'string' ? input.dueAt : now,
          createdAt: now,
          sentAt: null,
          externalLink: null,
          assets: input.assets ?? null,
          metadata: input.metadata ?? null,
        };
        posts.set(id, p);
        if (nextCreate === 'drop') {
          nextCreate = 'ok';
          res.destroy();
          return;
        }
        send(200, {
          data: { createPost: { __typename: 'PostActionSuccess', post: { ...p, error: null } } },
        });
        return;
      }
      if (op === 'CrmPostStatus') {
        const data: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(variables)) {
          const p = posts.get(String(v));
          data[`p${k.slice(2)}`] = p
            ? { ...p, error: p.status === 'error' ? { message: 'X refused the post' } : null }
            : null;
        }
        send(200, { data });
        return;
      }
      if (op === 'CrmPosts') {
        const input = variables.input as { filter: { channelIds: string[]; status: string[] } };
        const edges = [...posts.values()]
          .filter(
            (p) =>
              input.filter.channelIds.includes(p.channelId) &&
              input.filter.status.includes(p.status),
          )
          .reverse()
          .map((node) => ({ node: { ...node, error: null } }));
        send(200, {
          data: { posts: { edges, pageInfo: { hasNextPage: false, endCursor: null } } },
        });
        return;
      }
      if (op === 'CrmDeletePost') {
        const id = (variables.input as { id: string }).id;
        posts.delete(id);
        send(200, { data: { deletePost: { __typename: 'DeletePostSuccess', id } } });
        return;
      }
      if (op === 'CrmEditPost') {
        const input = variables.input as { id: string; text?: string; dueAt?: string };
        const p = posts.get(input.id);
        if (!p) {
          send(200, {
            data: { editPost: { __typename: 'NotFoundError', message: 'Post not found' } },
          });
          return;
        }
        if (input.text) p.text = input.text;
        if (input.dueAt) p.dueAt = input.dueAt;
        send(200, {
          data: { editPost: { __typename: 'PostActionSuccess', post: { ...p, error: null } } },
        });
        return;
      }
      send(200, { errors: [{ message: `Unknown operation ${op}` }] });
    });
  });
  return new Promise((resolve) => {
    fake.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${String((fake.address() as AddressInfo).port)}`);
    });
  });
}

async function staff(email: string, roleKey: string) {
  const org = await db.organization.findFirstOrThrow({ orderBy: { createdAt: 'asc' } });
  const branch = await db.branch.findFirstOrThrow({ where: { organizationId: org.id } });
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey, organizationId: org.id } });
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

const keyring = () => parseKeyring(`1:${inject('encryptionKey')}`, 1);
const deps = (): SocialDeps => ({
  prisma: db,
  keyring: keyring(),
  store: null,
  graphBase: 'http://127.0.0.1:9',
  graphVersion: 'v25.0',
  linkedinVersion: '202605',
  publicApiUrl: null,
  bufferApiUrl: fakeUrl,
  bufferUploadsUrl: `${fakeUrl}/uploads`,
});

/** An approved post for the X account, due at `at`. */
async function post(text: string, at: Date, providerOptions: Prisma.InputJsonObject | null = null) {
  const p = await db.socialPost.create({
    data: {
      organizationId: orgId,
      status: 'scheduled',
      source: 'manual',
      brief: text.slice(0, 40),
      caption: text,
      withImage: false,
      scheduledFor: at,
      notifiedAt: new Date(),
      ...(providerOptions ? { providerOptions } : {}),
      targets: {
        create: { organizationId: orgId, accountId: xAccountId, platform: 'x', caption: text },
      },
    },
    include: { targets: true },
  });
  return { postId: p.id, targetId: p.targets[0]?.id ?? '' };
}

const job = (targetId: string) => db.socialBufferJob.findUniqueOrThrow({ where: { targetId } });
const minutes = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);

beforeAll(async () => {
  fakeUrl = await startFake();
  applyTestEnv({ BUFFER_API_URL: fakeUrl, BUFFER_UPLOADS_URL: `${fakeUrl}/uploads` });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  orgId = (await db.organization.findFirstOrThrow({ orderBy: { createdAt: 'asc' } })).id;
  admin = (await staff('xb.admin@demo.test', 'social_manager')).agent;
  approver = (await staff('xb.approver@demo.test', 'marketing_manager')).agent;
  viewer = (await staff('xb.viewer@demo.test', 'staff')).agent;
  // A consultant who may create posts but not approve them or manage accounts.
  const branchOrg = await db.organization.findFirstOrThrow({ where: { id: orgId } });
  const role = await db.role.upsert({
    where: { organizationId_key: { organizationId: branchOrg.id, key: 'xb_consultant' } },
    update: {},
    create: {
      organizationId: branchOrg.id,
      key: 'xb_consultant',
      name: 'Social consultant',
      level: 1,
      permissions: { create: [{ permissionKey: 'social_post.create', scope: 'all' }] },
    },
  });
  const p = await staff('xb.poster@demo.test', role.key);
  poster = p.agent;
  posterId = p.id;
  // A Facebook Page published directly: Buffer must never touch it.
  fbAccountId = (
    await db.socialAccount.create({
      data: {
        organizationId: orgId,
        platform: 'facebook',
        externalId: 'fb-buffer-test-page',
        name: 'Direct Facebook Page',
        credentialsEnc: encryptCredentials(keyring(), { accessToken: 'EAAG-not-used' }),
      },
    })
  ).id;
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
  await new Promise((r) => fake.close(r));
});

describe('Buffer connection settings', () => {
  it('is for administrators only; people who approve see the queue', async () => {
    await viewer.get('/api/v1/social/buffer').expect(403);
    await viewer.put('/api/v1/social/buffer').send({ enabled: true, apiKey: KEY }).expect(403);
    await poster.get('/api/v1/social/buffer').expect(403);
    const v = (await approver.get('/api/v1/social/buffer').expect(200)).body as SocialBufferView;
    expect(v).toMatchObject({
      configured: false,
      status: 'not_configured',
      health: 'red',
      freePlanProtection: true,
    });
    expect(v.effectiveLimits).toMatchObject({
      pendingPerChannel: 10,
      postsPerDay: 5,
      requestsPer24h: 600,
    });
  });

  it('refuses a wrong key and never stores it', async () => {
    keyValid = false;
    const r = await admin
      .put('/api/v1/social/buffer')
      .send({ enabled: true, apiKey: KEY })
      .expect(400);
    expect(JSON.stringify(r.body)).toContain('Buffer refused the API key');
    expect(JSON.stringify(r.body)).not.toContain(KEY);
    const t = (await admin.post('/api/v1/social/buffer/test').send({ apiKey: KEY }).expect(200))
      .body as SocialBufferTestView;
    expect(t.ok).toBe(false);
    keyValid = true;
    expect(
      await db.socialBufferIntegration.count({
        where: { organizationId: orgId, apiKeyEnc: { not: null } },
      }),
    ).toBe(0);
  });

  it('tests a key, saves it encrypted and finds the organization and its channels', async () => {
    const t = (await admin.post('/api/v1/social/buffer/test').send({ apiKey: KEY }).expect(200))
      .body as SocialBufferTestView;
    expect(t).toMatchObject({ ok: true, organizations: [{ id: ORG, name: 'Mignas LLC' }] });
    // The first save sends what the settings card sends: the unsaved view's version 0.
    const before = (await admin.get('/api/v1/social/buffer').expect(200)).body as SocialBufferView;
    expect(before.version).toBe(0);
    const v = (
      await admin
        .put('/api/v1/social/buffer')
        .send({
          enabled: true,
          apiKey: KEY,
          keyExpiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString(),
          bufferOrgId: ORG,
          limits: before.limits,
          freePlanProtection: before.freePlanProtection,
          version: before.version,
        })
        .expect(200)
    ).body as SocialBufferView;
    expect(v).toMatchObject({
      configured: true,
      enabled: true,
      status: 'connected',
      bufferOrgId: ORG,
      bufferOrgName: 'Mignas LLC',
      keyHint: 'cdef',
    });
    expect(JSON.stringify(v)).not.toContain(KEY);
    expect(v.channels.map((c) => [c.channelId, c.platform])).toEqual(
      expect.arrayContaining([
        [X1, 'x'],
        [TT, 'tiktok'],
        [PIN, 'pinterest'],
        [LI, null],
      ]),
    );
    const row = await db.socialBufferIntegration.findUniqueOrThrow({
      where: { organizationId: orgId },
    });
    expect(Buffer.from(row.apiKeyEnc ?? []).toString('latin1')).not.toContain(KEY);
    const audit = await db.auditLog.findMany({
      where: { organizationId: orgId, action: { startsWith: 'social_buffer.' } },
    });
    expect(audit.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit.map((a) => a.metadata))).not.toContain(KEY);
  });

  it('refuses channels the CRM publishes directly; an X channel becomes an X account that publishes through Buffer', async () => {
    const v = (await admin.get('/api/v1/social/buffer').expect(200)).body as SocialBufferView;
    const li = v.channels.find((c) => c.channelId === LI);
    const x = v.channels.find((c) => c.channelId === X1);
    await admin
      .put(`/api/v1/social/buffer/channels/${li?.id ?? ''}`)
      .send({ authorized: true })
      .expect(400);
    const after = (
      await admin
        .put(`/api/v1/social/buffer/channels/${x?.id ?? ''}`)
        .send({ authorized: true, allowedUserIds: [] })
        .expect(200)
    ).body as SocialBufferView;
    const acc = after.accounts.find((a) => a.publishVia === 'buffer');
    expect(acc).toMatchObject({ name: 'Mignas LLC', handle: 'mignasllc', hasDirectToken: false });
    xAccountId = acc?.id ?? '';
    // Without an X API token it cannot switch to the direct route.
    await admin
      .put(`/api/v1/social/buffer/accounts/${xAccountId}/provider`)
      .send({ publishVia: 'direct' })
      .expect(400);
    // A Facebook account has no Buffer route.
    await admin
      .put(`/api/v1/social/buffer/accounts/${fbAccountId}/provider`)
      .send({ publishVia: 'buffer' })
      .expect(400);
    const o = (await admin.get('/api/v1/social/library/options').expect(200))
      .body as SocialLibraryOptions;
    expect(o.accounts.find((a) => a.id === xAccountId)).toMatchObject({
      via: 'buffer',
      publish: true,
    });
    expect(o.accounts.find((a) => a.id === fbAccountId)).toMatchObject({ via: 'direct' });
  });

  it('checks a Buffer X account through Buffer, not the missing X sign-in', async () => {
    // A failed direct check left an error on the account before it moved to Buffer.
    await db.socialAccount.update({
      where: { id: xAccountId },
      data: { lastError: 'The account is disconnected. Connect it again in Settings.' },
    });
    const r = (await admin.post(`/api/v1/social/setup/accounts/${xAccountId}/verify`).expect(200))
      .body as { ok: boolean; message: string };
    expect(r).toEqual({ ok: true, message: 'Connected: Buffer reaches this X account.' });
    const a = await db.socialAccount.findUniqueOrThrow({ where: { id: xAccountId } });
    expect(a.lastError).toBeNull();
    expect(a.verifiedAt).not.toBeNull();
  });
});

describe('publishing X posts through Buffer', () => {
  it('refuses a caption over 280 characters, and sends it as a thread when that was chosen', async () => {
    const paragraph =
      'An established supermarket in a good retail location is available at an attractive asking price, fully operational with strong sales.';
    const c = (
      await admin
        .post('/api/v1/social/library/contents')
        .send({
          title: 'Super Market',
          caption: [
            paragraph,
            paragraph.replace('supermarket', 'grocery'),
            paragraph.replace('supermarket', 'bakery'),
          ].join('\n\n'),
          status: 'ready',
        })
        .expect(201)
    ).body as SocialContentView;
    // Over 280 characters: refused with the count, unless a thread was chosen (ADR 0074).
    const refused = await admin
      .post('/api/v1/social/library/schedules')
      .send({ contentId: c.id, kind: 'now', accountIds: [xAccountId] })
      .expect(400);
    expect(JSON.stringify(refused.body)).toMatch(/X post is \d+ characters.*X allows 280/);
    await admin
      .post('/api/v1/social/library/schedules')
      .send({
        contentId: c.id,
        kind: 'now',
        accountIds: [xAccountId],
        providerOptions: { longAsThread: true },
      })
      .expect(201);
    const now = new Date();
    await sweepSchedules(deps(), now);
    expect(await db.socialManualTask.count({ where: { post: { contentId: c.id } } })).toBe(0);
    const target = await db.socialPostTarget.findFirstOrThrow({
      where: { accountId: xAccountId, post: { contentId: c.id } },
    });
    const integration = await db.socialBufferIntegration.findFirstOrThrow({});
    expect(await enqueueBufferJobs({ prisma: db }, integration, now)).toBe(1);
    const j = await job(target.id);
    expect(j.thread.length).toBeGreaterThan(0);
    for (const p of [j.text, ...j.thread]) expect(xWeightedLength(p)).toBeLessThanOrEqual(280);
    expect([j.text, ...j.thread].join('\n\n')).toContain('bakery');
    // Taken out again so the daily limit and the gap in the next tests are unchanged.
    await db.socialPost.delete({ where: { id: target.postId } });
  });

  it('publishes now from the composer: Buffer gets shareNow, Published only once Buffer says sent', async () => {
    const c = (
      await admin
        .post('/api/v1/social/library/contents')
        .send({
          title: 'Company setup',
          caption: 'Open your Dubai company this week.',
          hashtags: '#Dubai',
          linkUrl: 'https://www.mignasllc.com',
          status: 'ready',
        })
        .expect(201)
    ).body as SocialContentView;
    await admin
      .post('/api/v1/social/library/schedules')
      .send({
        contentId: c.id,
        kind: 'now',
        accountIds: [xAccountId],
        providerOptions: { bufferMode: 'exact', thread: ['Part two of the thread.'] },
      })
      .expect(201);
    const now = new Date();
    await sweepSchedules(deps(), now);
    const target = await db.socialPostTarget.findFirstOrThrow({
      where: { accountId: xAccountId, post: { contentId: c.id } },
    });
    // The direct sweep leaves it alone: it belongs to the Buffer queue.
    const before = ops.length;
    await sweepPublish(deps(), now);
    expect((await db.socialPostTarget.findUniqueOrThrow({ where: { id: target.id } })).status).toBe(
      'pending',
    );
    expect(ops.length).toBe(before);

    const r = await sweepBuffer(deps(), now);
    expect(r).toMatchObject({ queued: 1, submitted: 1 });
    const j = await job(target.id);
    expect(j).toMatchObject({ status: 'scheduled', mode: 'exact' });
    const remote = posts.get(j.bufferPostId ?? '');
    expect(remote).toMatchObject({ mode: 'shareNow', channelId: X1 });
    expect(remote?.text).toContain('Open your Dubai company this week.');
    expect(remote?.metadata).toEqual({
      twitter: { thread: [{ text: remote?.text }, { text: 'Part two of the thread.' }] },
    });
    // Accepted by Buffer is not published: the post still waits.
    expect((await db.socialPostTarget.findUniqueOrThrow({ where: { id: target.id } })).status).toBe(
      'pending',
    );

    // No minute-by-minute polling: before the check time nothing is asked.
    const asked = ops.filter((o) => o === 'CrmPostStatus').length;
    await sweepBuffer(deps(), minutes(now, 1));
    expect(ops.filter((o) => o === 'CrmPostStatus').length).toBe(asked);

    if (remote)
      Object.assign(remote, {
        status: 'sent',
        sentAt: new Date().toISOString(),
        externalLink: 'https://x.com/mignasllc/status/111',
      });
    const s = await sweepBuffer(deps(), minutes(now, 3));
    expect(s.published).toBe(1);
    const done = await db.socialPostTarget.findUniqueOrThrow({
      where: { id: target.id },
      include: { post: true },
    });
    expect(done).toMatchObject({
      status: 'published',
      url: 'https://x.com/mignasllc/status/111',
      externalId: j.bufferPostId,
    });
    expect(done.post.status).toBe('published');
    expect((await job(target.id)).status).toBe('published');
  });

  it('schedules an exact Dubai time as customScheduled in UTC', async () => {
    const tomorrow = new Date(Date.now() + 86_400_000);
    const p = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dubai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .format(tomorrow)
      .split('-')
      .map(Number);
    const at = zonedTimeToUtc(p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, 9, 0, 'Asia/Dubai');
    const { targetId } = await post('Dubai free zone licences explained.', at);
    await sweepBuffer(deps(), minutes(at, -30));
    const j = await job(targetId);
    expect(j.status).toBe('scheduled');
    const remote = posts.get(j.bufferPostId ?? '');
    expect(remote?.mode).toBe('customScheduled');
    expect(remote?.dueAt).toBe(at.toISOString());
    expect(at.getUTCHours()).toBe(5);
    // Edit the time from the queue screen: Buffer gets the new UTC time too.
    const later = minutes(at, 60);
    await approver
      .post(`/api/v1/social/buffer/jobs/${j.id}`)
      .send({ action: 'edit', version: j.version, dueAt: later.toISOString() })
      .expect(204);
    expect(posts.get(j.bufferPostId ?? '')?.dueAt).toBe(later.toISOString());
    // Cancel: deleted in Buffer, the CRM target ends.
    const edited = await job(targetId);
    await approver
      .post(`/api/v1/social/buffer/jobs/${j.id}`)
      .send({ action: 'cancel', version: edited.version })
      .expect(204);
    expect(posts.has(j.bufferPostId ?? '')).toBe(false);
    expect((await job(targetId)).status).toBe('cancelled');
    expect((await db.socialPostTarget.findUniqueOrThrow({ where: { id: targetId } })).status).toBe(
      'skipped',
    );
  });

  it('keeps far-future posts in the CRM until they are near, then hands them over', async () => {
    const at = new Date(Date.now() + 5 * 86_400_000);
    const { targetId } = await post('Golden visa through company ownership.', at);
    await sweepBuffer(deps(), new Date());
    expect(await db.socialBufferJob.findUnique({ where: { targetId } })).toBeNull();
    const list = (await approver.get('/api/v1/social/buffer/jobs').expect(200))
      .body as SocialBufferJobsView;
    expect(list.upcoming.some((u) => u.status === 'approved' && u.dueAt === at.toISOString())).toBe(
      true,
    );
    await sweepBuffer(deps(), minutes(at, -59));
    expect((await job(targetId)).status).toBe('scheduled');
  });

  it('never holds more than 10 scheduled posts in Buffer and refills as they go out', async () => {
    await admin
      .put('/api/v1/social/buffer')
      .send({
        enabled: true,
        limits: {
          postsPerDay: 100,
          minGapMinutes: 0,
          duplicateWindowHours: 0,
          lookaheadMinutes: 1440,
        },
        freePlanProtection: true,
        version: (
          await db.socialBufferIntegration.findUniqueOrThrow({ where: { organizationId: orgId } })
        ).version,
      })
      .expect(200);
    const base = new Date(Date.now() + 3 * 3_600_000);
    const made: string[] = [];
    for (let k = 0; k < 13; k++)
      made.push(
        (await post(`Queue post number ${String(k)} about Dubai offices.`, minutes(base, k * 5)))
          .targetId,
      );
    for (let k = 0; k < 5; k++) await sweepBuffer(deps(), new Date());
    const ours = await db.socialBufferJob.count({ where: { channelId: X1, status: 'scheduled' } });
    expect(ours).toBe(10);
    const waiting = await db.socialBufferJob.findMany({
      where: { targetId: { in: made }, status: 'waiting_for_buffer' },
    });
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting[0]?.note).toContain('free place');
    expect(waiting[0]?.delayed).toBe(true);
    // Two go out on X; their places are given to waiting posts.
    const out = await db.socialBufferJob.findMany({
      where: { channelId: X1, status: 'scheduled' },
      orderBy: { dueAt: 'asc' },
      take: 2,
    });
    for (const o of out) {
      const p = posts.get(o.bufferPostId ?? '');
      if (p)
        Object.assign(p, {
          status: 'sent',
          externalLink: `https://x.com/mignasllc/status/${o.id}`,
        });
      await db.socialBufferJob.update({
        where: { id: o.id },
        data: { nextCheckAt: new Date(Date.now() - 1000) },
      });
    }
    await sweepBuffer(deps(), minutes(new Date(), 16));
    expect(
      await db.socialBufferJob.count({
        where: { id: { in: out.map((o) => o.id) }, status: 'published' },
      }),
    ).toBe(2);
    expect(await db.socialBufferJob.count({ where: { channelId: X1, status: 'scheduled' } })).toBe(
      10,
    );
    // Clean up for the next tests: Buffer publishes them all.
    for (const p of posts.values()) if (p.status === 'scheduled') p.status = 'sent';
    await db.socialBufferJob.updateMany({
      where: { status: 'scheduled' },
      data: { nextCheckAt: new Date(Date.now() - 1000) },
    });
    await sweepBuffer(deps(), minutes(new Date(), 20));
    await db.socialBufferJob.updateMany({
      where: { status: 'waiting_for_buffer' },
      data: { status: 'cancelled' },
    });
  });

  it('holds a duplicate for review and sends it once approved', async () => {
    await admin
      .put('/api/v1/social/buffer')
      .send({
        enabled: true,
        limits: { postsPerDay: 100, minGapMinutes: 0, duplicateWindowHours: 72 },
        version: (
          await db.socialBufferIntegration.findUniqueOrThrow({ where: { organizationId: orgId } })
        ).version,
      })
      .expect(200);
    const now = new Date();
    const a = await post('Same words twice about mainland licences.', now);
    await sweepBuffer(deps(), now);
    const b = await post('Same  words twice about MAINLAND licences.', now);
    await sweepBuffer(deps(), now);
    expect((await job(a.targetId)).status).toBe('scheduled');
    const held = await job(b.targetId);
    expect(held.status).toBe('requires_review');
    expect(held.lastError).toContain('same text');
    await poster
      .post(`/api/v1/social/buffer/jobs/${held.id}`)
      .send({ action: 'approve', version: held.version })
      .expect(403);
    await approver
      .post(`/api/v1/social/buffer/jobs/${held.id}`)
      .send({ action: 'approve', version: held.version })
      .expect(204);
    await sweepBuffer(deps(), new Date());
    expect((await job(b.targetId)).status).toBe('scheduled');
  });

  it('stops at a 429 for as long as Buffer says, then carries on', async () => {
    const now = new Date();
    const { targetId } = await post('Rate limit test post for Dubai.', now);
    nextCreate = '429';
    await sweepBuffer(deps(), now);
    const j = await job(targetId);
    expect(j.status).toBe('rate_limited');
    const i = await db.socialBufferIntegration.findUniqueOrThrow({
      where: { organizationId: orgId },
    });
    expect(i.blockedUntil?.getTime()).toBeGreaterThanOrEqual(now.getTime() + 600_000);
    const before = ops.length;
    await sweepBuffer(deps(), minutes(now, 5));
    expect(ops.length).toBe(before);
    await sweepBuffer(deps(), minutes(now, 11));
    expect((await job(targetId)).status).toBe('scheduled');
  });

  it('does not post twice when the answer to a create is lost', async () => {
    const now = new Date();
    const { targetId } = await post('Lost answer post about Dubai banking.', now);
    nextCreate = 'drop';
    const created = [...posts.values()].length;
    await sweepBuffer(deps(), now);
    let j = await job(targetId);
    expect(j).toMatchObject({
      status: 'waiting_for_buffer',
      reconcile: true,
      errorCode: 'network',
    });
    expect([...posts.values()].length).toBe(created + 1);
    await sweepBuffer(deps(), minutes(now, 5));
    j = await job(targetId);
    expect(j.status).toBe('scheduled');
    expect(j.reconcile).toBe(false);
    expect(
      [...posts.values()].filter((p) => p.text === 'Lost answer post about Dubai banking.'),
    ).toHaveLength(1);
    expect(posts.get(j.bufferPostId ?? '')?.text).toBe('Lost answer post about Dubai banking.');
  });

  it('picks up after a restart in the middle of sending', async () => {
    const now = new Date();
    const { targetId } = await post('Restart recovery post about offices.', now);
    await sweepBuffer(deps(), minutes(now, -30));
    const j = await job(targetId);
    expect(j.status).toBe('scheduled');
    await db.$executeRaw`UPDATE social_buffer_jobs SET status = 'publishing', updated_at = now() - interval '20 minutes' WHERE id = ${j.id}::uuid`;
    const r = await sweepBuffer(deps(), now);
    expect(r.recovered).toBe(1);
    expect((await job(targetId)).status).toBe('scheduled');
  });

  it('keeps consultants to the X channels they are assigned to', async () => {
    const v = (await admin.get('/api/v1/social/buffer').expect(200)).body as SocialBufferView;
    const x = v.channels.find((c) => c.channelId === X1);
    const c = (
      await admin
        .post('/api/v1/social/library/contents')
        .send({ title: 'Assigned', caption: 'Assigned post', status: 'ready' })
        .expect(201)
    ).body as SocialContentView;
    const someoneElse = (await db.user.findFirstOrThrow({ where: { email: 'xb.admin@demo.test' } }))
      .id;
    await admin
      .put(`/api/v1/social/buffer/channels/${x?.id ?? ''}`)
      .send({ authorized: true, allowedUserIds: [someoneElse] })
      .expect(200);
    await poster
      .post('/api/v1/social/library/schedules')
      .send({ contentId: c.id, kind: 'draft', accountIds: [xAccountId] })
      .expect(400);
    await admin
      .put(`/api/v1/social/buffer/channels/${x?.id ?? ''}`)
      .send({ authorized: true, allowedUserIds: [someoneElse, posterId] })
      .expect(200);
    await poster
      .post('/api/v1/social/library/schedules')
      .send({ contentId: c.id, kind: 'draft', accountIds: [xAccountId] })
      .expect(201);
  });

  it('waits without calling Buffer when the key expired or was revoked', async () => {
    const i = await db.socialBufferIntegration.findUniqueOrThrow({
      where: { organizationId: orgId },
    });
    await admin
      .put('/api/v1/social/buffer')
      .send({
        enabled: true,
        keyExpiresAt: new Date(Date.now() - 60_000).toISOString(),
        limits: i.limits,
        version: i.version,
      })
      .expect(200);
    const now = new Date();
    const { targetId } = await post('Expired key post.', now);
    const before = ops.length;
    await sweepBuffer(deps(), now);
    expect(ops.length).toBe(before);
    const j = await job(targetId);
    expect(j.status).toBe('connection_expired');
    expect(j.note).toContain('expired');
    const v = (await admin.get('/api/v1/social/buffer').expect(200)).body as SocialBufferView;
    expect(v.health).toBe('red');
    // A new key rotates in; a revoked key is caught on the first request.
    const fresh = await db.socialBufferIntegration.findUniqueOrThrow({
      where: { organizationId: orgId },
    });
    await admin
      .put('/api/v1/social/buffer')
      .send({
        enabled: true,
        apiKey: KEY,
        keyExpiresAt: null,
        limits: fresh.limits,
        version: fresh.version,
      })
      .expect(200);
    keyValid = false;
    await sweepBuffer(deps(), minutes(now, 1));
    expect((await job(targetId)).status).toBe('connection_expired');
    expect(
      (await db.socialBufferIntegration.findUniqueOrThrow({ where: { organizationId: orgId } }))
        .status,
    ).toBe('invalid_key');
    keyValid = true;
    const again = await db.socialBufferIntegration.findUniqueOrThrow({
      where: { organizationId: orgId },
    });
    await admin
      .put('/api/v1/social/buffer')
      .send({ enabled: true, apiKey: KEY, limits: again.limits, version: again.version })
      .expect(200);
  });

  it('pauses and resumes, and shows the usage dashboard', async () => {
    await viewer.post('/api/v1/social/buffer/pause').send({ reason: 'x' }).expect(403);
    const paused = (
      await admin
        .post('/api/v1/social/buffer/pause')
        .send({ reason: 'Campaign review' })
        .expect(200)
    ).body as SocialBufferView;
    expect(paused).toMatchObject({
      paused: true,
      pausedReason: 'Campaign review',
      health: 'amber',
    });
    const resumed = (await admin.post('/api/v1/social/buffer/resume').send({}).expect(200))
      .body as SocialBufferView;
    expect(resumed.paused).toBe(false);
    const w = resumed.usage.windows.find((x) => x.window === '24h');
    expect(w?.used).toBeGreaterThan(0);
    expect(resumed.usage.publishedToday).toBeGreaterThan(0);
    expect(resumed.usage.queue.scheduled).toBeGreaterThan(0);
    expect(await db.socialBufferRequest.count({ where: { organizationId: orgId } })).toBe(
      ops.length,
    );
  });

  describe('TikTok and Pinterest (ADR 0071)', () => {
    let tiktokId = '';
    let pinterestId = '';
    const channel = async (id: string) => {
      const v = (await admin.get('/api/v1/social/buffer').expect(200)).body as SocialBufferView;
      const c = v.channels.find((x) => x.channelId === id);
      if (!c) throw new Error(id);
      return c;
    };
    const allow = async (id: string, extra: object = {}) => {
      const c = await channel(id);
      return admin
        .put(`/api/v1/social/buffer/channels/${c.id}`)
        .send({ authorized: true, accountId: c.accountId, ...extra });
    };
    const files = (): SocialDeps => ({
      ...deps(),
      store: {
        bytes: () => Promise.resolve(new Uint8Array([1])),
      } as unknown as SocialDeps['store'],
    });
    /** A library post with photos for one account, due now. */
    const pictures = async (
      accountId: string,
      platform: 'tiktok' | 'pinterest',
      caption: string,
      providerOptions: Prisma.InputJsonObject = {},
    ) => {
      const content = await db.socialContent.create({
        data: {
          organizationId: orgId,
          title: `Bakery for sale ${platform}`,
          caption,
          linkUrl: 'https://www.mignasllc.com/bakery',
          status: 'ready',
        },
      });
      const p = await db.socialPost.create({
        data: {
          organizationId: orgId,
          contentId: content.id,
          status: 'scheduled',
          source: 'library',
          brief: 'Bakery',
          scheduledFor: new Date(),
          notifiedAt: new Date(),
          providerOptions,
          targets: {
            create: {
              organizationId: orgId,
              accountId,
              platform,
              caption,
              imageKey: 'one.jpg',
              extraImageKeys: platform === 'tiktok' ? ['two.jpg'] : [],
            },
          },
        },
        include: { targets: true },
      });
      return p.targets[0]?.id ?? '';
    };

    it('become accounts that publish through Buffer, and Pinterest asks for its board', async () => {
      expect((await channel(PIN)).boards).toEqual([
        { id: 'board-biz', name: 'Businesses for sale' },
        { id: 'board-tips', name: 'Dubai tips' },
      ]);
      expect((await allow(TT)).status).toBe(200);
      expect((await allow(PIN)).status).toBe(200);
      tiktokId = (await channel(TT)).accountId ?? '';
      pinterestId = (await channel(PIN)).accountId ?? '';
      expect(await db.socialAccount.findUniqueOrThrow({ where: { id: tiktokId } })).toMatchObject({
        platform: 'tiktok',
        publishVia: 'buffer',
      });
      const check = (
        await admin.post(`/api/v1/social/setup/accounts/${pinterestId}/verify`).expect(200)
      ).body as { ok: boolean; message: string };
      expect(check.ok).toBe(false);
      expect(check.message).toContain('Choose the board');
      expect((await allow(PIN, { defaultBoardId: 'someone-elses' })).status).toBe(400);
      // They have no direct route to switch to.
      await admin
        .put(`/api/v1/social/buffer/accounts/${tiktokId}/provider`)
        .send({ publishVia: 'direct' })
        .expect(400);
    });

    it('sends TikTok photos with a title and a short caption', async () => {
      const id = await pictures(tiktokId, 'tiktok', 'Bakery #a #b #c #d #e #f #g');
      await sweepBuffer(files(), new Date());
      const j = await job(id);
      expect(j).toMatchObject({ status: 'scheduled', text: 'Bakery #a #b #c #d #e', thread: [] });
      expect(posts.get(j.bufferPostId ?? '')).toMatchObject({
        channelId: TT,
        assets: [{ image: {} }, { image: {} }],
        metadata: { tiktok: { title: 'Bakery for sale tiktok' } },
      });
    });

    it('holds a Pin without a board, then sends it to the chosen one with its link', async () => {
      const id = await pictures(pinterestId, 'pinterest', 'A bakery in Dubai Marina.');
      await sweepBuffer(files(), new Date());
      const held = await job(id);
      expect(held.status).toBe('requires_review');
      expect(held.lastError).toContain('Choose the Pinterest board');
      expect((await allow(PIN, { defaultBoardId: 'board-biz' })).status).toBe(200);
      await admin
        .post(`/api/v1/social/buffer/jobs/${held.id}`)
        .send({ action: 'retry', version: held.version })
        .expect((r) => {
          expect(r.status).toBeLessThan(300);
        });
      await sweepBuffer(files(), new Date(Date.now() + 1000));
      const j = await job(id);
      expect(j.status).toBe('scheduled');
      expect(posts.get(j.bufferPostId ?? '')?.metadata).toEqual({
        pinterest: {
          boardServiceId: 'board-biz',
          title: 'Bakery for sale pinterest',
          url: 'https://www.mignasllc.com/bakery',
        },
      });
    });

    it("uses the post's own board, and forgets a usual board deleted in Pinterest", async () => {
      const id = await pictures(pinterestId, 'pinterest', 'How to buy a bakery.', {
        bufferMode: 'queue',
        thread: [],
        pinterestBoardId: 'board-tips',
      });
      await sweepBuffer(files(), new Date());
      expect(posts.get((await job(id)).bufferPostId ?? '')?.metadata).toMatchObject({
        pinterest: { boardServiceId: 'board-tips' },
      });
      boards = boards
        .filter((b) => b.serviceId !== 'board-biz')
        .concat([{ serviceId: 'board-new', name: 'New' }]);
      await admin.post('/api/v1/social/buffer/channels/refresh').expect(200);
      expect((await channel(PIN)).defaultBoardId).toBeNull();
    });
  });

  it('disconnects: the key is deleted and Facebook was never touched', async () => {
    const v = (await admin.delete('/api/v1/social/buffer').expect(200)).body as SocialBufferView;
    expect(v).toMatchObject({ configured: false, enabled: false, keyHint: null });
    expect(
      (await db.socialBufferIntegration.findUniqueOrThrow({ where: { organizationId: orgId } }))
        .apiKeyEnc,
    ).toBeNull();
    expect(await db.socialBufferJob.count({ where: { accountId: fbAccountId } })).toBe(0);
    expect(
      (await db.socialAccount.findUniqueOrThrow({ where: { id: fbAccountId } })).publishVia,
    ).toBe('direct');
  });
});
