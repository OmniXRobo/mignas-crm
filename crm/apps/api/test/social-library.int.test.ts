import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, parseKeyring, type PrismaClient } from '@flydesk/db';
import { ObjectStore } from '@flydesk/inbox';
import {
  encryptCredentials,
  recoverStuckPublishing,
  sweepPublish,
  sweepSchedules,
} from '@flydesk/social';
import type {
  ManualDestinationView,
  ManualTaskView,
  PublishingGroupView,
  SocialCalendarEvent,
  SocialContentView,
  SocialDashboardView,
  SocialHistoryRow,
  SocialLibraryOptions,
  SocialScheduleView,
} from '@flydesk/shared';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * The social media library over real HTTP (ADR 0051): content with photos and videos, publishing
 * groups mixing an API account and a by-hand destination, publish-now, one-off and recurring
 * schedules through the worker's sweeps against a stand-in for graph.facebook.com, the
 * publishing rules, failure and retry, restart recovery, the calendar and company isolation.
 */
const PASSWORD = 'a long enough password 1';
const PAGE = '777000999222';
const PAGE_TOKEN = 'EAAG-library-page-token-0000000000';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
/** A 4×3 JPEG and a half-transparent 4×3 WebP, standing in for staff photos. */
const JPEG = Buffer.from(
  '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAADAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABQb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCwAQp9/9k=',
  'base64',
);
const WEBP = Buffer.from(
  'UklGRloAAABXRUJQVlA4WAoAAAAQAAAAAwAAAgAAQUxQSAoAAAABB1DAiAhERP8DVlA4ICoAAACwAQCdASoEAAMAAUAmJZgCdLoABGaAAP76V3f7g5cuIKMv61CMOZCAAAA=',
  'base64',
);
/** The start of an MP4 file: an `ftyp` box (enough for the type check). */
const MP4 = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from('ftypmp42'),
  Buffer.from([0, 0, 0, 0]),
  Buffer.from('mp42isom'),
  Buffer.alloc(64),
]);

let app: INestApplication;
let db: PrismaClient;
let graph: Server;
let graphUrl = '';
let manager: Agent;
let viewer: Agent;
let accountId = '';
let store: ObjectStore;
const published: { message?: string }[] = [];

function startGraph(): Promise<string> {
  graph = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? '/', 'http://graph.test');
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      if (req.headers.authorization !== `Bearer ${PAGE_TOKEN}`) {
        send(400, { error: { message: 'Invalid OAuth access token', code: 190 } });
        return;
      }
      if (url.pathname === `/v25.0/${PAGE}/feed` && req.method === 'POST') {
        const msg = JSON.parse(body) as { message?: string };
        if (msg.message?.includes('FAIL')) {
          send(500, { error: { message: 'An unexpected error has occurred', code: 2 } });
          return;
        }
        published.push(msg);
        send(200, { id: `${PAGE}_${String(published.length)}` });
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
const deps = () => ({
  prisma: db,
  keyring: keyring(),
  store,
  graphBase: graphUrl,
  graphVersion: 'v25.0',
  linkedinVersion: '202605',
  publicApiUrl: null,
});

async function newContent(title: string, caption: string): Promise<SocialContentView> {
  return (
    await manager
      .post('/api/v1/social/library/contents')
      .send({ title, caption, hashtags: '#Dubai', status: 'ready' })
      .expect(201)
  ).body as SocialContentView;
}

async function schedule(body: Record<string, unknown>): Promise<SocialScheduleView> {
  return (await manager.post('/api/v1/social/library/schedules').send(body).expect(201))
    .body as SocialScheduleView;
}

beforeAll(async () => {
  graphUrl = await startGraph();
  applyTestEnv({ META_GRAPH_BASE_URL: graphUrl, WEBHOOK_BASE_URL: undefined });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  store = new ObjectStore({
    endpoint: inject('s3Endpoint'),
    region: 'us-east-1',
    accessKey: 'flydesk-test',
    secretKey: 'flydesk-test-secret',
    bucket: 'flydesk-media',
  });
  manager = (await staff('sl.manager@demo.test', 'social_manager')).agent;
  viewer = (await staff('sl.viewer@demo.test', 'staff')).agent;
  const org = await db.organization.findFirstOrThrow({ orderBy: { createdAt: 'asc' } });
  accountId = (
    await db.socialAccount.create({
      data: {
        organizationId: org.id,
        platform: 'facebook',
        externalId: PAGE,
        name: 'Library test page',
        credentialsEnc: encryptCredentials(keyring(), { accessToken: PAGE_TOKEN }),
        subscribedAt: new Date(),
      },
    })
  ).id;
});

afterAll(async () => {
  store.destroy();
  await db.$disconnect();
  await app.close();
  await new Promise((r) => graph.close(r));
});

describe('content library', () => {
  it('keeps people without social rights out', async () => {
    await viewer.get('/api/v1/social/library/options').expect(403);
    await viewer.post('/api/v1/social/library/contents').send({ title: 'x' }).expect(403);
    const o = (await manager.get('/api/v1/social/library/options').expect(200))
      .body as SocialLibraryOptions;
    expect(o.can).toEqual({ create: true, approve: true, manage: true });
    expect(o.settings.timeZone).toBe('Asia/Dubai');
    expect(o.accounts.some((a) => a.id === accountId && a.publish)).toBe(true);
  });

  it('creates, edits with version checks, searches, and holds photos and videos', async () => {
    const c = await newContent('Office space promo', 'Offices from AED 20,000 a year.');
    expect(c.status).toBe('ready');
    await manager
      .patch(`/api/v1/social/library/contents/${c.id}`)
      .send({ version: c.version + 5, title: 'Stale' })
      .expect(409);
    const edited = (
      await manager
        .patch(`/api/v1/social/library/contents/${c.id}`)
        .send({ version: c.version, campaign: 'Q1 offices', brand: 'Mignas' })
        .expect(200)
    ).body as SocialContentView;
    expect(edited.campaign).toBe('Q1 offices');
    const withPhoto = (
      await manager
        .post(`/api/v1/social/library/contents/${c.id}/media`)
        .attach('file', PNG, 'photo.png')
        .expect(201)
    ).body as SocialContentView;
    expect(withPhoto.media).toHaveLength(1);
    expect(withPhoto.media[0]).toMatchObject({ kind: 'image', mimeType: 'image/jpeg' });
    const withVideo = (
      await manager
        .post(`/api/v1/social/library/contents/${c.id}/media`)
        .attach('file', MP4, 'clip.mp4')
        .expect(201)
    ).body as SocialContentView;
    expect(withVideo.media.map((m) => m.kind)).toEqual(['image', 'video']);
    await manager
      .post(`/api/v1/social/library/contents/${c.id}/media`)
      .attach('file', Buffer.from('not a picture'), 'x.txt')
      .expect(400);
    const file = await manager
      .get(`/api/v1/social/library/media/${withPhoto.media[0]?.id ?? ''}`)
      .expect(200);
    expect(file.headers['content-type']).toContain('image/jpeg');
    const found = (
      await manager
        .get('/api/v1/social/library/contents?q=offices&campaign=Q1%20offices')
        .expect(200)
    ).body as SocialContentView[];
    expect(found.map((x) => x.id)).toContain(c.id);
    const copy = (
      await manager.post(`/api/v1/social/library/contents/${c.id}/duplicate`).expect(201)
    ).body as SocialContentView;
    expect(copy.id).not.toBe(c.id);
    expect(copy.media).toHaveLength(2);
    // Removing a never-used item deletes it; the original keeps its files.
    await manager.delete(`/api/v1/social/library/contents/${copy.id}`).expect(204);
    await manager.get(`/api/v1/social/library/contents/${copy.id}`).expect(404);
    const again = (await manager.get(`/api/v1/social/library/contents/${c.id}`).expect(200))
      .body as SocialContentView;
    expect(again.media).toHaveLength(2);
  });
});

describe('photos and videos (ADR 0057)', () => {
  const add = (id: string, file: Buffer, name: string, query = '') =>
    manager.post(`/api/v1/social/library/contents/${id}/media${query}`).attach('file', file, name);

  it('stores JPEG, PNG and WebP photos as upright JPEGs, keeps MP4 videos, and replaces in place', async () => {
    const c = await newContent('Restaurant business for sale', 'A UAE restaurant opportunity.');
    await add(c.id, JPEG, 'front.jpg').expect(201);
    await add(c.id, PNG, 'menu.png').expect(201);
    await add(c.id, WEBP, 'dining.webp').expect(201);
    const v = (await add(c.id, MP4, 'tour.mp4').expect(201)).body as SocialContentView;
    expect(v.media.map((m) => [m.name, m.kind, m.mimeType])).toEqual([
      ['front.jpg', 'image', 'image/jpeg'],
      ['menu.png', 'image', 'image/jpeg'],
      ['dining.webp', 'image', 'image/jpeg'],
      ['tour.mp4', 'video', 'video/mp4'],
    ]);
    expect(v.media[2]).toMatchObject({ width: 4, height: 3 });
    // Every photo really is a JPEG in storage, so Instagram can take it.
    for (const m of v.media.filter((x) => x.kind === 'image')) {
      const row = await db.socialMediaFile.findUniqueOrThrow({ where: { id: m.id } });
      const bytes = await store.bytes(row.storageKey);
      expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xff, 0xd8, 0xff]);
    }
    // Still there after a reload.
    const reloaded = (await manager.get(`/api/v1/social/library/contents/${c.id}`).expect(200))
      .body as SocialContentView;
    expect(reloaded.media.map((m) => m.id)).toEqual(v.media.map((m) => m.id));
    // Replace keeps the position; the old file leaves the post.
    const menu = v.media[1]?.id ?? '';
    const replaced = (await add(c.id, JPEG, 'menu-new.jpg', `?replace=${menu}`).expect(201))
      .body as SocialContentView;
    expect(replaced.media.map((m) => m.name)).toEqual([
      'front.jpg',
      'menu-new.jpg',
      'dining.webp',
      'tour.mp4',
    ]);
    await add(c.id, JPEG, 'x.jpg', `?replace=${menu}`).expect(404);
    // Clear reasons, never a server error.
    const fake = await add(c.id, Buffer.from('GIF89a not really'), 'anim.gif').expect(400);
    expect(JSON.stringify(fake.body)).toContain('JPEG, PNG or WebP');
    const mov = await manager
      .post(`/api/v1/social/library/contents/${c.id}/media`)
      .attach('file', Buffer.from('not an mp4 video at all'), {
        filename: 'clip.mov',
        contentType: 'video/quicktime',
      })
      .expect(400);
    expect(JSON.stringify(mov.body)).toContain('MP4');
    // Ten files at most; replacing still works at ten.
    for (let i = replaced.media.length; i < 10; i++)
      await add(c.id, JPEG, `p${String(i)}.jpg`).expect(201);
    const full = await add(c.id, JPEG, 'eleven.jpg').expect(400);
    expect(JSON.stringify(full.body)).toContain('up to 10 files');
    await add(c.id, PNG, 'swap.png', `?replace=${v.media[0]?.id ?? ''}`).expect(201);
    await viewer
      .post(`/api/v1/social/library/contents/${c.id}/media`)
      .attach('file', JPEG, 'no.jpg')
      .expect(403);
  });

  it('publishes to Instagram with its Page’s token, and sends it by hand only when there is no photo', async () => {
    const org = await db.organization.findFirstOrThrow({ orderBy: { createdAt: 'asc' } });
    const ig = await db.socialAccount.create({
      data: {
        organizationId: org.id,
        platform: 'instagram',
        externalId: '178400000000222',
        name: 'Library test Instagram',
        parentId: accountId,
        subscribedAt: new Date(),
      },
    });
    try {
      const withPhoto = await newContent('IG with photo', 'Photo post.');
      await add(withPhoto.id, JPEG, 'p.jpg').expect(201);
      const ok = (
        await manager
          .post('/api/v1/social/library/schedules/preview')
          .send({ contentId: withPhoto.id, kind: 'now', accountIds: [ig.id] })
          .expect(200)
      ).body as { automatic: { accountId: string }[]; manual: { reason: string }[] };
      expect(ok.automatic.map((a) => a.accountId)).toEqual([ig.id]);
      const noPhoto = await newContent('IG without photo', 'Text only.');
      const manual = (
        await manager
          .post('/api/v1/social/library/schedules/preview')
          .send({ contentId: noPhoto.id, kind: 'now', accountIds: [ig.id] })
          .expect(200)
      ).body as { automatic: unknown[]; manual: { reason: string }[] };
      expect(manual.automatic).toEqual([]);
      expect(manual.manual[0]?.reason).toContain('Instagram needs a photo or a video');
    } finally {
      await db.socialAccount.delete({ where: { id: ig.id } });
    }
  });
});

describe('publishing', () => {
  let destination = '';
  let group = '';

  it('makes a publishing group of a Page and a Facebook Group posted by hand', async () => {
    // No gap between posts in these tests; the duplicate window stays at 24 hours.
    await manager
      .put('/api/v1/social/library/settings')
      .send({ minIntervalMinutes: 0, maxPostsPerDay: 100 })
      .expect(204);
    destination = (
      (
        await manager
          .post('/api/v1/social/library/destinations')
          .send({
            kind: 'facebook_group',
            name: 'Dubai business owners',
            url: 'https://www.facebook.com/groups/123',
          })
          .expect(201)
      ).body as ManualDestinationView
    ).id;
    group = (
      (
        await manager
          .post('/api/v1/social/library/groups')
          .send({ name: 'Everywhere', accountIds: [accountId], destinationIds: [destination] })
          .expect(201)
      ).body as PublishingGroupView
    ).id;
  });

  it('publishes now to the Page and leaves a by-hand task for the Group', async () => {
    const c = await newContent('Publish now', 'Business setup in 3 days.');
    const preview = (
      await manager
        .post('/api/v1/social/library/schedules/preview')
        .send({ contentId: c.id, kind: 'now', groupIds: [group] })
        .expect(200)
    ).body as { automatic: { accountId: string }[]; manual: { name: string }[] };
    expect(preview.automatic.map((a) => a.accountId)).toEqual([accountId]);
    expect(preview.manual.map((m) => m.name)).toEqual(['Dubai business owners']);
    const s = await schedule({ contentId: c.id, kind: 'now', groupIds: [group] });
    expect(s.status).toBe('active');
    expect((await sweepSchedules(deps())).runs).toBe(1);
    expect(await sweepPublish(deps())).toEqual({ published: 1, failed: 0 });
    expect(published.at(-1)?.message).toBe('Business setup in 3 days.\n\n#Dubai');
    const history = (await manager.get('/api/v1/social/library/history').expect(200)).body as {
      rows: SocialHistoryRow[];
    };
    expect(history.rows.find((r) => r.contentId === c.id)).toMatchObject({
      status: 'published',
      url: `https://www.facebook.com/${PAGE}_${String(published.length)}`,
    });
    const tasks = (await manager.get('/api/v1/social/library/tasks').expect(200))
      .body as ManualTaskView[];
    const task = tasks.find((t) => t.contentId === c.id);
    expect(task).toMatchObject({ destinationName: 'Dubai business owners', status: 'pending' });
    expect(task?.caption).toContain('Business setup in 3 days.');
    await manager
      .patch(`/api/v1/social/library/tasks/${task?.id ?? ''}`)
      .send({ status: 'done', postedUrl: 'https://www.facebook.com/groups/123/posts/9' })
      .expect(204);
    const content = (await manager.get(`/api/v1/social/library/contents/${c.id}`).expect(200))
      .body as SocialContentView;
    // Once on the Page and once by hand in the Group.
    expect(content.publishCount).toBe(2);
  });

  it('does not post the same content to the same Page again within the duplicate window', async () => {
    const c = (
      (await manager.get('/api/v1/social/library/contents?q=Publish%20now').expect(200))
        .body as SocialContentView[]
    )[0];
    const before = published.length;
    // Refused when it is scheduled, naming the post it repeats (ADR 0074)…
    const refused = await manager
      .post('/api/v1/social/library/schedules')
      .send({ contentId: c?.id, kind: 'now', accountIds: [accountId] })
      .expect(409);
    expect(JSON.stringify(refused.body)).toContain('Duplicate post');
    // …and skipped when it runs, for schedules made before that check.
    const { organizationId } = await db.socialAccount.findUniqueOrThrow({
      where: { id: accountId },
    });
    await db.socialSchedule.create({
      data: {
        organizationId,
        contentId: c?.id ?? '',
        kind: 'now',
        status: 'active',
        accountIds: [accountId],
        nextRunAt: new Date(),
      },
    });
    await sweepSchedules(deps());
    await sweepPublish(deps());
    expect(published.length).toBe(before);
    const history = (await manager.get('/api/v1/social/library/history').expect(200)).body as {
      rows: SocialHistoryRow[];
    };
    const skipped = history.rows.find((r) => r.contentId === c?.id && r.status === 'skipped');
    expect(skipped?.error).toBeTruthy();
  });

  it('lets a person try a skipped post again once the posting rules allow it', async () => {
    const skipped = (
      (await manager.get('/api/v1/social/library/history').expect(200)).body as {
        rows: SocialHistoryRow[];
      }
    ).rows.find((r) => r.status === 'skipped');
    expect(skipped).toBeTruthy();
    const results = (
      (await manager.get('/api/v1/social/library/results?status=failed').expect(200)).body as {
        rows: { id: string; canRetry: boolean }[];
      }
    ).rows;
    expect(results.find((r) => r.id === `t:${skipped?.targetId ?? ''}`)?.canRetry).toBe(true);
    // Still inside the duplicate window: tried again, it is refused with the reason.
    const refused = await manager
      .post(`/api/v1/social/library/history/${skipped?.targetId ?? ''}/retry`)
      .expect(409);
    expect(JSON.stringify(refused.body)).toContain('duplicate prevention');
    // With the rule switched off, the same post goes out.
    await manager
      .put('/api/v1/social/library/settings')
      .send({ minIntervalMinutes: 0, maxPostsPerDay: 100, duplicateWindowHours: 0 })
      .expect(204);
    try {
      await manager
        .post(`/api/v1/social/library/history/${skipped?.targetId ?? ''}/retry`)
        .expect(204);
      const before = published.length;
      await sweepPublish(deps());
      expect(published.length).toBe(before + 1);
      const target = await db.socialPostTarget.findUniqueOrThrow({
        where: { id: skipped?.targetId ?? '' },
      });
      expect(target.status).toBe('published');
    } finally {
      await manager
        .put('/api/v1/social/library/settings')
        .send({ minIntervalMinutes: 0, maxPostsPerDay: 100 })
        .expect(204);
    }
  });

  it('does not let a post that never went out hold back the next one', async () => {
    await manager
      .put('/api/v1/social/library/settings')
      .send({ minIntervalMinutes: 30, maxPostsPerDay: 100 })
      .expect(204);
    // Three days ahead, clear of the posts made above.
    const at = new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000 + 3 * 86_400_000);
    const { organizationId } = await db.socialAccount.findUniqueOrThrow({
      where: { id: accountId },
    });
    const gone = await newContent('Never went out', 'A post that failed.');
    const post = await db.socialPost.create({
      data: {
        organizationId,
        status: 'failed',
        source: 'library',
        brief: 'Never went out',
        scheduledFor: new Date(at.getTime() - 5 * 60_000),
        contentId: gone.id,
        targets: { create: { organizationId, accountId, platform: 'facebook', status: 'pending' } },
      },
    });
    try {
      const c = await newContent('Right after', 'Goes out anyway.');
      await schedule({
        contentId: c.id,
        kind: 'once',
        startAt: at.toISOString(),
        accountIds: [accountId],
      });
      const later = new Date(at.getTime() + 1000);
      await sweepSchedules(deps(), later);
      const run = await db.socialPost.findFirstOrThrow({
        where: { contentId: c.id },
        include: { targets: true },
      });
      expect(run.targets.map((t) => [t.status, t.error])).toEqual([['pending', null]]);
      await db.socialPost.delete({ where: { id: run.id } });
    } finally {
      await db.socialPost.delete({ where: { id: post.id } });
      await manager
        .put('/api/v1/social/library/settings')
        .send({ minIntervalMinutes: 0, maxPostsPerDay: 100 })
        .expect(204);
    }
  });

  it('retries a failed post, then lets a person try again', async () => {
    const c = await newContent('Failing post', 'FAIL on purpose');
    await schedule({ contentId: c.id, kind: 'now', accountIds: [accountId] });
    await sweepSchedules(deps());
    const t0 = Date.now();
    let failed = 0;
    // A temporary problem at the platform gets six tries, further and further apart.
    for (let i = 0; i < 6; i++)
      failed += (await sweepPublish(deps(), new Date(t0 + i * 31 * 60_000))).failed;
    expect(failed).toBe(1);
    const row = (
      (await manager.get('/api/v1/social/library/history?status=failed').expect(200)).body as {
        rows: SocialHistoryRow[];
      }
    ).rows.find((r) => r.contentId === c.id);
    expect(row).toMatchObject({ status: 'failed', attempts: 6 });
    expect(row?.error).toContain('unexpected error');
    await manager.post(`/api/v1/social/library/history/${row?.targetId ?? ''}/retry`).expect(204);
    const target = await db.socialPostTarget.findUniqueOrThrow({
      where: { id: row?.targetId ?? '' },
    });
    expect(target.status).toBe('pending');
  });

  it('puts posts stuck in publishing after a restart back in the queue', async () => {
    const post = await db.socialPost.findFirstOrThrow({ where: { status: 'scheduled' } });
    await db.$executeRaw`UPDATE social_posts SET status = 'publishing', updated_at = now() - interval '1 hour' WHERE id = ${post.id}::uuid`;
    expect(await recoverStuckPublishing({ prisma: db })).toEqual({ recovered: 1 });
    expect((await db.socialPost.findUniqueOrThrow({ where: { id: post.id } })).status).toBe(
      'scheduled',
    );
  });
});

describe('schedules', () => {
  it('still posts a run picked up seconds late when catch-up is 0', async () => {
    await manager
      .put('/api/v1/social/library/settings')
      .send({ minIntervalMinutes: 0, maxPostsPerDay: 100, catchUpMinutes: 0 })
      .expect(204);
    try {
      const c = await newContent('On time', 'Posted at its time.');
      const at = new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000 + 5 * 86_400_000);
      const s = await schedule({
        contentId: c.id,
        kind: 'once',
        startAt: at.toISOString(),
        accountIds: [accountId],
      });
      // The sweep runs every 15 seconds, so a run is always found a little after its time.
      await sweepSchedules(deps(), new Date(at.getTime() + 20_000));
      expect(await db.socialPost.count({ where: { scheduleId: s.id } })).toBe(1);
      await db.socialPost.deleteMany({ where: { scheduleId: s.id } });
    } finally {
      await manager
        .put('/api/v1/social/library/settings')
        .send({ minIntervalMinutes: 0, maxPostsPerDay: 100 })
        .expect(204);
    }
  });

  it('runs a recurring schedule once per slot, even if the sweep repeats', async () => {
    const c = await newContent('Daily tip', 'Tip of the day.');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(new Date());
    const s = await schedule({
      contentId: c.id,
      kind: 'recurring',
      accountIds: [accountId],
      recurrence: { freq: 'daily', interval: 2, times: ['09:00', '18:00'], startDate: today },
    });
    expect(s.status).toBe('active');
    expect(s.upcoming.length).toBeGreaterThan(2);
    const at = new Date(s.nextRunAt ?? '');
    const r = await sweepSchedules(deps(), at);
    expect(r.runs).toBe(1);
    // Restart mid-run: the same slot comes round again and is not posted twice.
    await db.socialSchedule.update({ where: { id: s.id }, data: { nextRunAt: at } });
    await sweepSchedules(deps(), at);
    expect(await db.socialPost.count({ where: { scheduleId: s.id } })).toBe(1);
    const fresh = await db.socialSchedule.findUniqueOrThrow({ where: { id: s.id } });
    expect(fresh.runCount).toBe(1);
    expect(fresh.nextRunAt?.getTime()).toBeGreaterThan(at.getTime());

    const view = (await manager.get(`/api/v1/social/library/schedules/${s.id}`).expect(200))
      .body as SocialScheduleView;
    const paused = (
      await manager
        .patch(`/api/v1/social/library/schedules/${s.id}`)
        .send({ version: view.version, action: 'pause' })
        .expect(200)
    ).body as SocialScheduleView;
    expect(paused.status).toBe('paused');
    expect((await sweepSchedules(deps(), new Date(at.getTime() + 30 * 86_400_000))).runs).toBe(0);
    const resumed = (
      await manager
        .patch(`/api/v1/social/library/schedules/${s.id}`)
        .send({ version: paused.version, action: 'resume' })
        .expect(200)
    ).body as SocialScheduleView;
    expect(resumed.status).toBe('active');
    const stopped = (
      await manager
        .patch(`/api/v1/social/library/schedules/${s.id}`)
        .send({ version: resumed.version, action: 'cancel' })
        .expect(200)
    ).body as SocialScheduleView;
    expect(stopped.status).toBe('cancelled');
  });

  it('posts several library posts in turn on a repeat (ADR 0056)', async () => {
    const a = await newContent('Turn A', 'First of three.');
    const b = await newContent('Turn B', 'Second of three.');
    const c = await newContent('Turn C', 'Third of three.');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(new Date());
    const base = {
      contentId: a.id,
      kind: 'recurring',
      accountIds: [accountId],
      recurrence: { freq: 'daily', interval: 1, times: ['07:00'], startDate: today },
    };
    await manager
      .post('/api/v1/social/library/schedules')
      .send({
        ...base,
        kind: 'once',
        startAt: new Date(Date.now() + 86_400_000).toISOString(),
        rotationContentIds: [b.id],
      })
      .expect(400);
    await manager
      .post('/api/v1/social/library/schedules')
      .send({ ...base, rotationContentIds: [a.id, b.id] })
      .expect(400);
    await manager
      .post('/api/v1/social/library/schedules')
      .send({ ...base, rotationContentIds: ['00000000-0000-7000-8000-000000000000'] })
      .expect(400);
    const s = await schedule({ ...base, rotationContentIds: [b.id, c.id] });
    expect(s.rotation.map((r) => r.title)).toEqual(['Turn B', 'Turn C']);
    const from = new Date(s.nextRunAt ?? '');
    const cal = (
      await manager
        .get(
          `/api/v1/social/library/calendar?from=${from.toISOString()}&to=${new Date(from.getTime() + 4 * 86_400_000).toISOString()}`,
        )
        .expect(200)
    ).body as SocialCalendarEvent[];
    expect(cal.filter((e) => e.scheduleId === s.id).map((e) => e.contentId)).toEqual([
      a.id,
      b.id,
      c.id,
      a.id,
    ]);
    for (let i = 0; i < 4; i++) {
      const fresh = await db.socialSchedule.findUniqueOrThrow({ where: { id: s.id } });
      expect((await sweepSchedules(deps(), fresh.nextRunAt ?? new Date())).runs).toBe(1);
    }
    const posts = await db.socialPost.findMany({
      where: { scheduleId: s.id },
      orderBy: { slotAt: 'asc' },
    });
    expect(posts.map((p) => p.contentId)).toEqual([a.id, b.id, c.id, a.id]);
    await manager
      .patch(`/api/v1/social/library/schedules/${s.id}`)
      .send({
        version: (await db.socialSchedule.findUniqueOrThrow({ where: { id: s.id } })).version,
        action: 'cancel',
      })
      .expect(200);
  });

  it('shows one-off posts on the calendar and moves them by drag and drop', async () => {
    const c = await newContent('Event invite', 'Join our seminar.');
    const when = new Date(Date.now() + 3 * 86_400_000);
    await schedule({
      contentId: c.id,
      kind: 'once',
      accountIds: [accountId],
      startAt: when.toISOString(),
    });
    await sweepSchedules(deps(), when);
    const from = new Date(Date.now() - 86_400_000).toISOString();
    const to = new Date(Date.now() + 10 * 86_400_000).toISOString();
    const events = (
      await manager
        .get(
          `/api/v1/social/library/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
        )
        .expect(200)
    ).body as SocialCalendarEvent[];
    const e = events.find((x) => x.contentId === c.id && x.postId);
    expect(e?.movable).toBe(true);
    const later = new Date(when.getTime() + 86_400_000).toISOString();
    await manager
      .post('/api/v1/social/library/calendar/move')
      .send({ postId: e?.postId, version: e?.version, scheduledFor: later })
      .expect(200);
    const post = await db.socialPost.findUniqueOrThrow({ where: { id: e?.postId ?? '' } });
    expect(post.scheduledFor.toISOString()).toBe(later);
    // The old version is refused.
    await manager
      .post('/api/v1/social/library/calendar/move')
      .send({ postId: e?.postId, version: e?.version, scheduledFor: later })
      .expect(409);
  });

  it('sums it all up on the dashboard', async () => {
    const d = (await manager.get('/api/v1/social/library/dashboard').expect(200))
      .body as SocialDashboardView;
    expect(d.posts.published).toBeGreaterThanOrEqual(1);
    expect(d.posts.failed).toBeGreaterThanOrEqual(0);
    expect(d.library.total).toBeGreaterThanOrEqual(4);
    expect(d.engagement).toBeNull();
  });
});

describe('simple publishing (ADR 0061)', () => {
  it('publishes the same approved post every day to the account and prepares the groups', async () => {
    const c = await newContent('Every day', 'The same approved post each day.');
    const n = String(Date.now()).slice(-9);
    const imported = (
      await manager
        .post('/api/v1/social/group-library/import')
        .send({
          text: [
            `https://www.facebook.com/groups/77${n}, Dubai Business Owners ${n}`,
            `https://www.facebook.com/search/groups/?q=UAE%20Investors%20${n}, UAE Investors ${n}`,
          ].join('\n'),
        })
        .expect(200)
    ).body as { added: number };
    expect(imported, JSON.stringify(imported)).toMatchObject({ added: 2 });
    const groups = await db.socialDestination.findMany({
      where: {
        kind: 'facebook_group',
        name: { in: [`Dubai Business Owners ${n}`, `UAE Investors ${n}`] },
      },
    });
    expect(groups).toHaveLength(2);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(new Date());
    const end = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(
      new Date(Date.now() + 5 * 86_400_000),
    );
    const s = await schedule({
      contentId: c.id,
      kind: 'recurring',
      accountIds: [accountId],
      destinationIds: groups.map((g) => g.id),
      recurrence: { freq: 'daily', interval: 1, times: ['10:00'], startDate: today, endDate: end },
      groupOptions: { mode: 'manual', excludePublished: false },
    });
    const before = published.length;
    for (let day = 0; day < 2; day++) {
      const fresh = await db.socialSchedule.findUniqueOrThrow({ where: { id: s.id } });
      const at = fresh.nextRunAt ?? new Date();
      expect((await sweepSchedules(deps(), at)).runs).toBe(1);
      await sweepPublish(deps(), at);
    }
    // Day two is not refused as a repeat of day one: the same schedule is meant to repeat.
    expect(published.length - before).toBe(2);
    const tasks = await db.socialManualTask.findMany({ where: { post: { scheduleId: s.id } } });
    expect(tasks).toHaveLength(4);
    expect(tasks.every((t) => t.status === 'pending')).toBe(true);
    const fresh = await db.socialSchedule.findUniqueOrThrow({ where: { id: s.id } });
    expect(fresh.lastError).toBeNull();

    const r = (
      await manager.get(`/api/v1/social/library/results?q=${encodeURIComponent('Every day')}`)
    ).body as {
      rows: { kind: string; status: string; destination: string; caption: string | null }[];
      counts: Record<string, number>;
    };
    expect(r.rows.filter((x) => x.kind === 'automatic' && x.status === 'published')).toHaveLength(
      2,
    );
    const manual = r.rows.filter((x) => x.kind === 'manual');
    expect(manual).toHaveLength(4);
    // Due now: Manual Action Required; due later (tomorrow's group posts): Scheduled.
    expect(
      manual.every((x) => ['manual_action', 'scheduled'].includes(x.status) && x.caption),
    ).toBe(true);
    expect(r.counts.published).toBeGreaterThanOrEqual(2);
    // People without access to social posts see nothing.
    await viewer.get('/api/v1/social/library/results').expect(403);

    await manager
      .patch(`/api/v1/social/library/schedules/${s.id}`)
      .send({ version: fresh.version, action: 'cancel' })
      .expect(200);
  });

  it('keeps a photo for one platform and shows it cut to that platform', async () => {
    const c = await newContent('Per platform', 'A photo for Instagram only.');
    const one = (
      await manager
        .post(`/api/v1/social/library/contents/${c.id}/media?platforms=instagram`)
        .attach('file', JPEG, { filename: 'ig.jpg', contentType: 'image/jpeg' })
        .expect(201)
    ).body as SocialContentView;
    expect(one.media[0]?.platforms).toEqual(['instagram']);
    await manager
      .post(`/api/v1/social/library/contents/${c.id}/media?platforms=myspace`)
      .attach('file', JPEG, { filename: 'x.jpg', contentType: 'image/jpeg' })
      .expect(400);
    const fileId = one.media[0]?.id ?? '';
    const preview = await manager
      .get(`/api/v1/social/library/media/${fileId}/preview/instagram`)
      .expect(200);
    expect(preview.headers['content-type']).toBe('image/jpeg');
    const all = (
      await manager
        .patch(`/api/v1/social/library/contents/${c.id}/media/${fileId}`)
        .send({ platforms: [] })
        .expect(200)
    ).body as SocialContentView;
    expect(all.media[0]?.platforms).toEqual([]);
  });
});

/** Width and height from a JPEG's start-of-frame marker. */
function jpegSize(b: Buffer): [number, number] {
  let i = 2;
  while (i < b.length) {
    const marker = b[i + 1] ?? 0;
    const len = b.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    i += 2 + len;
  }
  return [0, 0];
}

describe('post types (ADR 0062)', () => {
  const add = (id: string, file: Buffer, name: string) =>
    manager.post(`/api/v1/social/library/contents/${id}/media`).attach('file', file, name);
  const preview = async (contentId: string) =>
    (
      await manager
        .post('/api/v1/social/library/schedules/preview')
        .send({ contentId, kind: 'now', accountIds: [accountId] })
        .expect(200)
    ).body as { automatic: { accountId: string }[]; manual: { reason: string }[] };

  it('approving a post keeps its caption, hashtags and settings', async () => {
    const draft = (
      await manager
        .post('/api/v1/social/library/contents')
        .send({ title: 'Keep me', caption: 'Visa in 5 days', hashtags: '#Visa', brand: 'Demo' })
        .expect(201)
    ).body as SocialContentView;
    const approved = (
      await manager
        .patch(`/api/v1/social/library/contents/${draft.id}`)
        .send({ version: draft.version, status: 'ready' })
        .expect(200)
    ).body as SocialContentView;
    expect(approved).toMatchObject({
      status: 'ready',
      caption: 'Visa in 5 days',
      hashtags: '#Visa',
      brand: 'Demo',
    });
  });

  it('sends a format the platform lacks, or a post missing its files, to a person', async () => {
    const c = await newContent('Formats', 'One photo.');
    await add(c.id, JPEG, 'one.jpg').expect(201);
    expect((await preview(c.id)).automatic.map((a) => a.accountId)).toEqual([accountId]);

    const fresh = (await manager.get(`/api/v1/social/library/contents/${c.id}`).expect(200))
      .body as SocialContentView;
    const carousel = (
      await manager
        .patch(`/api/v1/social/library/contents/${c.id}`)
        .send({ version: fresh.version, postType: 'carousel' })
        .expect(200)
    ).body as SocialContentView;
    expect(carousel.postType).toBe('carousel');
    expect(carousel.caption).toBe('One photo.');
    const lacks = await preview(c.id);
    expect(lacks.automatic).toEqual([]);
    expect(lacks.manual[0]?.reason).toBe(
      'Facebook does not offer carousels; choose another format for it.',
    );

    await manager
      .patch(`/api/v1/social/library/contents/${c.id}`)
      .send({ version: carousel.version, postType: 'reel' })
      .expect(200);
    expect((await preview(c.id)).manual[0]?.reason).toBe('Facebook Reels: Add a video.');

    await manager
      .post('/api/v1/social/library/contents')
      .send({ title: 'Bad type', postType: 'hologram' })
      .expect(400);
  });

  it('previews a photo at the size of the chosen format', async () => {
    const c = await newContent('Story size', 'Tall.');
    const v = (await add(c.id, JPEG, 'tall.jpg').expect(201)).body as SocialContentView;
    const fileId = v.media[0]?.id ?? '';
    const story = await manager
      .get(`/api/v1/social/library/media/${fileId}/preview/instagram?type=story`)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (b: Buffer) => chunks.push(b));
        res.on('end', () => {
          done(null, Buffer.concat(chunks));
        });
      })
      .expect(200);
    expect(jpegSize(story.body as Buffer)).toEqual([1080, 1920]);
  });
});

describe('company isolation', () => {
  it('never shows another company’s content', async () => {
    const other = await db.organization.create({ data: { name: 'Other social co' } });
    const foreign = await db.socialContent.create({
      data: { organizationId: other.id, title: 'Secret plan', caption: '', hashtags: '' },
    });
    await manager.get(`/api/v1/social/library/contents/${foreign.id}`).expect(404);
    await manager.post(`/api/v1/social/library/contents/${foreign.id}/duplicate`).expect(404);
    const list = (await manager.get('/api/v1/social/library/contents').expect(200))
      .body as SocialContentView[];
    expect(list.some((x) => x.id === foreign.id)).toBe(false);
  });
});
