'use client';

import type { RecurrenceInput, SocialLibraryOptions, SocialScheduleView } from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check as CheckIcon, Pause, Pencil, Play, Square } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { isoToZonedInput, useDates, zonedInputToIso } from '@/lib/format';
import { useToast } from '../../toast';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Card } from '../../ui/card';
import { Dialog } from '../../ui/dialog';
import { Field, Input } from '../../ui/field';
import { ProblemNote } from '../../ui/problem';
import { QueryState } from '../../ui/query-state';
import { TabBar } from '../../ui/tabs';
import { SCHEDULE_TONE, fieldError } from './common';
import { NextRuns, RecurrenceEditor, TargetPicker, type Targets, TimeZoneField } from './create';

type Filter = 'recurring' | 'live' | 'all';

const LIVE = new Set(['active', 'paused', 'awaiting_approval', 'draft']);

export function SchedulesTab({ options }: { options: SocialLibraryOptions }) {
  const t = useTranslations('socialManage');
  const [filter, setFilter] = useState<Filter>('recurring');
  const [editing, setEditing] = useState<SocialScheduleView | null>(null);
  const list = useQuery({
    queryKey: ['social', 'library', 'schedules'],
    queryFn: () => api<SocialScheduleView[]>('/social/library/schedules'),
  });
  const rows = (list.data ?? []).filter((s) =>
    filter === 'recurring' ? s.kind === 'recurring' : filter === 'live' ? LIVE.has(s.status) : true,
  );
  return (
    <div className="flex flex-col gap-4">
      <TabBar
        label={t('tab.recurring')}
        tabs={(['recurring', 'live', 'all'] as const).map((k) => ({
          key: k,
          label: t(`scheduleFilter.${k}`),
        }))}
        value={filter}
        onChange={setFilter}
      />
      <QueryState
        query={list}
        empty={
          list.data && rows.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted">{t('noSchedules')}</p>
          ) : undefined
        }
      >
        <div className="flex flex-col gap-3">
          {rows.map((s) => (
            <ScheduleCard
              key={s.id}
              schedule={s}
              options={options}
              onEdit={() => {
                setEditing(s);
              }}
            />
          ))}
        </div>
      </QueryState>
      {editing ? (
        <EditSchedule
          schedule={editing}
          options={options}
          onClose={() => {
            setEditing(null);
          }}
        />
      ) : null}
    </div>
  );
}

function ScheduleCard({
  schedule: s,
  options,
  onEdit,
}: {
  schedule: SocialScheduleView;
  options: SocialLibraryOptions;
  onEdit: () => void;
}) {
  const t = useTranslations('socialManage');
  const d = useDates();
  const qc = useQueryClient();
  const toast = useToast();
  const act = useMutation({
    mutationFn: (action: 'pause' | 'resume' | 'cancel' | 'approve') =>
      api(`/social/library/schedules/${s.id}`, {
        method: 'PATCH',
        body: { version: s.version, action },
      }),
    onSuccess: (_r, action) => {
      toast(t(`scheduleDone.${action}`));
      void qc.invalidateQueries({ queryKey: ['social'] });
    },
  });
  const names = [
    ...s.groupIds.map((id) => options.groups.find((g) => g.id === id)?.name),
    ...s.accountIds.map((id) => options.accounts.find((a) => a.id === id)?.name),
    ...s.destinationIds.map((id) => options.destinations.find((x) => x.id === id)?.name),
  ].filter(Boolean);
  // Facebook and LinkedIn groups live in the group library, not in the options list (ADR 0054).
  const groupTargets = s.destinationIds.filter(
    (id) => !options.destinations.some((x) => x.id === id),
  ).length;
  if (groupTargets > 0) names.push(t('groupTargets', { n: groupTargets }));
  const open = s.status !== 'cancelled' && s.status !== 'completed';
  return (
    <Card className="flex flex-col gap-2 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate font-semibold">{s.name ?? s.contentTitle}</h3>
        <Badge tone="neutral">{t(`kindOf.${s.kind}`)}</Badge>
        <Badge tone={SCHEDULE_TONE[s.status]}>{t(`scheduleStatus.${s.status}`)}</Badge>
      </div>
      {s.name && !s.rotation.length ? <p className="text-sm text-muted">{s.contentTitle}</p> : null}
      {s.rotation.length ? (
        <p className="text-sm text-muted">
          {t('rotationLine', {
            list: [s.contentTitle, ...s.rotation.map((r) => r.title || '…')].join(' → '),
          })}
        </p>
      ) : null}
      <p className="text-sm">{names.join(', ') || t('noTargets')}</p>
      <p className="text-sm text-muted">
        {s.recurrence
          ? t('ruleSummary', {
              freq: t(`freq.${s.recurrence.freq}`),
              n: s.recurrence.interval,
              times: s.recurrence.times.join(', '),
            })
          : s.startAt
            ? d.dateTime(s.startAt)
            : ''}
        {' · '}
        {s.timeZone}
      </p>
      <p className="text-sm text-muted">
        {t('runs', { n: s.runCount })}
        {s.recurrence?.maxRuns ? ` / ${String(s.recurrence.maxRuns)}` : ''}
        {s.nextRunAt ? ` · ${t('nextRun', { at: d.dateTime(s.nextRunAt) })}` : ''}
        {s.lastRunAt ? ` · ${t('lastRun', { at: d.relative(s.lastRunAt) })}` : ''}
      </p>
      {s.upcoming.length > 1 ? (
        <ul className="flex flex-wrap gap-1">
          {s.upcoming.slice(0, 6).map((u) => (
            <li key={u} className="rounded bg-surface2 px-1.5 py-0.5 text-xs">
              {d.dateTime(u)}
            </li>
          ))}
        </ul>
      ) : null}
      <ProblemNote error={act.error} />
      {open && options.can.create ? (
        <div className="flex flex-wrap gap-2">
          {s.status === 'awaiting_approval' && options.can.approve ? (
            <Button
              size="sm"
              busy={act.isPending}
              onClick={() => {
                act.mutate('approve');
              }}
            >
              <CheckIcon className="size-4" aria-hidden />
              {t('approve')}
            </Button>
          ) : null}
          {s.status === 'active' ? (
            <Button
              size="sm"
              variant="secondary"
              busy={act.isPending}
              onClick={() => {
                act.mutate('pause');
              }}
            >
              <Pause className="size-4" aria-hidden />
              {t('pause')}
            </Button>
          ) : null}
          {s.status === 'paused' ? (
            <Button
              size="sm"
              variant="secondary"
              busy={act.isPending}
              onClick={() => {
                act.mutate('resume');
              }}
            >
              <Play className="size-4" aria-hidden />
              {t('resume')}
            </Button>
          ) : null}
          <Button size="sm" variant="secondary" onClick={onEdit}>
            <Pencil className="size-4" aria-hidden />
            {t('edit')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            busy={act.isPending}
            onClick={() => {
              if (window.confirm(t('cancelConfirm'))) act.mutate('cancel');
            }}
          >
            <Square className="size-4" aria-hidden />
            {t('stop')}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

function EditSchedule({
  schedule: s,
  options,
  onClose,
}: {
  schedule: SocialScheduleView;
  options: SocialLibraryOptions;
  onClose: () => void;
}) {
  const t = useTranslations('socialManage');
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(s.name ?? '');
  const [timeZone, setTimeZone] = useState(s.timeZone);
  const [targets, setTargets] = useState<Targets>({
    accountIds: s.accountIds,
    destinationIds: s.destinationIds,
    groupIds: s.groupIds,
  });
  const [startLocal, setStartLocal] = useState(
    s.startAt ? isoToZonedInput(s.startAt, s.timeZone) : '',
  );
  const [rule, setRule] = useState<RecurrenceInput | null>(s.recurrence);
  const save = useMutation({
    mutationFn: () =>
      api(`/social/library/schedules/${s.id}`, {
        method: 'PATCH',
        body: {
          version: s.version,
          name: name.trim() || null,
          timeZone,
          ...targets,
          ...(s.kind === 'once' || s.kind === 'manual'
            ? { startAt: startLocal ? zonedInputToIso(startLocal, timeZone) : null }
            : {}),
          ...(rule ? { recurrence: rule } : {}),
        },
      }),
    onSuccess: () => {
      toast(t('saved'));
      void qc.invalidateQueries({ queryKey: ['social'] });
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('editSchedule')}
      description={s.contentTitle}
    >
      <div className="flex flex-col gap-3">
        <Field label={t('scheduleName')}>
          {(p) => (
            <Input
              {...p}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          )}
        </Field>
        <TimeZoneField value={timeZone} onChange={setTimeZone} error={save.error} />
        {s.kind === 'once' || s.kind === 'manual' ? (
          <Field label={t('dateTime')} error={fieldError(save.error, 'startAt')}>
            {(p) => (
              <Input
                {...p}
                type="datetime-local"
                value={startLocal}
                onChange={(e) => {
                  setStartLocal(e.target.value);
                }}
              />
            )}
          </Field>
        ) : null}
        {rule ? (
          <>
            <RecurrenceEditor value={rule} onChange={setRule} error={save.error} />
            <NextRuns
              rule={rule}
              timeZone={timeZone}
              minGap={options.settings.minIntervalMinutes}
            />
          </>
        ) : null}
        <TargetPicker
          options={options}
          value={targets}
          onChange={setTargets}
          error={fieldError(save.error, 'accountIds')}
        />
        {!options.can.approve && options.settings.requireApproval ? (
          <p className="text-xs text-muted">{t('editNeedsApproval')}</p>
        ) : null}
        <ProblemNote error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('close')}
          </Button>
          <Button
            busy={save.isPending}
            onClick={() => {
              save.mutate();
            }}
          >
            {t('save')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
