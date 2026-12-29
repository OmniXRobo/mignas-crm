import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import {
  createPrismaClient,
  encryptField,
  hashPassword,
  parseKeyring,
  type PrismaClient,
} from '@flydesk/db';
import { routeLead } from '@flydesk/inbox';
import {
  AI_KEY_CONTEXT,
  aiScores,
  encryptCredentials,
  libraryGroups,
  sweepProtection,
  sweepPublish,
  sweepSchedules,
} from '@flydesk/social';
import {
  emptyFacts,
  type GroupBulkResult,
  type GroupDashboardView,
  type GroupIdentityView,
  type GroupPerformanceView,
  type GroupRecommendResult,
  type GroupView,
  type HoldView,
  type ManualTaskView,
  type SocialContentView,
  type SocialLibraryOptions,
  type SocialScheduleView,
} from '@flydesk/shared';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * Facebook and LinkedIn group automation over real HTTP (ADR 0054): the group library with
 * duplicate detection and bulk import, relevance recommendations, limits that must be set before
 * the CRM picks groups, paced assisted tasks with reference codes, revalidation on each run,
 * moderator rejections and warnings that pause publishing, account protection on automatic
 * posts, lead attribution, the dashboard and results, and company isolation.
 */
const PASSWORD = 'a long enough password 1';
const PAGE = '777000999333';
const PAGE_TOKEN = 'EAAG-groups-page-token-00000000000';

let app: INestApplication;
let db: PrismaClient;
let graph: Server;
let graphUrl = '';
let manager: Agent;
let viewer: Agent;
let orgId = '';
let accountId = '';
let graphCalls = 0;
/** Calls for this file's spam post only: other test files can share the database and the sweep. */
let spamCalls = 0;

function startGraph(): Promise<string> {
  graph = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      graphCalls++;
      const msg = JSON.parse(body || '{}') as { message?: string };
      if (msg.message?.includes('SPAM')) spamCalls++;
      res.writeHead(msg.message?.includes('SPAM') ? 400 : 200, {
        'content-type': 'application/json',
      });
      res.end(
        JSON.stringify(
          msg.message?.includes('SPAM')
            ? { error: { message: 'The action attempted has been deemed abusive', code: 368 } }
            : { id: `${PAGE}_${String(graphCalls)}` },
        ),
      );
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

const keyring = () => parseKeyring(`1:${inject('encryptionKey')}`, 1);
const deps = (fetcher?: typeof fetch) => ({
  prisma: db,
  keyring: keyring(),
  store: null,
  graphBase: graphUrl,
  graphVersion: 'v25.0',
  linkedinVersion: '202605',
  publicApiUrl: null,
  ...(fetcher ? { fetch: fetcher } : {}),
});

const LIMITS = {
  maxPer24h: 5,
  maxPerCampaign: 20,
  maxPerBatch: 2,
  minIntervalMinutes: 15,
  batchGapMinutes: 120,
  minDaysPerGroup: 3,
  duplicateWindowDays: 30,
};

async function addGroup(body: Record<string, unknown>): Promise<GroupView> {
  return (await manager.post('/api/v1/social/group-library').send(body).expect(201))
    .body as GroupView;
}

async function lpgContent(title = 'LPG plant for sale'): Promise<SocialContentView> {
  return (
    await manager
      .post('/api/v1/social/library/contents')
      .send({
        title,
        caption: 'Licensed LPG bottling plant in the UAE, ready for an industrial investor.',
        hashtags: '#oilandgas #industrial',
        whatsappUrl: 'https://wa.me/971500000000',
        category: 'Oil and gas',
        products: 'LPG plant, industrial investment',
        audience: 'Industrial investors',
        targetCountries: ['AE'],
        languages: ['en'],
        status: 'ready',
      })
      .expect(201)
  ).body as SocialContentView;
}

const groups: Record<string, GroupView> = {};

beforeAll(async () => {
  graphUrl = await startGraph();
  applyTestEnv({ META_GRAPH_BASE_URL: graphUrl, WEBHOOK_BASE_URL: undefined });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  manager = await staff('sg.manager@demo.test', 'social_manager');
  viewer = await staff('sg.viewer@demo.test', 'staff');
  orgId = (await db.organization.findFirstOrThrow({ orderBy: { createdAt: 'asc' } })).id;
  // No AI for the HTTP tests: relevance falls back to keyword matching.
  await db.appSetting.deleteMany({ where: { organizationId: orgId, key: 'social.ai' } });
  // Group posts other test files left in this company would count against the limits here.
  await db.socialManualTask.updateMany({
    where: { organizationId: orgId, kind: { in: ['facebook_group', 'linkedin_group'] } },
    data: { status: 'skipped' },
  });
  accountId = (
    await db.socialAccount.create({
      data: {
        organizationId: orgId,
        platform: 'facebook',
        externalId: PAGE,
        name: 'Groups test page',
        credentialsEnc: encryptCredentials(keyring(), { accessToken: PAGE_TOKEN }),
        subscribedAt: new Date(),
      },
    })
  ).id;
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
  await new Promise((r) => graph.close(r));
});

describe('group library', () => {
  it('lets only social managers keep it, and refuses the same group twice', async () => {
    await viewer.get('/api/v1/social/group-library').expect(403);
    groups.oil = await addGroup({
      kind: 'facebook_group',
      name: 'Oil and Gas Business UAE',
      url: 'https://www.facebook.com/groups/oilgasuae',
      categories: ['Oil and gas', 'Industrial investment'],
      countries: ['AE'],
      languages: ['en'],
      audience: 'Industrial investors',
      promotion: 'allowed',
      membership: 'member',
      permission: 'can_post',
      activity: 'high',
    });
    const dup = await manager
      .post('/api/v1/social/group-library')
      .send({
        kind: 'facebook_group',
        name: 'Same group again',
        url: 'https://m.facebook.com/groups/OilGasUAE/?ref=share',
      })
      .expect(409);
    expect(JSON.stringify(dup.body)).toContain('Oil and Gas Business UAE');
    await manager
      .post('/api/v1/social/group-library')
      .send({
        kind: 'linkedin_group',
        name: 'Wrong platform',
        url: 'https://www.facebook.com/groups/other',
      })
      .expect(400);
  });

  it('imports many addresses, reporting duplicates and lines that are not groups', async () => {
    const r = (
      await manager
        .post('/api/v1/social/group-library/import')
        .send({
          text: [
            'https://www.facebook.com/groups/industrialinvestors, Industrial Investors GCC',
            'https://www.facebook.com/groups/dubainannyjobs, Dubai Nanny Jobs',
            'https://www.linkedin.com/groups/8765432, Petroleum Traders',
            'https://www.facebook.com/groups/oilgasuae',
            'https://www.facebook.com/groups/dubainannyjobs',
            'hello world',
          ].join('\n'),
          categorize: true,
        })
        .expect(200)
    ).body as GroupBulkResult;
    expect(r.added).toBe(3);
    expect(r.duplicates).toHaveLength(2);
    expect(r.invalid).toEqual([expect.objectContaining({ line: 6 })]);
    expect(r.aiNote).toContain('AI is not set up');
    const list = (await manager.get('/api/v1/social/group-library').expect(200))
      .body as GroupView[];
    for (const g of list) groups[g.name] = g;
    expect(groups['Petroleum Traders']?.kind).toBe('linkedin_group');
  });

  it('fills in the imported groups and blacklists one', async () => {
    const inv = groups['Industrial Investors GCC'];
    const nanny = groups['Dubai Nanny Jobs'];
    await manager
      .put(`/api/v1/social/group-library/${inv?.id ?? ''}`)
      .send({
        kind: 'facebook_group',
        name: 'Industrial Investors GCC',
        url: inv?.url,
        categories: ['Industrial investment', 'Business acquisition'],
        countries: ['GCC'],
        languages: ['en'],
        audience: 'Investors and entrepreneurs',
        promotion: 'limited',
        membership: 'member',
        permission: 'needs_approval',
      })
      .expect(200);
    await manager
      .put(`/api/v1/social/group-library/${nanny?.id ?? ''}`)
      .send({
        kind: 'facebook_group',
        name: 'Dubai Nanny Jobs',
        url: nanny?.url,
        categories: ['Domestic jobs'],
        countries: ['AE'],
        promotion: 'prohibited',
      })
      .expect(200);
    const r = (
      await manager
        .post('/api/v1/social/group-library/bulk')
        .send({ ids: [groups['Petroleum Traders']?.id], action: 'blacklist', reason: 'Spammy' })
        .expect(200)
    ).body as { changed: number };
    expect(r.changed).toBe(1);
    const black = (await manager.get('/api/v1/social/group-library?status=blacklisted').expect(200))
      .body as GroupView[];
    expect(black.map((g) => g.name)).toEqual(['Petroleum Traders']);
  });
});

describe('recommendations', () => {
  it('ranks relevant groups first and leaves out the ones that cannot take the post', async () => {
    const c = await lpgContent();
    const r = (
      await manager
        .post('/api/v1/social/group-library/recommend')
        .send({ contentId: c.id, options: { mode: 'ai' } })
        .expect(200)
    ).body as GroupRecommendResult;
    expect(r.aiUsed).toBe(false);
    const by = new Map(r.groups.map((g) => [g.name, g]));
    expect(r.groups[0]?.name).toBe('Oil and Gas Business UAE');
    expect(by.get('Oil and Gas Business UAE')).toMatchObject({ eligible: true, recommended: true });
    expect(by.get('Oil and Gas Business UAE')?.score).toBeGreaterThanOrEqual(r.minScore);
    expect(by.get('Industrial Investors GCC')?.notes.join(' ')).toContain('moderators');
    expect(by.get('Dubai Nanny Jobs')).toMatchObject({ eligible: false, recommended: false });
    expect(by.get('Dubai Nanny Jobs')?.exclusion).toContain('promotional');
    expect(by.get('Petroleum Traders')?.exclusion).toContain('Blacklisted');
    const fbOnly = (
      await manager
        .post('/api/v1/social/group-library/recommend')
        .send({ contentId: c.id, options: { includeFacebook: false } })
        .expect(200)
    ).body as GroupRecommendResult;
    expect(fbOnly.groups.find((g) => g.kind === 'facebook_group')?.eligible).toBe(false);
  });

  it('uses the AI for topic and audience when it is set up, and keeps its scores', async () => {
    const c = await lpgContent('LPG plant (AI)');
    await db.appSetting.create({
      data: {
        organizationId: orgId,
        key: 'social.ai',
        value: {
          textProvider: 'anthropic',
          textModel: 'claude-sonnet-5-5',
          anthropicKeyEnc: Buffer.from(
            encryptField(keyring(), 'sk-ant-test', AI_KEY_CONTEXT('anthropic')),
          ).toString('base64'),
        },
      },
    });
    let calls = 0;
    const fakeAi = ((_url: string | URL | Request, init?: RequestInit) => {
      calls++;
      const sent = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        messages: { content: string }[];
      };
      const text = sent.messages[0]?.content ?? '';
      const ids = [...text.matchAll(/^(g\d+): "([^"]+)"/gm)].map((m) => ({
        id: m[1],
        oil: (m[2] ?? '').includes('Oil'),
      }));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  scores: ids.map((g) => ({
                    id: g.id,
                    category: g.oil ? 95 : 10,
                    audience: g.oil ? 90 : 10,
                    conflict: false,
                    reason: g.oil ? 'Oil and gas investors' : 'Different industry',
                  })),
                }),
              },
            ],
          }),
          { status: 200 },
        ),
      );
    }) as typeof fetch;
    try {
      const content = await db.socialContent.findUniqueOrThrow({
        where: { id: c.id },
        include: { media: true },
      });
      const lib = await libraryGroups(db, orgId);
      const first = await aiScores(deps(fakeAi), content, lib, { allowCalls: true });
      expect(first.used).toBe(true);
      expect(first.scores.get(groups.oil?.id ?? '')).toMatchObject({ category: 95 });
      const again = await aiScores(deps(fakeAi), content, lib, { allowCalls: true });
      expect(again.scores.size).toBe(lib.length);
      expect(calls).toBe(1);
    } finally {
      await db.appSetting.deleteMany({ where: { organizationId: orgId, key: 'social.ai' } });
    }
  });
});

describe('paced, assisted group publishing', () => {
  let content: SocialContentView;
  let s: SocialScheduleView;

  it('refuses to let the CRM choose groups until the limits are set', async () => {
    content = await lpgContent('LPG campaign');
    const o = (await manager.get('/api/v1/social/library/options').expect(200))
      .body as SocialLibraryOptions;
    expect(o.protection.groupLimits).toBeNull();
    expect(o.destinations.some((d) => d.kind === 'facebook_group')).toBe(false);
    expect(o.groupCount.facebook_group).toBeGreaterThanOrEqual(3);
    await manager
      .post('/api/v1/social/library/schedules')
      .send({
        contentId: content.id,
        kind: 'now',
        destinationIds: [groups.oil?.id],
        groupOptions: { mode: 'ai' },
      })
      .expect(400);
    await manager
      .put('/api/v1/social/group-library/settings')
      .send({ groupLimits: { ...LIMITS, batchGapMinutes: 10 } })
      .expect(400);
    await viewer
      .put('/api/v1/social/group-library/settings')
      .send({ groupLimits: LIMITS })
      .expect(403);
    await manager
      .put('/api/v1/social/group-library/settings')
      .send({ groupLimits: LIMITS, minRelevance: 40 })
      .expect(204);
  });

  it('previews and then makes paced tasks with reference codes, leaving out ineligible groups', async () => {
    const extra = await Promise.all(
      [1, 2, 3].map((n) =>
        addGroup({
          kind: 'facebook_group',
          name: `Oil and gas traders ${String(n)}`,
          url: `https://www.facebook.com/groups/oiltraders${String(n)}`,
          categories: ['Oil and gas'],
          countries: ['AE'],
          languages: ['en'],
          promotion: 'allowed',
          membership: 'member',
          permission: 'can_post',
        }),
      ),
    );
    const destinationIds = [
      groups.oil?.id,
      groups['Industrial Investors GCC']?.id,
      groups['Dubai Nanny Jobs']?.id,
      ...extra.map((g) => g.id),
    ];
    const body = {
      contentId: content.id,
      kind: 'now',
      destinationIds,
      groupOptions: { mode: 'eligible', maxPerBatch: 2 },
    };
    const preview = (
      await manager.post('/api/v1/social/library/schedules/preview').send(body).expect(200)
    ).body as {
      groups: { configured: boolean; planned: { dueAt: string }[]; dropped: { name: string }[] };
    };
    expect(preview.groups.configured).toBe(true);
    expect(preview.groups.planned).toHaveLength(5);
    expect(preview.groups.dropped.map((d) => d.name)).toEqual(['Dubai Nanny Jobs']);
    s = (await manager.post('/api/v1/social/library/schedules').send(body).expect(201))
      .body as SocialScheduleView;
    expect(s.groupOptions?.mode).toBe('eligible');
    expect((await sweepSchedules(deps())).runs).toBe(1);
    const tasks = (
      (await manager.get('/api/v1/social/library/tasks?status=all').expect(200))
        .body as ManualTaskView[]
    ).filter((t) => t.contentId === content.id);
    const pending = tasks.filter((t) => t.status === 'pending');
    expect(pending).toHaveLength(5);
    expect(tasks.find((t) => t.destinationName === 'Dubai Nanny Jobs')).toMatchObject({
      status: 'skipped',
      note: expect.stringContaining('promotional') as string,
    });
    // Two per batch, 15 minutes apart, then a 120-minute pause.
    const due = pending.map((t) => new Date(t.dueAt).getTime()).sort((a, b) => a - b);
    expect((due[1] ?? 0) - (due[0] ?? 0)).toBe(15 * 60_000);
    expect((due[2] ?? 0) - (due[1] ?? 0)).toBe(120 * 60_000);
    for (const t of pending) {
      expect(t.refCode).toMatch(/^SG-[A-Z2-9]{6}$/);
      expect(t.caption).toContain(`Ref+${t.refCode ?? ''}`);
      expect(t.score).toBeGreaterThan(0);
    }
  });

  it('attributes a lead that quotes a post’s reference code', async () => {
    const task = (
      (await manager.get('/api/v1/social/library/tasks').expect(200)).body as ManualTaskView[]
    ).find((t) => t.contentId === content.id && t.destinationName === 'Oil and Gas Business UAE');
    await manager
      .patch(`/api/v1/social/library/tasks/${task?.id ?? ''}`)
      .send({ status: 'done', postedUrl: 'https://www.facebook.com/groups/oilgasuae/posts/1' })
      .expect(204);
    await db.$transaction((tx) =>
      routeLead(tx, {
        organizationId: orgId,
        source: 'website',
        sourceRef: 'sg-lead-1',
        facts: {
          ...emptyFacts('website'),
          message: `Is the plant still available? (Ref ${task?.refCode ?? ''})`,
        },
        contactId: null,
        conversationId: null,
        channelAccountId: null,
        currentOwnerId: null,
        alwaysRecord: true,
      }),
    );
    const intake = await db.leadIntake.findFirstOrThrow({ where: { sourceRef: 'sg-lead-1' } });
    expect(intake.facts).toMatchObject({ utmSource: 'facebook_group', utmMedium: 'social_group' });
    const perf = (await manager.get('/api/v1/social/group-library/performance').expect(200))
      .body as GroupPerformanceView;
    expect(perf.groups.find((g) => g.name === 'Oil and Gas Business UAE')).toMatchObject({
      published: 1,
      leads: 1,
      conversion: 100,
    });
    expect(perf.categories[0]).toMatchObject({ category: 'Oil and gas', leads: 1 });
  });

  it('pauses a group when moderators reject the post, and its later runs skip it', async () => {
    const t = (
      (await manager.get('/api/v1/social/library/tasks').expect(200)).body as ManualTaskView[]
    ).find((x) => x.contentId === content.id && x.destinationName === 'Oil and gas traders 1');
    await manager
      .patch(`/api/v1/social/library/tasks/${t?.id ?? ''}`)
      .send({ status: 'rejected', note: 'Declined by admins' })
      .expect(204);
    const list = (await manager.get('/api/v1/social/group-library').expect(200))
      .body as GroupView[];
    expect(list.find((g) => g.name === 'Oil and gas traders 1')?.held).toBe(true);
    const c2 = await lpgContent('LPG second post');
    await manager
      .post('/api/v1/social/library/schedules')
      .send({ contentId: c2.id, kind: 'now', destinationIds: [t?.destinationId] })
      .expect(201);
    await sweepSchedules(deps());
    const tasks = (
      (await manager.get('/api/v1/social/library/tasks?status=all').expect(200))
        .body as ManualTaskView[]
    ).filter((x) => x.contentId === c2.id);
    expect(tasks).toEqual([
      expect.objectContaining({
        status: 'skipped',
        note: expect.stringContaining('paused') as string,
      }),
    ]);
  });

  it('pauses all Facebook groups on a reported warning until someone confirms and resumes', async () => {
    const t = (
      (await manager.get('/api/v1/social/library/tasks').expect(200)).body as ManualTaskView[]
    ).find((x) => x.contentId === content.id && x.status === 'pending');
    await manager
      .patch(`/api/v1/social/library/tasks/${t?.id ?? ''}`)
      .send({ status: 'skipped', problem: 'warning' })
      .expect(204);
    const pendingLeft = (
      (await manager.get('/api/v1/social/library/tasks').expect(200)).body as ManualTaskView[]
    ).filter((x) => x.contentId === content.id);
    expect(pendingLeft).toHaveLength(0);
    const holds = (await manager.get('/api/v1/social/group-library/holds').expect(200))
      .body as HoldView[];
    const platform = holds.find((h) => h.scope === 'platform');
    expect(platform).toMatchObject({ kind: 'warning', target: 'Facebook groups' });
    const dash = (await manager.get('/api/v1/social/group-library/dashboard').expect(200))
      .body as GroupDashboardView;
    expect(dash.configured).toBe(true);
    expect(dash.tasks.held).toBeGreaterThanOrEqual(2);
    expect(dash.holds.length).toBeGreaterThanOrEqual(2);
    expect(dash.campaigns.some((c) => c.scheduleId === s.id)).toBe(false);
    await manager
      .post(`/api/v1/social/group-library/holds/${platform?.id ?? ''}/resolve`)
      .send({ note: 'Checked the account' })
      .expect(400);
    await viewer
      .post(`/api/v1/social/group-library/holds/${platform?.id ?? ''}/resolve`)
      .send({ note: 'Checked the account', confirmed: true })
      .expect(403);
    await manager
      .post(`/api/v1/social/group-library/holds/${platform?.id ?? ''}/resolve`)
      .send({ note: 'Checked the account', confirmed: true })
      .expect(204);
    const after = (
      (await manager.get('/api/v1/social/library/tasks').expect(200)).body as ManualTaskView[]
    ).filter((x) => x.contentId === content.id);
    expect(after.length).toBeGreaterThanOrEqual(2);
    await manager
      .post(`/api/v1/social/group-library/holds/${platform?.id ?? ''}/resolve`)
      .send({ note: 'Again', confirmed: true })
      .expect(409);
  });
});

describe('account protection', () => {
  it('pauses an account on a spam block and stops trying until it is resumed', async () => {
    const c = (
      await manager
        .post('/api/v1/social/library/contents')
        .send({ title: 'Spammy', caption: 'SPAM looking post', status: 'ready' })
        .expect(201)
    ).body as SocialContentView;
    await manager
      .post('/api/v1/social/library/schedules')
      .send({ contentId: c.id, kind: 'now', accountIds: [accountId] })
      .expect(201);
    await sweepSchedules(deps());
    const before = spamCalls;
    await sweepPublish(deps());
    expect(spamCalls).toBe(before + 1);
    const hold = await db.socialPublishingHold.findFirstOrThrow({
      where: { accountId, resolvedAt: null },
    });
    expect(hold.kind).toBe('spam');
    const target = await db.socialPostTarget.findFirstOrThrow({
      where: { accountId, post: { contentId: c.id } },
    });
    expect(target.status).toBe('pending');
    await sweepPublish(deps(), new Date(Date.now() + 3_600_000));
    expect(spamCalls).toBe(before + 1);
    // A new run while paused is skipped with the reason.
    await manager
      .post('/api/v1/social/library/schedules')
      .send({ contentId: c.id, kind: 'now', accountIds: [accountId], allowDuplicate: true })
      .expect(201);
    await sweepSchedules(deps());
    const skipped = await db.socialPostTarget.findFirst({
      where: { accountId, status: 'skipped', error: { contains: 'paused' } },
    });
    expect(skipped).not.toBeNull();
  });

  it('pauses accounts whose sign-in expired before they post', async () => {
    const other = await db.socialAccount.create({
      data: {
        organizationId: orgId,
        platform: 'linkedin',
        externalId: 'urn:li:organization:42',
        name: 'Expired LinkedIn page',
        credentialsEnc: encryptCredentials(keyring(), { accessToken: 'x' }),
        tokenExpiresAt: new Date(Date.now() - 60_000),
      },
    });
    await sweepProtection({ prisma: db });
    await sweepProtection({ prisma: db });
    const held = await db.socialPublishingHold.findMany({ where: { accountId: other.id } });
    expect(held.map((x) => x.kind)).toEqual(['token_expired']);
    const h = held[0] ?? { id: '' };
    await manager
      .post(`/api/v1/social/group-library/holds/${h.id}/resolve`)
      .send({ note: 'Looked', confirmed: true })
      .expect(409);
  });
});

describe('posting accounts, imports and per-account limits (ADR 0058)', () => {
  const ids: Record<string, GroupIdentityView> = {};
  /** "LPG investors a": joined by both the profile and the Page. */
  let shared = '';
  const oilGroup = (n: string) => ({
    kind: 'facebook_group',
    name: `LPG investors ${n}`,
    url: `https://www.facebook.com/groups/lpginvestors${n}`,
    categories: ['Oil and gas'],
    countries: ['AE'],
    languages: ['en'],
    promotion: 'allowed',
    membership: 'member',
    permission: 'can_post',
  });
  type Preview = {
    groups: {
      planned: { destinationId: string; dueAt: string; identityName: string | null }[];
    };
  };

  it('keeps Facebook Page, Facebook profile and LinkedIn profile accounts, managers only', async () => {
    const make = async (body: Record<string, unknown>) =>
      (await manager.post('/api/v1/social/group-library/identities').send(body).expect(201))
        .body as GroupIdentityView;
    await viewer
      .post('/api/v1/social/group-library/identities')
      .send({ kind: 'facebook_profile', name: 'Sales profile' })
      .expect(403);
    // Only a Facebook Page source links to a connected Page, and only one of this company's.
    await manager
      .post('/api/v1/social/group-library/identities')
      .send({ kind: 'facebook_profile', name: 'X', accountId })
      .expect(400);
    await manager
      .post('/api/v1/social/group-library/identities')
      .send({ kind: 'facebook_page', name: 'X', accountId: '019b0000-0000-7000-8000-000000000000' })
      .expect(400);
    ids.profile = await make({ kind: 'facebook_profile', name: 'Sales profile' });
    ids.page = await make({ kind: 'facebook_page', name: 'Company Page', accountId });
    ids.linkedin = await make({
      kind: 'linkedin_profile',
      name: 'Founder on LinkedIn',
      profileUrl: 'https://www.linkedin.com/in/someone',
    });
    expect(ids.page.accountName).toBe('Groups test page');
    expect(ids.profile).toMatchObject({ groups: 0, lastSyncAt: null, postedLast24h: 0 });
  });

  it('imports an account’s groups from an export, linking groups another account already joined', async () => {
    await addGroup(oilGroup('a'));
    const r = (
      await manager
        .post('/api/v1/social/group-library/import')
        .send({
          identityId: ids.profile?.id,
          text: [
            'https://www.facebook.com/groups/lpginvestorsa, LPG investors a',
            'https://www.facebook.com/groups/lpginvestorsb, LPG investors b',
            'https://www.linkedin.com/groups/12345',
          ].join('\n'),
        })
        .expect(200)
    ).body as GroupBulkResult;
    expect(r).toMatchObject({ added: 1, linked: 1 });
    expect(r.invalid).toHaveLength(1);
    // The Page joined group a too: it is linked, not added twice.
    const again = (
      await manager
        .post('/api/v1/social/group-library/import')
        .send({ identityId: ids.page?.id, text: 'https://www.facebook.com/groups/lpginvestorsa' })
        .expect(200)
    ).body as GroupBulkResult;
    expect(again).toMatchObject({ added: 0, linked: 1 });
    const mine = (
      await manager
        .get(`/api/v1/social/group-library?identityId=${ids.profile?.id ?? ''}`)
        .expect(200)
    ).body as GroupView[];
    expect(mine.map((g) => g.name).sort()).toEqual(['LPG investors a', 'LPG investors b']);
    const a = mine.find((g) => g.name === 'LPG investors a');
    expect(a?.identityIds).toHaveLength(2);
    shared = a?.id ?? '';
    const list = (await manager.get('/api/v1/social/group-library/identities').expect(200))
      .body as GroupIdentityView[];
    expect(list.find((i) => i.id === ids.profile?.id)).toMatchObject({
      groups: 2,
      lastSyncCount: 2,
    });
    expect(list.find((i) => i.id === ids.profile?.id)?.lastSyncAt).not.toBeNull();
    // A LinkedIn profile cannot be linked to a Facebook group.
    await manager
      .put(`/api/v1/social/group-library/${a?.id ?? ''}`)
      .send({ ...oilGroup('a'), identityIds: [ids.linkedin?.id] })
      .expect(400);
  });

  it('counts the 24-hour limit per posting account, and only while it is enforced', async () => {
    const content = await lpgContent('LPG per-account limits');
    const b = await addGroup({ ...oilGroup('c'), identityIds: [ids.profile?.id] });
    const c = await addGroup({ ...oilGroup('d'), identityIds: [ids.profile?.id] });
    const d = await addGroup({ ...oilGroup('e'), identityIds: [ids.page?.id] });
    await manager
      .put('/api/v1/social/group-library/settings')
      .send({ groupLimits: { ...LIMITS, maxPer24h: 1, maxPerBatch: 1 }, minRelevance: 40 })
      .expect(204);
    const preview = async (destinationIds: string[]) =>
      (
        (
          await manager
            .post('/api/v1/social/library/schedules/preview')
            .send({
              contentId: content.id,
              kind: 'now',
              destinationIds,
              groupOptions: { mode: 'eligible' },
            })
            .expect(200)
        ).body as Preview
      ).groups.planned;
    // Two groups joined by the same profile: the second waits a day.
    const same = await preview([b.id, c.id]);
    expect(same).toHaveLength(2);
    const [t0, t1] = same.map((p) => new Date(p.dueAt).getTime()).sort((x, y) => x - y);
    expect((t1 ?? 0) - (t0 ?? 0)).toBeGreaterThanOrEqual(86_400_000);
    expect(same[0]?.identityName).toBe('Sales profile');
    // The Page has its own counter: its group goes out at once alongside the profile's.
    const two = await preview([b.id, d.id]);
    const times = two.map((p) => new Date(p.dueAt).getTime());
    expect(Math.abs((times[0] ?? 0) - (times[1] ?? 0))).toBeLessThan(60_000);
    expect(two.map((p) => p.identityName).sort()).toEqual(['Company Page', 'Sales profile']);
    // "Enforce Daily Group Posting Limit" off: only the gap and batch pause still apply.
    await manager
      .put('/api/v1/social/group-library/settings')
      .send({
        groupLimits: { ...LIMITS, maxPer24h: 1, maxPerBatch: 1 },
        minRelevance: 40,
        enforceDailyLimit: false,
      })
      .expect(204);
    const free = await preview([b.id, c.id]);
    const [f0, f1] = free.map((p) => new Date(p.dueAt).getTime()).sort((x, y) => x - y);
    expect((f1 ?? 0) - (f0 ?? 0)).toBe(120 * 60_000);
    await manager
      .put('/api/v1/social/group-library/settings')
      .send({ groupLimits: { ...LIMITS, maxPer24h: 1, maxPerBatch: 1 }, minRelevance: 40 })
      .expect(204);
    // A group joined by two accounts gets one post, by one account.
    const s = (
      await manager
        .post('/api/v1/social/library/schedules')
        .send({
          contentId: content.id,
          kind: 'now',
          destinationIds: [shared, b.id],
          groupOptions: { mode: 'eligible' },
        })
        .expect(201)
    ).body as SocialScheduleView;
    expect(s.id).toBeTruthy();
    await sweepSchedules(deps());
    const tasks = (
      (await manager.get('/api/v1/social/library/tasks?status=all').expect(200))
        .body as ManualTaskView[]
    ).filter((t) => t.contentId === content.id);
    expect(tasks.filter((t) => t.destinationName === 'LPG investors a')).toHaveLength(1);
    expect(tasks.every((t) => t.identityName === 'Sales profile')).toBe(true);
    const dash = (await manager.get('/api/v1/social/group-library/dashboard').expect(200))
      .body as GroupDashboardView;
    expect(dash.enforceDailyLimit).toBe(true);
    const profile = dash.sources.find((x) => x.identityId === ids.profile?.id);
    expect(profile).toMatchObject({ limit: 1, groups: 4 });
    expect((profile?.plannedNext24h ?? 0) + (profile?.usedLast24h ?? 0)).toBeGreaterThanOrEqual(1);
    expect(new Date(profile?.nextAvailableAt ?? 0).getTime()).toBeGreaterThan(Date.now());
    expect(dash.sourceTotals.facebook_profile).toMatchObject({ accounts: 1, groups: 4 });
    expect(dash.byCategory.find((x) => x.category === 'Oil and gas')?.groups).toBeGreaterThan(0);
  });

  it('moves a waiting task to another time only within the account’s limits', async () => {
    const tasks = (
      (await manager.get('/api/v1/social/library/tasks?status=pending').expect(200))
        .body as ManualTaskView[]
    ).filter((t) => t.identityName === 'Sales profile');
    expect(tasks.length).toBeGreaterThanOrEqual(2);
    const [first, second] = [...tasks].sort((x, y) => x.dueAt.localeCompare(y.dueAt));
    if (!first || !second) throw new Error('expected two tasks');
    const url = (id: string) => `/api/v1/social/library/tasks/${id}/reschedule`;
    await viewer
      .post(url(first.id))
      .send({ dueAt: new Date(Date.now() + 3_600_000).toISOString() })
      .expect(403);
    await manager
      .post(url(first.id))
      .send({ dueAt: new Date(Date.now() - 3_600_000).toISOString() })
      .expect(400);
    // Onto the other task's time: one post per 24 hours on this account, so it is refused.
    const clash = await manager.post(url(second.id)).send({ dueAt: first.dueAt }).expect(409);
    expect(JSON.stringify(clash.body)).toContain('next time that fits');
    const later = new Date(new Date(second.dueAt).getTime() + 3 * 86_400_000).toISOString();
    const ok = await manager.post(url(second.id)).send({ dueAt: later }).expect(200);
    expect(ok.body).toEqual({ dueAt: later });
    await manager
      .patch(`/api/v1/social/library/tasks/${first.id}`)
      .send({ status: 'skipped' })
      .expect(204);
    await manager.post(url(first.id)).send({ dueAt: later }).expect(409);
  });

  it('removes an account and leaves its groups in the library, unlinked', async () => {
    await viewer
      .delete(`/api/v1/social/group-library/identities/${ids.linkedin?.id ?? ''}`)
      .expect(403);
    await manager
      .delete(`/api/v1/social/group-library/identities/${ids.page?.id ?? ''}`)
      .expect(204);
    const g = (await manager.get('/api/v1/social/group-library').expect(200)).body as GroupView[];
    expect(g.find((x) => x.id === shared)?.identityIds).toEqual([ids.profile?.id]);
    const none = (await manager.get('/api/v1/social/group-library?identityId=none').expect(200))
      .body as GroupView[];
    expect(none.some((x) => x.name === 'LPG investors e')).toBe(true);
    const list = (await manager.get('/api/v1/social/group-library/identities').expect(200))
      .body as GroupIdentityView[];
    expect(list.some((i) => i.id === ids.page?.id)).toBe(false);
    // Another company's account cannot be seen, changed or imported into.
    const other = await db.organization.create({ data: { name: 'Other identities co' } });
    const foreign = await db.socialGroupIdentity.create({
      data: { organizationId: other.id, kind: 'facebook_profile', name: 'Theirs' },
    });
    await manager
      .put(`/api/v1/social/group-library/identities/${foreign.id}`)
      .send({ kind: 'facebook_profile', name: 'Mine now' })
      .expect(404);
    await manager
      .post('/api/v1/social/group-library/import')
      .send({ identityId: foreign.id, text: 'https://www.facebook.com/groups/lpginvestorsz' })
      .expect(404);
    await manager
      .post('/api/v1/social/group-library')
      .send({ ...oilGroup('z'), identityIds: [foreign.id] })
      .expect(400);
  });
});

describe('groups known by name only (ADR 0061)', () => {
  it('keeps name-only groups from an export and gives them their address on refresh', async () => {
    const n = String(Date.now()).slice(-9);
    const first = (
      await manager
        .post('/api/v1/social/group-library/import')
        .send({
          text: [
            `https://www.facebook.com/search/groups/?q=${encodeURIComponent(`Dubai traders ${n}`)}, Dubai traders ${n}`,
            `https://www.facebook.com/search/groups/?q=${encodeURIComponent(`Gold buyers ${n}`)}, Gold buyers ${n}`,
          ].join('\n'),
        })
        .expect(200)
    ).body as GroupBulkResult;
    expect(first).toMatchObject({ added: 2, updated: 0 });
    // A newer export has one of them with its real address: it is upgraded, not added again,
    // and importing the same names again adds nothing.
    const refresh = (
      await manager
        .post('/api/v1/social/group-library/import')
        .send({
          text: [
            `https://www.facebook.com/groups/55${n}, Dubai Traders ${n}`,
            `https://www.facebook.com/search/groups/?q=${encodeURIComponent(`Gold buyers ${n}`)}, Gold buyers ${n}`,
          ].join('\n'),
        })
        .expect(200)
    ).body as GroupBulkResult;
    expect(refresh).toMatchObject({ added: 0, updated: 1 });
    expect(refresh.duplicates).toHaveLength(1);
    const list = (await manager.get(`/api/v1/social/group-library?q=${n}`).expect(200))
      .body as GroupView[];
    expect(list).toHaveLength(2);
    expect(list.find((g) => g.name.startsWith('Dubai'))?.url).toBe(
      `https://www.facebook.com/groups/55${n}`,
    );
    expect(list.find((g) => g.name.startsWith('Gold'))?.url).toContain('/search/groups/');
  });
});

describe('company isolation', () => {
  it('never shows or changes another company’s groups', async () => {
    const other = await db.organization.create({ data: { name: 'Other groups co' } });
    const foreign = await db.socialDestination.create({
      data: {
        organizationId: other.id,
        kind: 'facebook_group',
        name: 'Their group',
        url: 'https://www.facebook.com/groups/oilgasuae',
        urlKey: 'fb:oilgasuae',
      },
    });
    const list = (await manager.get('/api/v1/social/group-library').expect(200))
      .body as GroupView[];
    expect(list.some((g) => g.id === foreign.id)).toBe(false);
    await manager
      .put(`/api/v1/social/group-library/${foreign.id}`)
      .send({ kind: 'facebook_group', name: 'Mine now', url: foreign.url })
      .expect(404);
    await manager.delete(`/api/v1/social/group-library/${foreign.id}`).expect(404);
  });
});
