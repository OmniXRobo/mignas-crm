'use client';

import {
  POST_METRICS,
  REPORT_METRICS,
  REPORT_PLATFORM_LABEL,
  REPORT_PLATFORMS,
  REPORT_POST_STATUSES,
  type ReportPlatform,
  type ReportPostStatus,
  SOCIAL_REPORT_MAX_DAYS,
  type SocialReportFigures,
  type SocialReportPost,
  type SocialReportPostsView,
  type SocialReportView,
} from '@flydesk/shared';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Download, ExternalLink, FileText } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { Page } from '../../staff-shell';
import { Badge } from '../../ui/badge';
import { Button, buttonClass } from '../../ui/button';
import { Card } from '../../ui/card';
import { cn } from '../../ui/cn';
import { Input, Select } from '../../ui/field';
import { ProblemNote } from '../../ui/problem';
import { QueryState } from '../../ui/query-state';
import { TabBar } from '../../ui/tabs';
import { Columns } from './chart';
import { Change, Figure } from './figure';

type Period = 'daily' | 'weekly' | 'custom';
const PERIODS: readonly Period[] = ['daily', 'weekly', 'custom'];
/** Under the columns on a phone, where nine full names do not fit. */
const SHORT: Record<ReportPlatform | 'other', string> = {
  facebook: 'FB',
  instagram: 'IG',
  tiktok: 'TT',
  linkedin: 'in',
  x: 'X',
  youtube: 'YT',
  snapchat: 'SC',
  pinterest: 'P',
  threads: 'TH',
  other: '…',
};
const POST_COLUMNS = ['views', 'reach', 'engagement'] as const;

const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const TONE: Record<ReportPostStatus, 'success' | 'danger' | 'warning' | 'neutral'> = {
  published: 'success',
  failed: 'danger',
  skipped: 'neutral',
  manual_done: 'success',
  manual_waiting: 'warning',
};

/** The report on its own page, for people who may read it but do not post. */
export function SocialReportPage() {
  const t = useTranslations('socialReport');
  return (
    <Page title={t('title')} permission="social_report.read">
      <SocialReport />
    </Page>
  );
}

/**
 * The social media report (ADR 0074): what went out in a day, a week or chosen days, per platform
 * and in total, against the period before, with charts, every post, and CSV and PDF files.
 */
export function SocialReport() {
  const t = useTranslations('socialReport');
  const f = useFormatter();
  const d = useDates();
  const [period, setPeriod] = useState<Period>('daily');
  // Empty: today (or this week) in the business's time zone, which the server knows.
  const [date, setDate] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [platform, setPlatform] = useState<ReportPlatform | 'other' | ''>('');
  const ready =
    period !== 'custom' ||
    Boolean(from && to && from <= to && addDays(from, SOCIAL_REPORT_MAX_DAYS - 1) >= to);
  const params = new URLSearchParams({
    period,
    ...(period === 'custom' ? { from, to } : date ? { date } : {}),
  }).toString();
  const q = useQuery({
    queryKey: ['social', 'report', params],
    queryFn: () => api<SocialReportView>(`/social/report?${params}`),
    enabled: ready,
    placeholderData: keepPreviousData,
    refetchInterval: 5 * 60_000,
  });
  const r = q.data;
  const day = (iso: string) =>
    f.dateTime(new Date(`${iso}T00:00:00Z`), { dateStyle: 'medium', timeZone: 'UTC' });
  const step = period === 'weekly' ? 7 : 1;
  const file = (path: string) => `/api/v1/social/report/${path}${params}`;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <TabBar
          label={t('period')}
          value={period}
          onChange={setPeriod}
          tabs={PERIODS.map((p) => ({ key: p, label: t(`periods.${p}`) }))}
        />
        {period === 'custom' ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label className="flex items-center gap-2">
              <span className="text-muted">{t('from')}</span>
              <Input
                type="date"
                className="w-auto"
                value={from}
                onChange={(e) => {
                  setFrom(e.target.value);
                }}
              />
            </label>
            <label className="flex items-center gap-2">
              <span className="text-muted">{t('to')}</span>
              <Input
                type="date"
                className="w-auto"
                value={to}
                onChange={(e) => {
                  setTo(e.target.value);
                }}
              />
            </label>
          </div>
        ) : (
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="secondary"
              aria-label={t('earlier')}
              disabled={!r}
              onClick={() => {
                if (r) setDate(addDays(date || r.from, -step));
              }}
            >
              <ChevronLeft className="size-4 rtl:rotate-180" aria-hidden />
            </Button>
            <Input
              type="date"
              className="w-auto"
              aria-label={t('day')}
              value={date || (r?.period === period ? r.from : '')}
              onChange={(e) => {
                setDate(e.target.value);
              }}
            />
            <Button
              size="sm"
              variant="secondary"
              aria-label={t('later')}
              disabled={!r || r.running}
              onClick={() => {
                if (r) setDate(addDays(date || r.from, step));
              }}
            >
              <ChevronRight className="size-4 rtl:rotate-180" aria-hidden />
            </Button>
          </div>
        )}
        {ready ? (
          <div className="ms-auto flex flex-wrap gap-2">
            <a className={buttonClass('secondary', 'sm')} href={file('export.csv?')} download>
              <Download className="size-4" aria-hidden />
              {t('csv')}
            </a>
            <a
              className={buttonClass('secondary', 'sm')}
              href={file('export.csv?part=posts&')}
              download
            >
              <Download className="size-4" aria-hidden />
              {t('csvPosts')}
            </a>
            <a className={buttonClass('secondary', 'sm')} href={file('export.pdf?')} download>
              <FileText className="size-4" aria-hidden />
              {t('pdf')}
            </a>
          </div>
        ) : null}
      </div>
      {!ready ? (
        <p className="text-sm text-muted">{t('pickDays', { n: SOCIAL_REPORT_MAX_DAYS })}</p>
      ) : (
        <QueryState query={q}>
          {r ? (
            <div
              className={cn('flex flex-col gap-4', q.isPlaceholderData && 'opacity-60')}
              aria-busy={q.isPlaceholderData}
            >
              <p className="text-sm text-muted">
                {t('range', {
                  from: day(r.from),
                  to: day(r.to),
                  same: r.from === r.to ? 'yes' : 'no',
                  zone: r.timeZone,
                })}{' '}
                {t('compared', {
                  from: day(r.previousFrom),
                  to: day(r.previousTo),
                  same: r.previousFrom === r.previousTo ? 'yes' : 'no',
                })}{' '}
                {r.running ? `${t('running')} ` : ''}
                {r.lastSyncedAt
                  ? t('synced', { at: d.dateTime(r.lastSyncedAt) })
                  : t('neverSynced')}
              </p>
              <Totals r={r} />
              <Charts r={r} />
              <PlatformTable r={r} chosen={platform} onChoose={setPlatform} />
              <Notes r={r} />
              <Posts
                params={params}
                zone={r.timeZone}
                platform={platform}
                onPlatform={setPlatform}
              />
            </div>
          ) : null}
        </QueryState>
      )}
    </div>
  );
}

function Totals({ r }: { r: SocialReportView }) {
  const t = useTranslations('socialReport');
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {REPORT_METRICS.map((m) => (
        <div key={m} className="flex flex-col gap-1 rounded-xl border border-line bg-surface p-3">
          <dt className="text-sm text-muted">{t(`metric.${m}`)}</dt>
          <dd className="flex flex-col gap-0.5">
            <Figure figure={r.totals[m]} big />
            <Change figure={r.totals[m]} />
            {m === 'manual' && r.manualWaiting ? (
              <span className="text-xs text-muted">{t('waiting', { n: r.manualWaiting })}</span>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Charts({ r }: { r: SocialReportView }) {
  const t = useTranslations('socialReport');
  const f = useFormatter();
  const label = (day: string) =>
    f.dateTime(new Date(`${day}T00:00:00Z`), { day: 'numeric', month: 'short', timeZone: 'UTC' });
  // One day has no course over time: show it by platform instead.
  const single = r.series.length === 1;
  const rows = r.rows.filter((x) => x.platform !== 'other');
  const posts = single
    ? rows.map((x) => ({
        label: x.label,
        short: SHORT[x.platform],
        values: {
          published: x.figures.published.value,
          manual: x.figures.manual.value,
          failed: x.figures.failed.value,
        },
      }))
    : r.series.map((p) => ({
        label: label(p.day),
        values: { published: p.published, manual: p.manual, failed: p.failed },
      }));
  const views = single
    ? rows.map((x) => ({
        label: x.label,
        short: SHORT[x.platform],
        values: { views: x.figures.views.value },
      }))
    : r.series.map((p) => ({ label: label(p.day), values: { views: p.views } }));
  const by = single ? 'platform' : r.bucket;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="min-w-0">
        <Columns
          wide={single}
          title={t(`chart.posts_${by}`)}
          missing={t('unavailable')}
          points={posts}
          series={[
            { key: 'published', label: t('metric.published'), color: 'var(--fd-chart-1)' },
            { key: 'manual', label: t('metric.manual'), color: 'var(--fd-chart-2)' },
            { key: 'failed', label: t('metric.failed'), color: 'var(--fd-chart-3)' },
          ]}
        />
      </Card>
      <Card className="min-w-0">
        {views.some((v) => v.values.views !== null) ? (
          <Columns
            wide={single}
            title={t(`chart.views_${by}`)}
            missing={t('unavailable')}
            points={views}
            series={[{ key: 'views', label: t('metric.views'), color: 'var(--fd-chart-1)' }]}
          />
        ) : (
          <div className="flex h-full flex-col gap-2">
            <p className="font-medium">{t(`chart.views_${by}`)}</p>
            <p className="text-sm text-muted">{t('noViews')}</p>
          </div>
        )}
      </Card>
    </div>
  );
}

function PlatformTable({
  r,
  chosen,
  onChoose,
}: {
  r: SocialReportView;
  chosen: string;
  onChoose: (p: ReportPlatform | 'other' | '') => void;
}) {
  const t = useTranslations('socialReport');
  const d = useDates();
  const cells = (figures: SocialReportFigures, waiting: number) =>
    REPORT_METRICS.map((m) => (
      <td key={m} className="p-2 text-end align-top">
        <span className="flex flex-col items-end">
          <Figure figure={figures[m]} />
          <Change figure={figures[m]} />
          {m === 'manual' && waiting ? (
            <span className="text-xs text-muted">{t('waiting', { n: waiting })}</span>
          ) : null}
        </span>
      </td>
    ));
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-semibold">{t('byPlatform')}</h2>
      <div
        className="relative overflow-x-auto"
        tabIndex={0}
        role="region"
        aria-label={t('byPlatform')}
      >
        <table className="w-full min-w-[1040px] text-sm">
          <thead className="text-xs text-muted">
            <tr>
              <th className="p-2 text-start font-medium">{t('platform')}</th>
              {REPORT_METRICS.map((m) => (
                <th key={m} className="p-2 text-end font-medium">
                  {t(`metric.${m}`)}
                </th>
              ))}
              <th className="p-2 text-start font-medium">{t('lastSynced')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {r.rows.map((x) => (
              <tr key={x.platform}>
                <th scope="row" className="p-2 text-start align-top font-medium">
                  <button
                    type="button"
                    className="text-start text-link hover:underline"
                    aria-pressed={chosen === x.platform}
                    onClick={() => {
                      onChoose(chosen === x.platform ? '' : x.platform);
                    }}
                  >
                    {x.platform === 'other' ? t('other') : x.label}
                  </button>
                  {x.platform !== 'other' ? (
                    <span className="block text-xs font-normal text-muted" dir="auto">
                      {x.connected ? x.accounts.join(', ') : t('notConnected')}
                    </span>
                  ) : null}
                </th>
                {cells(x.figures, x.manualWaiting)}
                <td className="p-2 align-top text-xs text-muted">
                  {x.lastSyncedAt ? d.dateTime(x.lastSyncedAt) : '–'}
                  {x.syncError ? (
                    <span className="block max-w-52 text-warning">
                      {t('syncProblem', { reason: x.syncError })}
                    </span>
                  ) : null}
                </td>
              </tr>
            ))}
            <tr className="border-t-2 border-line font-semibold">
              <th scope="row" className="p-2 text-start align-top">
                {t('total')}
              </th>
              {cells(r.totals, r.manualWaiting)}
              <td className="p-2 align-top text-xs font-normal text-muted">
                {r.lastSyncedAt ? d.dateTime(r.lastSyncedAt) : '–'}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/** What the numbers mean, and for every figure that is missing, why. */
function Notes({ r }: { r: SocialReportView }) {
  const t = useTranslations('socialReport');
  const why = new Map<string, string[]>();
  for (const x of r.rows)
    for (const m of REPORT_METRICS) {
      const reason = x.figures[m].reason;
      if (!reason) continue;
      const name = x.platform === 'other' ? t('other') : x.label;
      const line = `${name}: ${t(`reason.${reason}`)}`;
      why.set(line, [...(why.get(line) ?? []), t(`metric.${m}`)]);
    }
  const partial = REPORT_METRICS.some(
    (m) => r.totals[m].partial || r.rows.some((x) => x.figures[m].partial),
  );
  return (
    <div className="flex flex-col gap-1 text-xs text-muted">
      {partial ? <p>* {t('partial')}</p> : null}
      <p>{t('meaning')}</p>
      {why.size ? (
        <details>
          <summary className="cursor-pointer text-link">{t('whyMissing')}</summary>
          <ul className="mt-2 ms-5 list-disc">
            {[...why].map(([line, metrics]) => (
              <li key={line}>
                {line} ({metrics.join(', ')})
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function Posts({
  params,
  zone,
  platform,
  onPlatform,
}: {
  params: string;
  zone: string;
  platform: ReportPlatform | 'other' | '';
  onPlatform: (p: ReportPlatform | 'other' | '') => void;
}) {
  const t = useTranslations('socialReport');
  const [status, setStatus] = useState<ReportPostStatus | ''>('');
  const filter = new URLSearchParams({
    ...(platform ? { platform } : {}),
    ...(status ? { status } : {}),
  }).toString();
  const q = useInfiniteQuery({
    queryKey: ['social', 'report', 'posts', params, filter],
    queryFn: ({ pageParam }) =>
      api<SocialReportPostsView>(
        `/social/report/posts?${params}&${filter}&offset=${String(pageParam)}`,
      ),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextOffset,
  });
  const posts = q.data?.pages.flatMap((p) => p.posts) ?? [];
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="me-auto font-semibold">{t('posts', { n: q.data?.pages[0]?.total ?? 0 })}</h2>
        <Select
          className="max-w-56"
          aria-label={t('platform')}
          value={platform}
          onChange={(e) => {
            onPlatform(e.target.value as ReportPlatform | 'other' | '');
          }}
        >
          <option value="">{t('allPlatforms')}</option>
          {REPORT_PLATFORMS.map((p) => (
            <option key={p} value={p}>
              {REPORT_PLATFORM_LABEL[p]}
            </option>
          ))}
          <option value="other">{t('other')}</option>
        </Select>
        <Select
          className="max-w-44"
          aria-label={t('status')}
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as ReportPostStatus | '');
          }}
        >
          <option value="">{t('allStatuses')}</option>
          {REPORT_POST_STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`statuses.${s}`)}
            </option>
          ))}
        </Select>
      </div>
      <QueryState query={q}>
        {posts.length === 0 ? (
          <p className="text-sm text-muted">{t('noPosts')}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {posts.map((p) => (
              <PostLine key={p.id} post={p} zone={zone} />
            ))}
          </ul>
        )}
        {q.hasNextPage ? (
          <div>
            <Button
              size="sm"
              variant="secondary"
              busy={q.isFetchingNextPage}
              onClick={() => void q.fetchNextPage()}
            >
              {t('more')}
            </Button>
          </div>
        ) : null}
        <ProblemNote error={q.error} />
      </QueryState>
    </Card>
  );
}

function PostLine({ post: p, zone }: { post: SocialReportPost; zone: string }) {
  const t = useTranslations('socialReport');
  const f = useFormatter();
  // The report's times are the business's, whatever the person's own time zone is.
  const when = (iso: string) =>
    f.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short', timeZone: zone });
  const d = useDates();
  const out = p.status === 'published';
  return (
    <li className="py-3 text-sm">
      <details>
        <summary className="grid cursor-pointer items-start gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,1fr)_auto]">
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="flex flex-wrap items-center gap-2">
              <Badge tone={TONE[p.status]}>{t(`statuses.${p.status}`)}</Badge>
              <span className="text-muted">
                {p.platform === 'other' ? t('other') : REPORT_PLATFORM_LABEL[p.platform]}
                {' · '}
                <span dir="auto">{p.account}</span>
              </span>
            </span>
            <span className="line-clamp-2 font-medium">
              <bdi>{p.title}</bdi>
            </span>
            <span className="text-xs text-muted">
              {t('scheduledAt', { at: when(p.scheduledAt) })}
              {p.publishedAt ? ` · ${t('publishedAt', { at: when(p.publishedAt) })}` : ''}
            </span>
          </span>
          {out ? (
            <span className="flex flex-wrap gap-4 text-xs text-muted">
              {POST_COLUMNS.map((m) => (
                <span key={m} className="flex flex-col">
                  {t(`post.${m}`)}
                  <span className="text-sm text-text">
                    <Figure figure={p.metrics[m]} />
                  </span>
                </span>
              ))}
            </span>
          ) : null}
        </summary>
        {out ? (
          <>
            <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {POST_METRICS.map((m) => (
                <div key={m} className="rounded-lg bg-surface2 p-2">
                  <dt className="text-xs text-muted">{t(`post.${m}`)}</dt>
                  <dd>
                    <Figure figure={p.metrics[m]} />
                    {p.metrics[m].reason ? (
                      <span className="block text-xs text-muted" aria-hidden>
                        {t(`reason.${p.metrics[m].reason}`)}
                      </span>
                    ) : null}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="mt-2 text-xs text-muted">
              {p.lastSyncedAt ? t('synced', { at: d.dateTime(p.lastSyncedAt) }) : t('neverSynced')}
            </p>
          </>
        ) : null}
      </details>
      {p.reason ? (
        <p className={cn('mt-1 text-xs', p.status === 'failed' ? 'text-danger' : 'text-muted')}>
          <bdi>{p.reason}</bdi>
        </p>
      ) : null}
      {p.url ? (
        <a
          href={p.url}
          target="_blank"
          rel="noreferrer"
          className="mt-1 inline-flex items-center gap-1 text-xs text-link hover:underline"
        >
          <ExternalLink className="size-3.5" aria-hidden />
          {t('openPost')}
        </a>
      ) : null}
    </li>
  );
}
