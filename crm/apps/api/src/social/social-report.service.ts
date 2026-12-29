import { Injectable } from '@nestjs/common';
import type { Prisma } from '@flydesk/db';
import {
  DEFAULT_SOCIAL_TIME_ZONE,
  type MetricReason,
  platformOfLead,
  platformOfPlace,
  POST_METRICS,
  type PostFigure,
  type PostMetric,
  REPORT_METRICS,
  REPORT_PLATFORM_LABEL,
  REPORT_PLATFORMS,
  type ReportPlatform,
  type ReportPostStatus,
  scopeFilter,
  type SocialReportFigure,
  type SocialReportFigures,
  type SocialReportMetric,
  type SocialReportPoint,
  type SocialReportPost,
  type SocialReportPostsQuery,
  type SocialReportPostsView,
  type SocialReportQuery,
  type SocialReportRow,
  type SocialReportView,
  supportsMetric,
} from '@flydesk/shared';
import { loadRoutingSettings } from '@flydesk/inbox';
import { isLinkedInProfile, loadPublishingSettings, storedReasons } from '@flydesk/social';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { zonedDay, zonedMidnight } from '../common/zoned.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { reportCsv } from './social-report.csv.js';
import { reportPdf } from './social-report.pdf.js';

type Row = ReportPlatform | 'other';
type Part = Pick<SocialReportFigure, 'value' | 'reason' | 'partial'>;
type Parts = Record<SocialReportMetric, Part>;

const DAY_MS = 86_400_000;
/** How far back a followers count may be taken from for a period's last day. */
const FOLLOWERS_BACK_DAYS = 3;
/** Longer periods are drawn by week. */
const DAILY_POINTS = 62;
const EXPORT_POSTS = 5000;

const parseDay = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return { y: y ?? 1970, m: (m ?? 1) - 1, d: d ?? 1 };
};
const utc = (s: string) => Date.parse(`${s}T00:00:00Z`);
const addDays = (s: string, n: number) => new Date(utc(s) + n * DAY_MS).toISOString().slice(0, 10);

export interface ReportDays {
  from: string;
  to: string;
  /** First instant, and first instant after the last day. */
  start: Date;
  end: Date;
}

const daysOf = (tz: string, from: string, to: string): ReportDays => {
  const a = parseDay(from);
  const b = parseDay(to);
  return {
    from,
    to,
    start: zonedMidnight(tz, a.y, a.m, a.d),
    end: zonedMidnight(tz, b.y, b.m, b.d + 1),
  };
};

export const dayIn = (tz: string, at: Date): string => {
  const d = zonedDay(tz, at);
  return new Date(Date.UTC(d.y, d.m, d.d)).toISOString().slice(0, 10);
};

/** The days a report covers and the equally long period before, in the business's time zone. */
export function socialReportDays(
  q: Pick<SocialReportQuery, 'period' | 'date' | 'from' | 'to'>,
  tz: string,
  now = new Date(),
): { current: ReportDays; previous: ReportDays; today: string } {
  const today = dayIn(tz, now);
  let from: string;
  let to: string;
  switch (q.period) {
    case 'yesterday':
      from = to = addDays(today, -1);
      break;
    case 'daily':
      from = to = q.date ?? today;
      break;
    case 'weekly': {
      const day = q.date ?? today;
      from = addDays(day, -((new Date(utc(day)).getUTCDay() + 6) % 7));
      to = addDays(from, 6);
      break;
    }
    case 'custom':
      from = q.from ?? today;
      to = q.to ?? today;
  }
  const length = Math.round((utc(to) - utc(from)) / DAY_MS) + 1;
  return {
    current: daysOf(tz, from, to),
    previous: daysOf(tz, addDays(from, -length), addDays(from, -1)),
    today,
  };
}

const none = (reason: MetricReason): Part => ({ value: null, reason, partial: false });
const exact = (value: number): Part => ({ value, reason: null, partial: false });

/** Adds figures that exist; what is missing makes the sum partial, or gives its reason. */
export function addUp(parts: Part[], empty: Part): Part {
  if (!parts.length) return empty;
  const known = parts.filter((p) => p.value !== null);
  if (!known.length) {
    const seen = new Map<MetricReason, number>();
    for (const p of parts) if (p.reason) seen.set(p.reason, (seen.get(p.reason) ?? 0) + 1);
    const [top] = [...seen].sort((a, b) => b[1] - a[1]);
    return none(top?.[0] ?? 'not_ready');
  }
  return {
    value: known.reduce((n, p) => n + (p.value ?? 0), 0),
    reason: null,
    partial: known.length < parts.length || known.some((p) => p.partial),
  };
}

function compare(now: Part, before: Part): SocialReportFigure {
  const comparable = now.value !== null && before.value !== null;
  return {
    ...now,
    previous: before.value,
    change:
      comparable && before.value
        ? Math.round((((now.value ?? 0) - before.value) / before.value) * 1000) / 10
        : null,
  };
}

const figuresOf = (now: Parts, before: Parts): SocialReportFigures =>
  Object.fromEntries(
    REPORT_METRICS.map((m) => [m, compare(now[m], before[m])]),
  ) as SocialReportFigures;

const TARGET_SELECT = {
  id: true,
  accountId: true,
  platform: true,
  status: true,
  publishedAt: true,
  metrics: true,
  post: { select: { scheduledFor: true } },
} satisfies Prisma.SocialPostTargetSelect;

type Target = Prisma.SocialPostTargetGetPayload<{ select: typeof TARGET_SELECT }>;
type MetricRow = Target['metrics'];
type Account = Awaited<ReturnType<SocialReportService['accounts']>>[number];

const viaOf = (a: Pick<Account, 'publishVia' | 'platform' | 'settings'>) => ({
  buffer: a.publishVia === 'buffer',
  profile: isLinkedInProfile(a),
});

/** One post's figure as stored: the platform's number, or why there is none. */
function postFigure(
  m: MetricRow,
  metric: PostMetric,
  account: Pick<Account, 'publishVia' | 'platform' | 'settings'> | undefined,
): PostFigure {
  if (account && !supportsMetric(account.platform, metric, viaOf(account)))
    return { value: null, reason: 'not_supported' };
  if (!m) return { value: null, reason: 'not_synced' };
  const v = m[metric];
  if (v !== null) return { value: Number(v), reason: null };
  return { value: null, reason: storedReasons(m.unavailable)[metric] ?? 'not_ready' };
}

/**
 * The social media report (ADR 0074). Counts of posts, messages and leads come from the CRM's own
 * records; views, reach, engagement and followers only from what the platforms answered (hourly,
 * packages/social/src/metrics.ts). Nothing is estimated: a missing figure is null with a reason.
 */
@Injectable()
export class SocialReportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private reader(actor: StaffActor) {
    if (!scopeFilter(actor, 'social_report.read')) throw Problem.forbidden();
  }

  private async zone(actor: StaffActor): Promise<string> {
    const s = await loadPublishingSettings(this.prisma.db, actor.organizationId);
    return s.timeZone || DEFAULT_SOCIAL_TIME_ZONE;
  }

  accounts(organizationId: string) {
    return this.prisma.db.socialAccount.findMany({
      where: { organizationId },
      select: {
        id: true,
        platform: true,
        name: true,
        enabled: true,
        settings: true,
        publishVia: true,
        metricsSyncedAt: true,
        metricsError: true,
      },
      orderBy: { name: 'asc' },
    });
  }

  private targets(organizationId: string, d: ReportDays) {
    const range = { gte: d.start, lt: d.end };
    return this.prisma.db.socialPostTarget.findMany({
      where: {
        organizationId,
        OR: [
          { status: 'published', publishedAt: range },
          { status: { in: ['failed', 'skipped'] }, post: { scheduledFor: range } },
        ],
      },
      select: TARGET_SELECT,
    });
  }

  private tasks(organizationId: string, d: ReportDays) {
    const range = { gte: d.start, lt: d.end };
    return this.prisma.db.socialManualTask.findMany({
      where: {
        organizationId,
        OR: [
          { status: 'done', doneAt: range },
          { status: 'pending', dueAt: range },
        ],
      },
      select: { kind: true, status: true, doneAt: true, dueAt: true },
    });
  }

  /** Followers on a period's last day (or up to three days before), per account. */
  private async followers(organizationId: string, lastDay: string): Promise<Map<string, number>> {
    const rows = await this.prisma.db.socialAccountMetricDaily.findMany({
      where: {
        organizationId,
        day: {
          gte: new Date(utc(addDays(lastDay, -FOLLOWERS_BACK_DAYS))),
          lte: new Date(utc(lastDay)),
        },
      },
      orderBy: { day: 'asc' },
    });
    return new Map(rows.map((r) => [r.accountId, Number(r.followers)]));
  }

  private async messages(organizationId: string, d: ReportDays): Promise<Map<string, number>> {
    const rows = await this.prisma.db.$queryRaw<{ platform: string; n: bigint }[]>`
      SELECT a.platform::text AS platform, count(*) AS n
      FROM social_messages m
      JOIN social_threads t ON t.id = m.thread_id
      JOIN social_accounts a ON a.id = t.account_id
      WHERE m.organization_id = ${organizationId}::uuid
        AND t.organization_id = ${organizationId}::uuid
        AND m.direction = 'inbound' AND t.kind = 'dm'
        AND m.sent_at >= ${d.start} AND m.sent_at < ${d.end}
      GROUP BY a.platform`;
    return new Map(rows.map((r) => [r.platform, Number(r.n)]));
  }

  private async leads(organizationId: string, d: ReportDays): Promise<Map<Row, number>> {
    const rows = await this.prisma.db.$queryRaw<
      { source: string; utm: string | null; n: bigint }[]
    >`
      SELECT source, facts->>'utmSource' AS utm, count(*) AS n
      FROM lead_intakes
      WHERE organization_id = ${organizationId}::uuid
        AND status <> 'duplicate' AND source <> 'import'
        AND created_at >= ${d.start} AND created_at < ${d.end}
      GROUP BY 1, 2`;
    const out = new Map<Row, number>();
    for (const r of rows) {
      const p = platformOfLead({ source: r.source, utmSource: r.utm });
      if (p) out.set(p, (out.get(p) ?? 0) + Number(r.n));
    }
    return out;
  }

  private async collect(organizationId: string, d: ReportDays, today: string) {
    const lastDay = d.to < today ? d.to : today;
    const [targets, tasks, followers, messages, leads] = await Promise.all([
      this.targets(organizationId, d),
      this.tasks(organizationId, d),
      this.followers(organizationId, lastDay),
      this.messages(organizationId, d),
      this.leads(organizationId, d),
    ]);
    return { targets, tasks, followers, messages, leads };
  }

  private partsFor(
    row: Row,
    data: Awaited<ReturnType<SocialReportService['collect']>>,
    accounts: Account[],
    leadsOn: boolean,
  ): Parts {
    const all = accounts.filter((a) => a.platform === row);
    const mine = all.filter((a) => a.enabled);
    const byId = new Map(all.map((a) => [a.id, a]));
    const targets = data.targets.filter((t) => t.platform === row);
    const published = targets.filter((t) => t.status === 'published');
    const done = data.tasks.filter((t) => t.status === 'done' && platformOfPlace(t.kind) === row);
    const metric = (m: 'views' | 'reach' | 'engagement'): Part => {
      const posts = published.map((t) => ({
        ...postFigure(t.metrics, m, byId.get(t.accountId)),
        partial: false,
      }));
      if (posts.length) return addUp(posts, exact(0));
      // Nothing published automatically: no posts is a true zero only where it could be read.
      if (done.length) return none('by_hand');
      if (!mine.length) return none(row === 'other' ? 'not_supported' : 'not_connected');
      return mine.some((a) => supportsMetric(row, m, viaOf(a))) ? exact(0) : none('not_supported');
    };
    const accountMetric = (m: 'followers' | 'messages', read: (list: Account[]) => Part): Part => {
      if (!mine.length) return none(row === 'other' ? 'not_supported' : 'not_connected');
      const able = mine.filter((a) => supportsMetric(row, m, viaOf(a)));
      if (!able.length) return none('not_supported');
      const p = read(able);
      return able.length < mine.length && p.value !== null ? { ...p, partial: true } : p;
    };
    return {
      published: exact(published.length),
      failed: exact(targets.length - published.length),
      manual: exact(done.length),
      views: metric('views'),
      reach: metric('reach'),
      engagement: metric('engagement'),
      followers: accountMetric('followers', (list) =>
        addUp(
          list.map((a) => {
            const n = data.followers.get(a.id);
            if (n !== undefined) return exact(n);
            return none(a.metricsSyncedAt ? 'no_history' : a.metricsError ? 'error' : 'not_synced');
          }),
          none('no_history'),
        ),
      ),
      messages: accountMetric('messages', () => exact(data.messages.get(row) ?? 0)),
      leads: leadsOn || data.leads.has(row) ? exact(data.leads.get(row) ?? 0) : none('leads_off'),
    };
  }

  private series(
    tz: string,
    d: ReportDays,
    data: Awaited<ReturnType<SocialReportService['collect']>>,
  ): { bucket: 'day' | 'week'; points: SocialReportPoint[] } {
    const length = Math.round((utc(d.to) - utc(d.from)) / DAY_MS) + 1;
    const step = length > DAILY_POINTS ? 7 : 1;
    const points: SocialReportPoint[] = [];
    for (let i = 0; i < length; i += step)
      points.push({
        day: addDays(d.from, i),
        published: 0,
        failed: 0,
        manual: 0,
        views: null,
        engagement: null,
      });
    const at = (when: Date | null) => {
      if (!when) return undefined;
      const i = Math.floor((utc(dayIn(tz, when)) - utc(d.from)) / DAY_MS / step);
      return points[i];
    };
    for (const t of data.targets) {
      const p = at(t.status === 'published' ? t.publishedAt : t.post.scheduledFor);
      if (!p) continue;
      if (t.status !== 'published') {
        p.failed++;
        continue;
      }
      p.published++;
      for (const m of ['views', 'engagement'] as const) {
        const v = t.metrics?.[m];
        if (v !== null && v !== undefined) p[m] = (p[m] ?? 0) + Number(v);
      }
    }
    for (const t of data.tasks) if (t.status === 'done') (at(t.doneAt) ?? { manual: 0 }).manual++;
    return { bucket: step === 1 ? 'day' : 'week', points };
  }

  async report(
    actor: StaffActor,
    q: SocialReportQuery,
    now = new Date(),
  ): Promise<SocialReportView> {
    this.reader(actor);
    const org = actor.organizationId;
    const tz = await this.zone(actor);
    const { current, previous, today } = socialReportDays(q, tz, now);
    const [accounts, routing, data, before] = await Promise.all([
      this.accounts(org),
      loadRoutingSettings(this.prisma.db, org),
      this.collect(org, current, today),
      this.collect(org, previous, today),
    ]);
    const leadsOn = routing.enabled;
    const waiting = (row: Row) =>
      data.tasks.filter((t) => t.status === 'pending' && platformOfPlace(t.kind) === row).length;
    const parts = ([...REPORT_PLATFORMS, 'other'] as const).map((row) => ({
      row,
      now: this.partsFor(row, data, accounts, leadsOn),
      before: this.partsFor(row, before, accounts, leadsOn),
    }));
    // The extra line only shows when it has something to say.
    const shown = parts.filter(
      (p) =>
        p.row !== 'other' ||
        waiting('other') > 0 ||
        (['manual', 'leads'] as const).some((m) => p.now[m].value || p.before[m].value),
    );
    const total = (which: 'now' | 'before'): Parts =>
      Object.fromEntries(
        REPORT_METRICS.map((m) => {
          // A platform nobody connected, or that has no such figure, does not make a sum partial.
          const counted = shown
            .map((p) => p[which][m])
            .filter((p) => p.reason !== 'not_connected' && p.reason !== 'not_supported');
          return [m, addUp(counted, none('not_connected'))];
        }),
      ) as Parts;
    const rows: SocialReportRow[] = shown.map((p) => {
      const mine = accounts.filter((a) => a.platform === p.row && a.enabled);
      const synced = mine.flatMap((a) => (a.metricsSyncedAt ? [a.metricsSyncedAt] : []));
      return {
        platform: p.row,
        label: p.row === 'other' ? 'Other' : REPORT_PLATFORM_LABEL[p.row],
        connected: mine.length > 0,
        accounts: mine.map((a) => a.name),
        figures: figuresOf(p.now, p.before),
        manualWaiting: waiting(p.row),
        // The oldest of the platform's accounts: every figure is at least this fresh.
        lastSyncedAt: synced.length
          ? new Date(Math.min(...synced.map((s) => s.getTime()))).toISOString()
          : null,
        syncError: mine.find((a) => a.metricsError)?.metricsError ?? null,
      };
    });
    const { bucket, points } = this.series(tz, current, data);
    const newest = rows.flatMap((r) => (r.lastSyncedAt ? [r.lastSyncedAt] : [])).sort();
    return {
      period: q.period,
      timeZone: tz,
      from: current.from,
      to: current.to,
      previousFrom: previous.from,
      previousTo: previous.to,
      running: current.end > now,
      rows,
      totals: figuresOf(total('now'), total('before')),
      manualWaiting: rows.reduce((n, r) => n + r.manualWaiting, 0),
      bucket,
      series: points,
      lastSyncedAt: newest.at(-1) ?? null,
      generatedAt: now.toISOString(),
    };
  }

  async posts(
    actor: StaffActor,
    q: SocialReportPostsQuery,
    now = new Date(),
  ): Promise<SocialReportPostsView> {
    this.reader(actor);
    const tz = await this.zone(actor);
    const { current } = socialReportDays(q, tz, now);
    const all = await this.allPosts(actor.organizationId, current, q.platform, q.status);
    const posts = all.slice(q.offset, q.offset + q.limit);
    const next = q.offset + posts.length;
    return {
      timeZone: tz,
      from: current.from,
      to: current.to,
      total: all.length,
      posts,
      nextOffset: next < all.length ? next : null,
    };
  }

  private async allPosts(
    organizationId: string,
    d: ReportDays,
    platform?: Row,
    status?: ReportPostStatus,
  ): Promise<SocialReportPost[]> {
    const range = { gte: d.start, lt: d.end };
    const post = {
      select: {
        scheduledFor: true,
        brief: true,
        content: { select: { title: true } },
      },
    } as const;
    const [targets, tasks] = await Promise.all([
      this.prisma.db.socialPostTarget.findMany({
        where: {
          organizationId,
          OR: [
            { status: 'published', publishedAt: range },
            { status: { in: ['failed', 'skipped'] }, post: { scheduledFor: range } },
          ],
        },
        include: {
          metrics: true,
          post,
          account: { select: { name: true, platform: true, settings: true, publishVia: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: EXPORT_POSTS,
      }),
      this.prisma.db.socialManualTask.findMany({
        where: {
          organizationId,
          OR: [
            { status: 'done', doneAt: range },
            { status: 'pending', dueAt: range },
          ],
        },
        include: { post },
        orderBy: { dueAt: 'desc' },
        take: EXPORT_POSTS,
      }),
    ]);
    const byHand = Object.fromEntries(
      POST_METRICS.map((m) => [m, { value: null, reason: 'by_hand' as const }]),
    ) as Record<PostMetric, PostFigure>;
    const noPost = Object.fromEntries(
      POST_METRICS.map((m) => [m, { value: null, reason: null }]),
    ) as Record<PostMetric, PostFigure>;
    const rows: SocialReportPost[] = [
      ...targets.map((t): SocialReportPost => ({
        id: `t:${t.id}`,
        platform: t.platform,
        account: t.account.name,
        title: t.post.content?.title ?? t.post.brief,
        url: t.url,
        status: t.status as 'published' | 'failed' | 'skipped',
        scheduledAt: t.post.scheduledFor.toISOString(),
        publishedAt: t.publishedAt?.toISOString() ?? null,
        reason: t.error,
        metrics:
          t.status === 'published'
            ? (Object.fromEntries(
                POST_METRICS.map((m) => [m, postFigure(t.metrics, m, t.account)]),
              ) as Record<PostMetric, PostFigure>)
            : noPost,
        lastSyncedAt: t.metrics?.syncedAt?.toISOString() ?? null,
      })),
      ...tasks.map((t): SocialReportPost => ({
        id: `m:${t.id}`,
        platform: platformOfPlace(t.kind),
        account: t.destinationName,
        title: t.post.content?.title ?? t.post.brief,
        url: t.postedUrl,
        status: t.status === 'done' ? 'manual_done' : 'manual_waiting',
        scheduledAt: t.dueAt.toISOString(),
        publishedAt: t.doneAt?.toISOString() ?? null,
        reason: t.reason,
        metrics: byHand,
        lastSyncedAt: null,
      })),
    ];
    const when = (r: SocialReportPost) => r.publishedAt ?? r.scheduledAt;
    return rows
      .filter((r) => (!platform || r.platform === platform) && (!status || r.status === status))
      .sort((a, b) => when(b).localeCompare(when(a)) || a.id.localeCompare(b.id));
  }

  /** The report as a file. Who took what out of the CRM is in the audit log. */
  async export(
    actor: StaffActor,
    q: SocialReportQuery & { part: 'summary' | 'posts' },
    format: 'csv' | 'pdf',
  ): Promise<{ name: string; type: string; body: Buffer }> {
    const report = await this.report(actor, q);
    const days = socialReportDays(q, report.timeZone).current;
    const posts =
      format === 'pdf' || q.part === 'posts' ? await this.allPosts(actor.organizationId, days) : [];
    const org = await this.prisma.db.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: { name: true },
    });
    const body =
      format === 'csv'
        ? reportCsv(report, posts, q.part)
        : await reportPdf(report, posts, org.name);
    await this.audit.record({
      organizationId: actor.organizationId,
      actorId: actor.userId,
      action: 'social_report.exported',
      entityType: 'social_report',
      entityId: null,
      metadata: { format, part: q.part, from: report.from, to: report.to },
    });
    const range = report.from === report.to ? report.from : `${report.from}_${report.to}`;
    const what = format === 'csv' && q.part === 'posts' ? 'social-posts' : 'social-report';
    return {
      name: `${what}_${range}.${format}`,
      type: format === 'csv' ? 'text/csv; charset=utf-8' : 'application/pdf',
      body,
    };
  }
}
