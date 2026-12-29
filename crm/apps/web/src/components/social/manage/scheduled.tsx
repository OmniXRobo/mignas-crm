'use client';

import type { ManualTaskView, SocialLibraryOptions, SocialScheduleView } from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Pause, Pencil, Play, X } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { isoToZonedInput, useDates, zonedInputToIso } from '@/lib/format';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Card } from '../../ui/card';
import { Field, Input } from '../../ui/field';
import { ProblemNote } from '../../ui/problem';
import { QueryState } from '../../ui/query-state';
import { SCHEDULE_TONE, fieldError } from './common';
import { TaskItem } from './accounts';

const SCHEDULES_KEY = ['social', 'library', 'schedules'] as const;
const LIVE = new Set(['active', 'paused', 'awaiting_approval', 'draft']);

/**
 * Scheduled Posts (ADR 0061): posts waiting to be published by hand (groups and other places
 * without an official API: Open Group, Copy Caption, Download Photo), and every schedule with
 * its next time, to edit, pause, resume or cancel.
 */
export function ScheduledPostsTab({ options }: { options: SocialLibraryOptions }) {
  const t = useTranslations('socialSimple');
  const [showEnded, setShowEnded] = useState(false);
  const tasks = useQuery({
    queryKey: ['social', 'library', 'tasks', 'pending'],
    queryFn: () => api<ManualTaskView[]>('/social/library/tasks?status=pending'),
    refetchInterval: 60_000,
  });
  const schedules = useQuery({
    queryKey: SCHEDULES_KEY,
    queryFn: () => api<SocialScheduleView[]>('/social/library/schedules'),
    refetchInterval: 60_000,
  });
  const now = Date.now();
  const due = (tasks.data ?? []).filter((x) => new Date(x.dueAt).getTime() <= now + 3_600_000);
  const later = (tasks.data ?? []).filter((x) => new Date(x.dueAt).getTime() > now + 3_600_000);
  const list = (schedules.data ?? []).filter((s) => showEnded || LIVE.has(s.status));
  const ended =
    (schedules.data ?? []).length - (schedules.data ?? []).filter((s) => LIVE.has(s.status)).length;
  const viaBuffer = options.accounts.some((a) => a.via === 'buffer');
  return (
    <div className="flex flex-col gap-4">
      {viaBuffer ? (
        <p className="rounded-lg border border-line bg-surface2 p-3 text-sm">
          {t('scheduled.bufferNote')}{' '}
          <Link href="/social/buffer" className="text-link hover:underline">
            {t('scheduled.bufferOpen')}
          </Link>
        </p>
      ) : null}
      <Card className="flex flex-col gap-3">
        <h2 className="flex items-center gap-2 font-semibold">
          <BellRing className="size-5" aria-hidden />
          {t('scheduled.actionTitle', { n: due.length })}
        </h2>
        <p className="text-sm text-muted">{t('scheduled.actionHelp')}</p>
        <QueryState query={tasks}>
          {due.length === 0 ? (
            <p className="text-sm text-muted">{t('scheduled.noAction')}</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {due.map((task) => (
                <TaskItem key={task.id} task={task} />
              ))}
            </ul>
          )}
          {later.length ? (
            <details className="rounded-lg border border-line p-3">
              <summary className="cursor-pointer text-sm font-medium">
                {t('scheduled.later', { n: later.length })}
              </summary>
              <ul className="mt-3 flex flex-col gap-3">
                {later.slice(0, 100).map((task) => (
                  <TaskItem key={task.id} task={task} />
                ))}
              </ul>
            </details>
          ) : null}
        </QueryState>
      </Card>

      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{t('scheduled.title')}</h2>
          {ended ? (
            <button
              type="button"
              className="text-sm text-primary hover:underline"
              onClick={() => {
                setShowEnded((v) => !v);
              }}
            >
              {showEnded ? t('scheduled.hideEnded') : t('scheduled.showEnded', { n: ended })}
            </button>
          ) : null}
        </div>
        <QueryState query={schedules}>
          {list.length === 0 ? (
            <p className="text-sm text-muted">{t('scheduled.none')}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {list.map((s) => (
                <ScheduleRow key={s.id} schedule={s} options={options} />
              ))}
            </ul>
          )}
        </QueryState>
      </Card>
    </div>
  );
}

function ScheduleRow({
  schedule: s,
  options,
}: {
  schedule: SocialScheduleView;
  options: SocialLibraryOptions;
}) {
  const t = useTranslations('socialSimple');
  const d = useDates();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const daily = s.kind === 'recurring' && s.recurrence?.freq === 'daily';
  const zone = s.timeZone;
  const start = s.startAt ? isoToZonedInput(s.startAt, zone) : '';
  const [date, setDate] = useState(daily ? (s.recurrence?.startDate ?? '') : start.slice(0, 10));
  const [toDate, setToDate] = useState(s.recurrence?.endDate ?? '');
  const [time, setTime] = useState(
    daily ? (s.recurrence?.times[0] ?? '10:00') : start.slice(11, 16),
  );
  const patch = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api<SocialScheduleView>(`/social/library/schedules/${s.id}`, {
        method: 'PATCH',
        body: { version: s.version, ...body },
      }),
    onSuccess: () => {
      setEditing(false);
      void qc.invalidateQueries({ queryKey: ['social'] });
    },
  });
  const saveEdit = () => {
    if (s.kind === 'recurring' && s.recurrence)
      patch.mutate({
        recurrence: {
          ...s.recurrence,
          times: daily ? [time] : s.recurrence.times,
          startDate: date,
          endDate: toDate || null,
        },
      });
    else patch.mutate({ startAt: zonedInputToIso(`${date}T${time}`, zone) });
  };
  const places = s.accountIds.length + s.destinationIds.length + s.groupIds.length;
  const accounts = options.accounts.filter((a) => s.accountIds.includes(a.id)).map((a) => a.name);
  const live = s.status === 'active' || s.status === 'paused' || s.status === 'awaiting_approval';
  return (
    <li className="flex flex-col gap-2 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 font-medium" dir="auto">
          {s.contentTitle}
        </span>
        <Badge tone={SCHEDULE_TONE[s.status]}>{t(`scheduled.status.${s.status}`)}</Badge>
      </div>
      <p className="text-muted">
        {daily && s.recurrence
          ? t('scheduled.daily', {
              time: s.recurrence.times.join(', '),
              from: s.recurrence.startDate,
              to: s.recurrence.endDate ?? t('scheduled.noEnd'),
            })
          : s.kind === 'recurring'
            ? t('scheduled.repeating')
            : s.startAt
              ? t('scheduled.once', { at: d.dateTime(s.startAt) })
              : null}
        {' · '}
        {t('scheduled.places', { n: places })}
        {accounts.length
          ? ` (${accounts.slice(0, 4).join(', ')}${accounts.length > 4 ? '…' : ''})`
          : ''}
      </p>
      <p className="text-xs text-muted">
        {s.nextRunAt ? t('scheduled.next', { at: d.dateTime(s.nextRunAt) }) : null}
        {s.runCount ? ` · ${t('scheduled.runs', { n: s.runCount })}` : ''}
      </p>
      {s.shiftedFrom && s.startAt ? (
        <p className="text-xs text-warning">
          {t('checks.movedFrom', { from: d.dateTime(s.shiftedFrom) })}
        </p>
      ) : null}
      {s.lastError ? <p className="text-xs text-danger">{s.lastError}</p> : null}
      {editing ? (
        <div className="flex flex-col gap-2 rounded-lg border border-line p-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field
              label={daily ? t('publish.fromDate') : t('publish.date')}
              error={fieldError(patch.error, 'startAt') ?? fieldError(patch.error, 'recurrence')}
            >
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  value={date}
                  onChange={(e) => {
                    setDate(e.target.value);
                  }}
                />
              )}
            </Field>
            {s.kind === 'recurring' ? (
              <Field label={t('publish.toDate')}>
                {(p) => (
                  <Input
                    {...p}
                    type="date"
                    value={toDate}
                    min={date}
                    onChange={(e) => {
                      setToDate(e.target.value);
                    }}
                  />
                )}
              </Field>
            ) : null}
            {daily || s.kind !== 'recurring' ? (
              <Field label={daily ? t('publish.dailyTime') : t('publish.time')}>
                {(p) => (
                  <Input
                    {...p}
                    type="time"
                    value={time}
                    onChange={(e) => {
                      setTime(e.target.value);
                    }}
                  />
                )}
              </Field>
            ) : null}
          </div>
          <p className="text-xs text-muted">{t('publish.zone', { zone })}</p>
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setEditing(false);
              }}
            >
              {t('groups.cancel')}
            </Button>
            <Button size="sm" busy={patch.isPending} onClick={saveEdit}>
              {t('scheduled.saveTime')}
            </Button>
          </div>
        </div>
      ) : null}
      {live ? (
        <div className="flex flex-wrap gap-2">
          {!editing && s.kind !== 'now' ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setEditing(true);
              }}
            >
              <Pencil className="size-4" aria-hidden />
              {t('scheduled.edit')}
            </Button>
          ) : null}
          {s.status === 'active' ? (
            <Button
              size="sm"
              variant="secondary"
              busy={patch.isPending && patch.variables.action === 'pause'}
              onClick={() => {
                patch.mutate({ action: 'pause' });
              }}
            >
              <Pause className="size-4" aria-hidden />
              {t('scheduled.pause')}
            </Button>
          ) : null}
          {s.status === 'paused' ? (
            <Button
              size="sm"
              variant="secondary"
              busy={patch.isPending && patch.variables.action === 'resume'}
              onClick={() => {
                patch.mutate({ action: 'resume' });
              }}
            >
              <Play className="size-4" aria-hidden />
              {t('scheduled.resume')}
            </Button>
          ) : null}
          {s.status === 'awaiting_approval' && options.can.approve ? (
            <Button
              size="sm"
              busy={patch.isPending && patch.variables.action === 'approve'}
              onClick={() => {
                patch.mutate({ action: 'approve' });
              }}
            >
              {t('scheduled.approve')}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              if (window.confirm(t('scheduled.cancelConfirm', { title: s.contentTitle })))
                patch.mutate({ action: 'cancel' });
            }}
          >
            <X className="size-4" aria-hidden />
            {t('scheduled.cancel')}
          </Button>
        </div>
      ) : null}
      <ProblemNote error={patch.error} />
      {fieldError(patch.error, 'captions') ? (
        <p className="text-sm text-danger">{fieldError(patch.error, 'captions')}</p>
      ) : null}
      {patch.error instanceof ApiError &&
      patch.error.status === 409 &&
      patch.error.message.startsWith('Duplicate post') ? (
        <div>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              patch.mutate({ ...patch.variables, allowDuplicate: true });
            }}
          >
            {t('checks.again')}
          </Button>
        </div>
      ) : null}
    </li>
  );
}
