import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, parseKeyring, type PrismaClient } from '@flydesk/db';
import { claimExpiryAlerts, encryptCredentials, sweepMetrics } from '@flydesk/social';
import type {
  ApiKeyCreated,
  ReportPlatform,
  SocialContentView,
  SocialPlatform,
  SocialReportPostsView,
  SocialReportView,
  SocialSchedulePreview,
  SocialScheduleView,
} from '@flydesk/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, server, signInAndEnroll } from './harness.js';

/**
 * The social media report over real HTTP (ADR 0074): the hourly read of the platforms' figures
 * against recorded answers, Dubai's midnight, figures that are not available, comparison, the
 * exports, the read-only external API, and the checks before a post is scheduled.
 */
const PASSWORD = 'a long enough password 1';
const DAY = 86_400_000;

let app: INestApplication;
let db: PrismaClient;
let manager: { agent: Agent; id: string };
let founder: { agent: Agent; id: string };
let viewer: { agent: Agent; id: string };
let orgId = '';
let others: string[] = [];
const ids: Partial<Record<SocialPlatform, string>> = {};
const targets: Record<string, string> = {};
const calls: string[] = [];
/** What the platforms answer; a test changes it to see the effect. */
let insightsRefused = false;
let metaDown = false;

const keyring = () => parseKeyring(`1:${inject('encryptionKey')}`, 1);
const json = (status: number, body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );

const platforms = ((input: string, init?: RequestInit) => {
  const url = new URL(input);
  calls.push(`${init?.method ?? 'GET'} ${url.host}${url.pathname}`);
  if (url.host === 'graph.test') {
    if (metaDown) return json(500, { error: { message: 'Try later', code: 2 } });
    if (url.pathname.endsWith('/insights')) {
      if (url.pathname.includes('IG'))
        return json(200, {
          data: [
            { name: 'views', values: [{ value: 300 }] },
            { name: 'reach', values: [{ value: 250 }] },
            { name: 'total_interactions', values: [{ value: 40 }] },
          ],
        });
      if (insightsRefused)
        return json(403, { error: { message: 'Requires read_insights', code: 10 } });
      return json(200, {
        data: [
          { name: 'post_media_view', values: [{ value: 1000 }] },
          { name: 'post_total_media_view_unique', values: [{ value: 800 }] },
        ],
      });
    }
    if (url.searchParams.get('fields') === 'followers_count')
      return json(200, { followers_count: url.pathname.includes('IG') ? 900 : 5000 });
    return json(200, {
      reactions: { summary: { total_count: 12 } },
      comments: { summary: { total_count: 3 } },
    });
  }
  if (url.host === 'www.googleapis.com') {
    if (url.pathname.endsWith('/channels'))
      return json(200, { items: [{ statistics: { hiddenSubscriberCount: true } }] });
    return json(200, {
      items: [{ id: 'yt-1', statistics: { viewCount: '77', likeCount: '7', commentCount: '0' } }],
    });
  }
  return json(404, { message: 'unknown' });
}) as typeof fetch;

const deps = () => ({
  prisma: db,
  keyring: keyring(),
  store: null,
  graphBase: 'https://graph.test',
  graphVersion: 'v25.0',
  linkedinVersion: '202605',
  publicApiUrl: null,
  fetch: platforms,
});

async function staff(email: string, roleKey: string) {
  const org = await db.organization.findFirstOrThrow({ orderBy: { createdAt: 'asc' } });
  const branch = await db.branch.findFirstOrThrow({ where: { organizationId: org.id } });
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey, organizationId: org.id } });
  const user = await db.user.create({
    data: {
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

async function account(platform: SocialPlatform, externalId: string, extra = {}) {
  const a = await db.socialAccount.create({
    data: {
      organizationId: orgId,
      platform,
      externalId,
      name: `Report ${platform}`,
      credentialsEnc: encryptCredentials(keyring(), { accessToken: `token-${platform}-000000` }),
      ...extra,
    },
  });
  ids[platform] = a.id;
}

async function published(
  key: string,
  platform: SocialPlatform,
  externalId: string | null,
  at: string,
  extra: { status?: string; error?: string } = {},
) {
  const post = await db.socialPost.create({
    data: {
      organizationId: orgId,
      status: 'published',
      brief: `Report post ${key}`,
      scheduledFor: new Date(at),
      targets: {
        create: {
          organizationId: orgId,
          accountId: ids[platform] ?? '',
          platform,
          status: extra.status ?? 'published',
          error: extra.error ?? null,
          externalId,
          url: externalId ? `https://example.com/${externalId}` : null,
          publishedAt: extra.status ? null : new Date(at),
        },
      },
    },
    include: { targets: true },
  });
  targets[key] = post.targets[0]?.id ?? '';
}

const DAYQ = 'period=daily&date=2026-03-10';
const report = async (q = DAYQ, agent = manager.agent) =>
  (await agent.get(`/api/v1/social/report?${q}`).expect(200)).body as SocialReportView;
const rowOf = (r: SocialReportView, p: ReportPlatform | 'other') => {
  const row = r.rows.find((x) => x.platform === p);
  if (!row) throw new Error(`no row ${p}`);
  return row;
};

beforeAll(async () => {
  applyTestEnv({ WEBHOOK_BASE_URL: undefined });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  orgId = (await db.organization.findFirstOrThrow({ orderBy: { createdAt: 'asc' } })).id;
  manager = await staff('sr.manager@demo.test', 'social_manager');
  founder = await staff('sr.founder@demo.test', 'founder');
  viewer = await staff('sr.viewer@demo.test', 'staff');
  // Accounts other tests left behind would mix into the platforms' rows.
  others = (
    await db.socialAccount.findMany({ where: { organizationId: orgId, enabled: true } })
  ).map((a) => a.id);
  await db.socialAccount.updateMany({ where: { id: { in: others } }, data: { enabled: false } });
  await account('facebook', '777000333111');
  await account('instagram', 'IG-1', { parentId: ids.facebook, credentialsEnc: null });
  await account('youtube', 'UC-1');
  // 19:59 and 20:00 UTC on 10 March are 23:59 on the 10th and 00:00 on the 11th in Dubai.
  await published('fb', 'facebook', '777000333111_1', '2026-03-10T19:59:00Z');
  await published('fbNextDay', 'facebook', '777000333111_2', '2026-03-10T20:00:00Z');
  await published('fbFirst', 'facebook', '777000333111_3', '2026-03-09T20:00:00Z');
  await published('fbDayBefore', 'facebook', '777000333111_4', '2026-03-09T19:59:00Z');
  await published('ig', 'instagram', 'IG-m1', '2026-03-10T08:00:00Z');
  await published('yt', 'youtube', 'yt-1', '2026-03-10T09:00:00Z');
  await published('bad', 'facebook', null, '2026-03-10T10:00:00Z', {
    status: 'failed',
    error: '=Meta answered 400: bad photo',
  });
  const hand = await db.socialPost.create({
    data: {
      organizationId: orgId,
      status: 'published',
      brief: 'By hand',
      scheduledFor: new Date('2026-03-10T06:00:00Z'),
    },
  });
  for (const [kind, status] of [
    ['snapchat', 'done'],
    ['linkedin_group', 'pending'],
  ] as const)
    await db.socialManualTask.create({
      data: {
        organizationId: orgId,
        postId: hand.id,
        kind,
        destinationName: kind,
        reason: 'No official posting API.',
        dueAt: new Date('2026-03-10T06:00:00Z'),
        status,
        ...(status === 'done' ? { doneAt: new Date('2026-03-10T07:00:00Z') } : {}),
      },
    });
  const thread = await db.socialThread.create({
    data: {
      organizationId: orgId,
      accountId: ids.facebook ?? '',
      kind: 'dm',
      externalId: `sr-${randomUUID()}`,
    },
  });
  for (const [direction, at] of [
    ['inbound', '2026-03-10T19:59:59Z'],
    ['inbound', '2026-03-10T20:00:01Z'],
    ['outbound', '2026-03-10T12:00:00Z'],
  ] as const)
    await db.socialMessage.create({
      data: {
        organizationId: orgId,
        threadId: thread.id,
        direction,
        status: 'received',
        sentAt: new Date(at),
      },
    });
  for (const [source, utmSource] of [
    ['website', 'instagram'],
    ['click_to_whatsapp', null],
    ['website', 'google'],
  ] as const)
    await db.leadIntake.create({
      data: {
        organizationId: orgId,
        source,
        sourceRef: `sr:${randomUUID()}`,
        facts: { utmSource },
        status: 'assigned',
        createdAt: new Date('2026-03-10T11:00:00Z'),
      },
    });
});

afterAll(async () => {
  // The next files start from the state this one found.
  await db.socialAccount.updateMany({
    where: { id: { in: Object.values(ids) } },
    data: { enabled: false },
  });
  await db.socialAccount.updateMany({ where: { id: { in: others } }, data: { enabled: true } });
  await db.$disconnect();
  await app.close();
});

describe('the hourly read of the platforms’ figures', () => {
  const at = new Date('2026-03-10T21:00:00Z');
  it('says "not read yet" before the first read', async () => {
    const fb = rowOf(await report(), 'facebook').figures;
    expect(fb.views).toMatchObject({ value: null, reason: 'not_synced' });
    expect(fb.followers).toMatchObject({ value: null, reason: 'not_synced' });
    expect(fb.published.value).toBe(2);
  });

  it('keeps what each platform answers, with a reason for the rest', async () => {
    const r = await sweepMetrics(deps(), at);
    expect(r).toMatchObject({ accounts: 3, posts: 6, errors: 0 });
    const m = await db.socialPostMetric.findUniqueOrThrow({
      where: { targetId: targets.fb ?? '' },
    });
    expect(m).toMatchObject({ views: 1000n, reach: 800n, likes: 12n, comments: 3n, shares: 0n });
    expect(m.engagement).toBe(15n);
    expect(m.unavailable).toMatchObject({ saves: 'not_supported', clicks: 'not_supported' });
    // Only reads: nothing is posted to a platform.
    expect(calls.every((c) => c.startsWith('GET '))).toBe(true);
    // Followers are filed under the day in Dubai, where it is already the 11th.
    const f = await db.socialAccountMetricDaily.findFirstOrThrow({
      where: { accountId: ids.facebook ?? '' },
    });
    expect(f.day.toISOString().slice(0, 10)).toBe('2026-03-11');
    expect(f.followers).toBe(5000n);
  });

  it('reads an account once an hour', async () => {
    expect((await sweepMetrics(deps(), new Date(at.getTime() + 30 * 60_000))).accounts).toBe(0);
    expect((await sweepMetrics(deps(), new Date(at.getTime() + 60 * 60_000))).accounts).toBe(3);
  });

  it('keeps the last figures and their time when a platform is down, and says so', async () => {
    metaDown = true;
    const r = await sweepMetrics(deps(), new Date(at.getTime() + 2 * 3_600_000));
    metaDown = false;
    expect(r.errors).toBe(2);
    const fb = rowOf(await report(), 'facebook');
    expect(fb.figures.views.value).toBe(2000);
    expect(fb.syncError).toContain('Try later');
    expect(fb.lastSyncedAt).toBe(new Date(at.getTime() + 3_600_000).toISOString());
  });
});

describe('the report', () => {
  it('cuts the day at midnight in Dubai and compares with the day before', async () => {
    const r = await report();
    expect(r).toMatchObject({
      timeZone: 'Asia/Dubai',
      from: '2026-03-10',
      to: '2026-03-10',
      previousFrom: '2026-03-09',
      running: false,
    });
    const fb = rowOf(r, 'facebook').figures;
    expect(fb.published).toMatchObject({ value: 2, previous: 1, change: 100 });
    expect(fb.failed.value).toBe(1);
    expect(fb.views).toMatchObject({ value: 2000, previous: 1000, change: 100, partial: false });
    expect(fb.messages.value).toBe(1);
    const next = rowOf(await report('period=daily&date=2026-03-11'), 'facebook').figures;
    expect(next.published.value).toBe(1);
    expect(next.followers.value).toBe(5000);
    expect(next.messages.value).toBe(1);
  });

  it('has a line for all nine platforms and never makes a figure up', async () => {
    const r = await report();
    expect(r.rows.map((x) => x.platform)).toEqual([
      'facebook',
      'instagram',
      'tiktok',
      'linkedin',
      'x',
      'youtube',
      'snapchat',
      'pinterest',
      'threads',
      'other',
    ]);
    expect(rowOf(r, 'threads').figures.views).toMatchObject({
      value: null,
      reason: 'not_connected',
    });
    const yt = rowOf(r, 'youtube').figures;
    expect(yt.views.value).toBe(77);
    expect(yt.reach).toMatchObject({ value: null, reason: 'not_supported' });
    expect(yt.messages).toMatchObject({ value: null, reason: 'not_supported' });
    // The channel hides its subscribers.
    expect(yt.followers).toMatchObject({ value: null, reason: 'no_history' });
    const snap = rowOf(r, 'snapchat').figures;
    expect(snap.manual.value).toBe(1);
    expect(snap.views).toMatchObject({ value: null, reason: 'by_hand' });
    expect(rowOf(r, 'linkedin').manualWaiting).toBe(1);
  });

  it('adds up what there is and marks a total that lacks something', async () => {
    const t = (await report()).totals;
    expect(t.published.value).toBe(4);
    expect(t.views).toMatchObject({ value: 2000 + 300 + 77, partial: true });
    expect(t.reach.value).toBe(1600 + 250);
    expect(t.manual.value).toBe(1);
  });

  it('counts leads by where they came from, and keeps Meta ads apart', async () => {
    const r = await report();
    expect(rowOf(r, 'instagram').figures.leads.value).toBe(1);
    expect(rowOf(r, 'other').figures.leads.value).toBe(1);
    expect(r.totals.leads.value).toBe(2);
  });

  it('shows a permission that is missing, not a zero', async () => {
    insightsRefused = true;
    await db.socialPostMetric.deleteMany({ where: { targetId: targets.fbNextDay ?? '' } });
    await sweepMetrics(deps(), new Date('2026-03-11T06:00:00Z'));
    insightsRefused = false;
    const fb = rowOf(await report('period=daily&date=2026-03-11'), 'facebook').figures;
    expect(fb.views).toMatchObject({ value: null, reason: 'permission' });
    expect(fb.engagement.value).toBe(15);
  });

  it('draws longer periods by week and checks the days asked for', async () => {
    const r = await report('period=custom&from=2026-01-01&to=2026-03-31');
    expect(r.bucket).toBe('week');
    expect(r.series.reduce((n, p) => n + p.published, 0)).toBe(6);
    const week = await report('period=weekly&date=2026-03-10');
    expect([week.from, week.to]).toEqual(['2026-03-09', '2026-03-15']);
    expect(week.series).toHaveLength(7);
    for (const bad of [
      'period=custom&from=2026-03-10',
      'period=custom&from=2026-03-10&to=2026-03-01',
      'period=custom&from=2020-01-01&to=2026-03-01',
      'period=daily&date=tomorrow',
    ])
      await manager.agent.get(`/api/v1/social/report?${bad}`).expect(400);
  });

  it('lists every post with its link, times, state, figures and reason', async () => {
    const r = (await manager.agent.get(`/api/v1/social/report/posts?${DAYQ}`).expect(200))
      .body as SocialReportPostsView;
    expect(r.total).toBe(7);
    const bad = r.posts.find((p) => p.status === 'failed');
    expect(bad).toMatchObject({ platform: 'facebook', publishedAt: null });
    expect(bad?.reason).toContain('bad photo');
    const ig = r.posts.find((p) => p.platform === 'instagram');
    expect(ig).toMatchObject({ url: 'https://example.com/IG-m1', status: 'published' });
    expect(ig?.metrics.reach).toEqual({ value: 250, reason: null });
    expect(ig?.metrics.clicks).toEqual({ value: null, reason: 'not_supported' });
    const page = (
      await manager.agent
        .get(`/api/v1/social/report/posts?${DAYQ}&platform=facebook&limit=2`)
        .expect(200)
    ).body as SocialReportPostsView;
    expect(page).toMatchObject({ total: 3, nextOffset: 2 });
  });

  it('is closed to people without the permission and shows no other company', async () => {
    await viewer.agent.get('/api/v1/social/report').expect(403);
    await viewer.agent.get(`/api/v1/social/report/export.csv?${DAYQ}`).expect(403);
    const other = await db.organization.create({ data: { name: 'Other report co' } });
    const a = await db.socialAccount.create({
      data: {
        organizationId: other.id,
        platform: 'pinterest',
        externalId: 'theirs',
        name: 'Theirs',
      },
    });
    await db.socialPost.create({
      data: {
        organizationId: other.id,
        status: 'published',
        brief: 'Their secret post',
        scheduledFor: new Date('2026-03-10T10:00:00Z'),
        targets: {
          create: {
            organizationId: other.id,
            accountId: a.id,
            platform: 'pinterest',
            status: 'published',
            publishedAt: new Date('2026-03-10T10:00:00Z'),
          },
        },
      },
    });
    const r = await report();
    expect(rowOf(r, 'pinterest')).toMatchObject({ connected: false, accounts: [] });
    expect(rowOf(r, 'pinterest').figures.published.value).toBe(0);
    const posts = await manager.agent.get(`/api/v1/social/report/posts?${DAYQ}`).expect(200);
    expect(JSON.stringify(posts.body)).not.toContain('Their secret post');
  });
});

describe('exports', () => {
  it('gives the table and the posts as CSV, and logs who took them', async () => {
    const csv = await manager.agent.get(`/api/v1/social/report/export.csv?${DAYQ}`).expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('social-report_2026-03-10.csv');
    expect(csv.text).toContain('Threads,2026-03-10');
    expect(csv.text).toContain('Not available: no account connected');
    const posts = await manager.agent
      .get(`/api/v1/social/report/export.csv?${DAYQ}&part=posts`)
      .expect(200);
    expect(posts.text).toContain('2026-03-10 23:59');
    // A platform's error text must not run as a formula in a spreadsheet.
    expect(posts.text).toContain("'=Meta answered 400");
    const log = await db.auditLog.findMany({ where: { action: 'social_report.exported' } });
    expect(log.length).toBeGreaterThanOrEqual(2);
  });
  it('gives a PDF', async () => {
    const pdf = await manager.agent
      .get(`/api/v1/social/report/export.pdf?${DAYQ}`)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          done(null, Buffer.concat(chunks));
        });
      })
      .expect(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });
});

describe('the external API', () => {
  const make = async (access: string[], actsAsUserId = manager.id) =>
    (
      (
        await founder.agent
          .post('/api/v1/api-keys')
          .send({ name: 'Report reader', actsAsUserId, access })
          .expect(201)
      ).body as ApiKeyCreated
    ).key;
  const call = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, key: string) =>
    request(server(app))[method](`/api/v1${path}`).set('Authorization', `Bearer ${key}`);

  it('reads the report with a social:read key and can change nothing', async () => {
    const key = await make(['social:read']);
    const r = (await call('get', `/external/social/report?${DAYQ}`, key).expect(200))
      .body as SocialReportView;
    expect(r.totals.published.value).toBe(4);
    await call('get', `/external/social/report/posts?${DAYQ}`, key).expect(200);
    for (const m of ['post', 'put', 'patch', 'delete'] as const)
      expect((await call(m, '/external/social/report', key).send({})).status).toBe(404);
    // The key opens no other route: not the staff app's report, nor anything that posts.
    expect((await call('get', '/social/report', key)).status).toBe(401);
    expect([401, 403]).toContain(
      (await call('post', '/social/library/schedules', key).send({})).status,
    );
    await call('get', '/external/leads', key).expect(403);
  });
  it('refuses a key without the access, a person without the right, and no key', async () => {
    await call('get', '/external/social/report', await make(['leads:read'])).expect(403);
    await call('get', '/external/social/report', await make(['social:read'], viewer.id)).expect(
      403,
    );
    await call('get', '/external/social/report', 'crmk_wrong').expect(401);
  });
});

describe('checks before a post is scheduled', () => {
  const content = async (title: string, caption: string) =>
    (
      await manager.agent
        .post('/api/v1/social/library/contents')
        .send({ title, caption, status: 'ready' })
        .expect(201)
    ).body as SocialContentView;
  const body = (contentId: string, at: number, accountId = ids.facebook ?? '') => ({
    contentId,
    kind: 'once',
    accountIds: [accountId],
    startAt: new Date(at).toISOString(),
    timeZone: 'Asia/Dubai',
  });
  const soon = Math.ceil((Date.now() + 3 * DAY) / 3_600_000) * 3_600_000;

  it('moves a post off a taken minute, says so first, and shows it after', async () => {
    await db.appSetting.deleteMany({
      where: { organizationId: orgId, key: 'social.publishing' },
    });
    const a = await content('Slot one', `First ${randomUUID()}`);
    const b = await content('Slot two', `Second ${randomUUID()}`);
    const first = (
      await manager.agent.post('/api/v1/social/library/schedules').send(body(a.id, soon))
    ).body as SocialScheduleView;
    expect(first.shiftedFrom).toBeNull();
    const at = soon + 30_000;
    const preview = (
      await manager.agent
        .post('/api/v1/social/library/schedules/preview')
        .send(body(b.id, at))
        .expect(200)
    ).body as SocialSchedulePreview;
    expect(preview.shift?.from).toBe(new Date(at).toISOString());
    const saved = (
      await manager.agent.post('/api/v1/social/library/schedules').send(body(b.id, at)).expect(201)
    ).body as SocialScheduleView;
    expect(saved.startAt).toBe(preview.shift?.to);
    expect(saved.shiftedFrom).toBe(new Date(at).toISOString());
    expect(new Date(saved.startAt ?? 0).getTime() - soon).toBeGreaterThanOrEqual(60_000);
  });

  it('refuses the same text from another library item until the person insists', async () => {
    const text = `Same words ${randomUUID()}`;
    const a = await content('Original', text);
    const b = await content('Copy', `  ${text.toUpperCase()} `);
    const at = soon + 2 * DAY;
    await manager.agent.post('/api/v1/social/library/schedules').send(body(a.id, at)).expect(201);
    const again = body(b.id, at + 5 * 3_600_000);
    const refused = await manager.agent
      .post('/api/v1/social/library/schedules')
      .send(again)
      .expect(409);
    expect(JSON.stringify(refused.body)).toContain('Duplicate post');
    await manager.agent
      .post('/api/v1/social/library/schedules')
      .send({ ...again, allowDuplicate: true })
      .expect(201);
  });

  it('refuses more than 280 characters for X before scheduling', async () => {
    await account('x', 'x-report');
    const long = await content('Long', `${'word '.repeat(60)}${randomUUID()}`);
    const r = await manager.agent
      .post('/api/v1/social/library/schedules')
      .send(body(long.id, soon + 4 * DAY, ids.x))
      .expect(400);
    expect(JSON.stringify(r.body)).toContain('X allows 280');
  });

  it('warns managers once before a YouTube sign-in ends', async () => {
    await db.socialAccount.update({
      where: { id: ids.youtube ?? '' },
      data: { signInExpiresAt: new Date(Date.now() + DAY) },
    });
    const mine = async () =>
      (await claimExpiryAlerts({ prisma: db })).filter((x) => x.accountId === ids.youtube);
    const [alert] = await mine();
    expect(alert?.userIds).toContain(manager.id);
    expect(await mine()).toHaveLength(0);
  });
});
