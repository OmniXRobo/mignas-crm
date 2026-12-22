'use client';

import {
  BUFFER_PLATFORM_LABEL,
  type BufferWindowUsage,
  type SocialBufferJobView,
  type SocialBufferJobsView,
  type SocialBufferUsageView,
  type SocialBufferView,
  type UsageLevel,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ExternalLink, Pause, Pencil, Play, RefreshCw, RotateCcw, X } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { isoToZonedInput, useDates, zonedInputToIso } from '@/lib/format';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { Field, Input } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { QueryState } from '../ui/query-state';
import { TabBar } from '../ui/tabs';
import { BUFFER_KEY, BufferHealth } from './buffer-settings';

const VIEWS = ['open', 'week', 'problems', 'published', 'all'] as const;
type View = (typeof VIEWS)[number];

const LEVEL_BAR: Record<UsageLevel, string> = {
  ok: 'bg-success',
  notice: 'bg-primary',
  warning: 'bg-warning',
  critical: 'bg-danger',
};

const STATUS_TONE: Record<string, 'neutral' | 'success' | 'warning' | 'danger' | 'primary'> = {
  waiting_for_buffer: 'neutral',
  scheduled: 'primary',
  publishing: 'primary',
  published: 'success',
  failed: 'danger',
  paused: 'warning',
  cancelled: 'neutral',
  connection_expired: 'danger',
  rate_limited: 'warning',
  requires_review: 'warning',
  draft: 'neutral',
  pending_approval: 'warning',
  approved: 'neutral',
};

const RETRYABLE = new Set(['failed', 'connection_expired', 'rate_limited', 'paused']);
const CANCELLABLE = new Set([
  'waiting_for_buffer',
  'scheduled',
  'paused',
  'rate_limited',
  'requires_review',
  'connection_expired',
  'failed',
]);
const EDITABLE = new Set(['waiting_for_buffer', 'scheduled', 'paused', 'requires_review']);

/**
 * Publishing through Buffer (ADR 0070, 0071): how much of Buffer's allowance is used, with warnings at 70, 85
 * and 95 percent; the local queue of posts and where each stands; the next seven days; and
 * the posts that need someone, to retry, approve, edit or cancel.
 */
export function BufferQueuePage() {
  const t = useTranslations('socialBuffer');
  const qc = useQueryClient();
  const [view, setView] = useState<View>('open');
  const [page, setPage] = useState(1);
  const d = useDates();
  const setup = useQuery({
    queryKey: BUFFER_KEY,
    queryFn: () => api<SocialBufferView>('/social/buffer'),
    refetchInterval: 5 * 60_000,
  });
  const weekFrom = new Date();
  weekFrom.setUTCHours(0, 0, 0, 0);
  const weekTo = new Date(weekFrom.getTime() + 8 * 24 * 60 * 60_000);
  const params = new URLSearchParams(
    view === 'week'
      ? { status: 'all', from: weekFrom.toISOString(), to: weekTo.toISOString(), page: '1' }
      : { status: view, page: String(page) },
  );
  const jobs = useQuery({
    queryKey: [...BUFFER_KEY, 'jobs', params.toString()],
    queryFn: () => api<SocialBufferJobsView>(`/social/buffer/jobs?${params.toString()}`),
    refetchInterval: 2 * 60_000,
  });
  const pause = useMutation({
    mutationFn: (paused: boolean) =>
      api<SocialBufferView>(`/social/buffer/${paused ? 'pause' : 'resume'}`, {
        method: 'POST',
        body: paused ? { reason: null } : {},
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: BUFFER_KEY });
    },
  });
  const s = setup.data;

  return (
    <Page
      title={t('queueTitle')}
      permission={['social_account.manage', 'social_post.approve']}
      actions={
        s?.can.manage && s.configured ? (
          <Button
            variant="secondary"
            busy={pause.isPending}
            onClick={() => {
              pause.mutate(!s.paused);
            }}
          >
            {s.paused ? (
              <Play className="size-4" aria-hidden />
            ) : (
              <Pause className="size-4" aria-hidden />
            )}
            {s.paused ? t('resume') : t('pause')}
          </Button>
        ) : null
      }
    >
      <p className="-mt-3 text-sm text-muted">{t('queueHelp')}</p>
      <ProblemNote error={pause.error} />
      <QueryState query={setup}>
        {s ? (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <BufferHealth view={s} />
              {s.can.manage ? (
                <Link href="/settings/social" className="text-sm text-link hover:underline">
                  {t('openSettings')}
                </Link>
              ) : null}
              {s.paused && s.pausedReason ? (
                <span className="text-sm text-muted" dir="auto">
                  {s.pausedReason}
                </span>
              ) : null}
            </div>
            {!s.configured ? (
              <Card>
                <p className="text-sm text-muted">{t('notConfigured')}</p>
              </Card>
            ) : (
              <UsageDashboard usage={s.usage} />
            )}
          </>
        ) : null}
      </QueryState>

      <TabBar
        label={t('queueTitle')}
        tabs={VIEWS.map((k) => ({ key: k, label: t(`views.${k}`) }))}
        value={view}
        onChange={(k) => {
          setView(k);
          setPage(1);
        }}
      />
      <QueryState query={jobs}>
        {jobs.data ? (
          view === 'week' ? (
            <WeekView jobs={jobs.data} canAct={Boolean(s && (s.can.manage || s.can.approve))} />
          ) : (
            <div className="flex flex-col gap-3">
              {jobs.data.jobs.length === 0 ? (
                <p className="text-sm text-muted">{t('empty')}</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {jobs.data.jobs.map((j) => (
                    <JobRow
                      key={j.id}
                      job={j}
                      canAct={Boolean(s && (s.can.manage || s.can.approve))}
                    />
                  ))}
                </ul>
              )}
              {jobs.data.total > jobs.data.jobs.length ? (
                <div className="flex items-center gap-2 text-sm">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={page <= 1}
                    onClick={() => {
                      setPage((p) => p - 1);
                    }}
                  >
                    {t('previous')}
                  </Button>
                  <span>{t('pageOf', { page, total: jobs.data.total })}</span>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={page * 50 >= jobs.data.total}
                    onClick={() => {
                      setPage((p) => p + 1);
                    }}
                  >
                    {t('next')}
                  </Button>
                </div>
              ) : null}
              {view === 'open' && jobs.data.upcoming.length ? (
                <section className="flex flex-col gap-2">
                  <h2 className="font-semibold">{t('upcomingTitle')}</h2>
                  <p className="text-xs text-muted">{t('upcomingHelp')}</p>
                  <ul className="flex flex-col divide-y divide-line rounded-lg border border-line">
                    {jobs.data.upcoming.map((u) => (
                      <li
                        key={`${u.postId}-${u.accountName}`}
                        className="flex flex-wrap items-center gap-2 p-3 text-sm"
                      >
                        <span className="min-w-0 flex-1 truncate font-medium" dir="auto">
                          {u.title}
                        </span>
                        <span className="text-muted" dir="auto">
                          {u.accountName}
                        </span>
                        <Badge tone={STATUS_TONE[u.status] ?? 'neutral'}>
                          {t(`status.${u.status}`)}
                        </Badge>
                        <span className="text-muted">{d.dateTime(u.dueAt)}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </div>
          )
        ) : null}
      </QueryState>
    </Page>
  );
}

function UsageDashboard({ usage }: { usage: SocialBufferUsageView }) {
  const t = useTranslations('socialBuffer');
  const d = useDates();
  return (
    <div className="flex flex-col gap-3">
      {usage.level !== 'ok' ? (
        <p
          role="alert"
          className={cn(
            'rounded-lg border p-3 text-sm',
            usage.level === 'critical'
              ? 'border-danger text-danger'
              : usage.level === 'warning'
                ? 'border-warning text-warning'
                : 'border-line text-text',
          )}
        >
          {t(`level.${usage.level}`)}
        </p>
      ) : null}
      {usage.sendingPaused ? <p className="text-sm text-warning">{t('sendingPaused')}</p> : null}
      {usage.optionalPaused ? <p className="text-sm text-muted">{t('optionalPaused')}</p> : null}
      <div className="grid gap-3 sm:grid-cols-3">
        {usage.windows.map((w) => (
          <WindowCard key={w.window} w={w} />
        ))}
      </div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
        {(
          [
            ['waiting', usage.queue.waiting],
            ['scheduled', usage.queue.scheduled],
            ['delayed', usage.queue.delayed],
            ['review', usage.queue.review],
            ['publishedToday', usage.publishedToday],
            ['publishedMonth', usage.publishedMonth],
            ['failed30d', usage.failed30d],
          ] as const
        ).map(([k, n]) => (
          <div key={k} className="rounded-lg border border-line p-3">
            <dt className="text-xs text-muted">{t(`stat.${k}`)}</dt>
            <dd className="text-lg font-semibold tabular-nums">{n}</dd>
          </div>
        ))}
        <div className="col-span-2 rounded-lg border border-line p-3 sm:col-span-1 lg:col-span-1">
          <dt className="text-xs text-muted">{t('stat.next')}</dt>
          <dd className="text-sm font-medium">
            {usage.nextPublication ? d.dateTime(usage.nextPublication) : t('none')}
          </dd>
        </div>
      </dl>
    </div>
  );
}

function WindowCard({ w }: { w: BufferWindowUsage }) {
  const t = useTranslations('socialBuffer');
  const d = useDates();
  const pct = Math.min(100, Math.max(0, w.percent));
  return (
    <Card className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="font-medium">{t(`window.${w.window}`)}</span>
        <span className="tabular-nums" dir="ltr">
          {w.used} / {w.limit}
        </span>
      </div>
      <div
        className="h-2 overflow-hidden rounded-full bg-surface2"
        role="progressbar"
        aria-label={t(`window.${w.window}`)}
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className={cn('h-full', LEVEL_BAR[w.level])} style={{ width: `${String(pct)}%` }} />
      </div>
      <p className="text-xs text-muted">
        {t('remaining', { n: w.remaining })}
        {w.resetsAt ? ` · ${t('resets', { when: d.dateTime(w.resetsAt) })}` : ''}
      </p>
    </Card>
  );
}

function WeekView({ jobs, canAct }: { jobs: SocialBufferJobsView; canAct: boolean }) {
  const t = useTranslations('socialBuffer');
  const d = useDates();
  const days = new Map<string, SocialBufferJobView[]>();
  for (let i = 0; i < 7; i++) {
    const iso = new Date(Date.now() + i * 24 * 60 * 60_000).toISOString();
    days.set(d.dayKey(iso), []);
  }
  for (const j of jobs.jobs) days.get(d.dayKey(j.bufferDueAt ?? j.dueAt))?.push(j);
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      {[...days.entries()].map(([key, list]) => (
        <Card key={key} className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold">{d.day(`${key}T12:00:00Z`)}</h2>
          {list.length === 0 ? (
            <p className="text-xs text-muted">{t('dayEmpty')}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {list
                .sort((a, b) => (a.bufferDueAt ?? a.dueAt).localeCompare(b.bufferDueAt ?? b.dueAt))
                .map((j) => (
                  <JobRow key={j.id} job={j} canAct={canAct} compact />
                ))}
            </ul>
          )}
        </Card>
      ))}
    </div>
  );
}

function JobRow({
  job,
  canAct,
  compact = false,
}: {
  job: SocialBufferJobView;
  canAct: boolean;
  compact?: boolean;
}) {
  const t = useTranslations('socialBuffer');
  const d = useDates();
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const act = useMutation({
    mutationFn: (action: 'retry' | 'cancel' | 'approve') =>
      api(`/social/buffer/jobs/${job.id}`, { body: { action, version: job.version } }),
    onSuccess: () => {
      toast(t('done'), 'success');
      void qc.invalidateQueries({ queryKey: BUFFER_KEY });
    },
  });
  const when = job.bufferDueAt ?? job.dueAt;
  return (
    <li className={cn('flex flex-col gap-1 rounded-lg border border-line p-3 text-sm')}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium" dir="auto">
          {job.title}
        </span>
        <Badge tone={STATUS_TONE[job.status] ?? 'neutral'}>{t(`status.${job.status}`)}</Badge>
        {job.delayed ? <Badge tone="warning">{t('delayed')}</Badge> : null}
      </div>
      <p className="text-xs text-muted">
        {BUFFER_PLATFORM_LABEL[job.platform]} · <span dir="auto">{job.accountName}</span> ·{' '}
        {compact ? d.time(when) : d.dateTime(when)} · {t(`modes.${job.mode}`)}
        {job.thread.length ? ` · ${t('threadOf', { n: job.thread.length + 1 })}` : ''}
        {job.media ? ` · ${t('mediaCount', { n: job.media })}` : ''}
        {job.attempts > 1 ? ` · ${t('attempts', { n: job.attempts })}` : ''}
      </p>
      {!compact ? (
        <p className="line-clamp-2 text-xs" dir="auto">
          {job.text}
        </p>
      ) : null}
      {job.note ? (
        <p className="text-xs text-warning" dir="auto">
          {job.note}
        </p>
      ) : null}
      {job.lastError ? (
        <p className="text-xs text-danger" dir="auto">
          {job.lastError}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1">
        {job.externalUrl ? (
          <a
            href={job.externalUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex h-8 items-center gap-1 px-2 text-sm text-link hover:underline"
          >
            <ExternalLink className="size-4" aria-hidden />
            {t('openOn', { platform: BUFFER_PLATFORM_LABEL[job.platform] })}
          </a>
        ) : null}
        {canAct && job.status === 'requires_review' ? (
          <Button
            size="sm"
            busy={act.isPending && act.variables === 'approve'}
            onClick={() => {
              act.mutate('approve');
            }}
          >
            <Check className="size-4" aria-hidden />
            {t('approve')}
          </Button>
        ) : null}
        {canAct && RETRYABLE.has(job.status) ? (
          <Button
            size="sm"
            variant="secondary"
            busy={act.isPending && act.variables === 'retry'}
            onClick={() => {
              act.mutate('retry');
            }}
          >
            <RotateCcw className="size-4" aria-hidden />
            {t('retry')}
          </Button>
        ) : null}
        {canAct && EDITABLE.has(job.status) ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setEditing(true);
            }}
          >
            <Pencil className="size-4" aria-hidden />
            {t('edit')}
          </Button>
        ) : null}
        {canAct && CANCELLABLE.has(job.status) ? (
          <Button
            size="sm"
            variant="ghost"
            busy={act.isPending && act.variables === 'cancel'}
            onClick={() => {
              act.mutate('cancel');
            }}
          >
            <X className="size-4" aria-hidden />
            {t('cancelPost')}
          </Button>
        ) : null}
      </div>
      <ProblemNote error={act.error} />
      {editing ? (
        <EditDialog
          job={job}
          onClose={() => {
            setEditing(false);
          }}
        />
      ) : null}
    </li>
  );
}

function EditDialog({ job, onClose }: { job: SocialBufferJobView; onClose: () => void }) {
  const t = useTranslations('socialBuffer');
  const d = useDates();
  const qc = useQueryClient();
  const [text, setText] = useState(job.text);
  const [when, setWhen] = useState(isoToZonedInput(job.dueAt, d.timeZone));
  const save = useMutation({
    mutationFn: () => {
      const dueAt = zonedInputToIso(when, d.timeZone);
      return api(`/social/buffer/jobs/${job.id}`, {
        body: {
          action: 'edit',
          version: job.version,
          ...(text !== job.text ? { text } : {}),
          ...(dueAt !== new Date(job.dueAt).toISOString() ? { dueAt } : {}),
        },
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: BUFFER_KEY });
      onClose();
    },
  });
  return (
    <Dialog
      open
      title={t('editTitle')}
      description={t('editHelp', { zone: d.timeZone })}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <div className="flex flex-col gap-3">
        <Field label={t('text')}>
          {(p) => (
            <textarea
              {...p}
              rows={5}
              dir="auto"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
              }}
              className="w-full rounded-lg border border-line bg-surface p-3 text-sm"
            />
          )}
        </Field>
        {job.mode === 'exact' ? (
          <Field label={t('when')}>
            {(p) => (
              <Input
                {...p}
                type="datetime-local"
                dir="ltr"
                value={when}
                onChange={(e) => {
                  setWhen(e.target.value);
                }}
              />
            )}
          </Field>
        ) : null}
        <ProblemNote error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            busy={save.isPending}
            onClick={() => {
              save.mutate();
            }}
          >
            <RefreshCw className="size-4" aria-hidden />
            {t('save')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
