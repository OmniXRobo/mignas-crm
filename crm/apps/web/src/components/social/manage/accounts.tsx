'use client';

import {
  MANUAL_DESTINATION_KINDS,
  isGroupKind,
  type ManualDestinationKind,
  type ManualDestinationView,
  type ManualTaskView,
  type SocialLibraryOptions,
  type SocialPublishingSettings,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Copy, Download, ExternalLink, Pencil, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { isoToZonedInput, useDates, zonedInputToIso } from '@/lib/format';
import { useToast } from '../../toast';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Card } from '../../ui/card';
import { Dialog } from '../../ui/dialog';
import { Field, Input, Select } from '../../ui/field';
import { ProblemNote } from '../../ui/problem';
import { QueryState } from '../../ui/query-state';
import { Check, TabBar } from '../../ui/tabs';
import { PlatformIcon } from '../platform';
import { OPTIONS_KEY, fieldError, mediaUrl } from './common';
import { TimeZoneField } from './create';

export function AccountsTab({ options }: { options: SocialLibraryOptions }) {
  const t = useTranslations('socialManage');
  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{t('connectedAccounts')}</h2>
          <Link href="/settings/social" className="text-sm font-medium text-link">
            {t('connectAccounts')}
          </Link>
        </div>
        {options.accounts.length === 0 ? (
          <p className="text-sm text-muted">{t('noAccountsShort')}</p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {options.accounts.map((a) => (
              <li key={a.id} className="flex items-center gap-2 text-sm">
                <PlatformIcon platform={a.platform} className="size-7" />
                <span className="min-w-0 flex-1 truncate">{a.name}</span>
                <Badge tone={a.publish ? 'success' : 'warning'}>
                  {a.publish ? t('automatic') : t('manualOnly')}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <TasksCard />
      <DestinationsCard options={options} />
      {options.can.manage ? <RulesCard settings={options.settings} /> : null}
    </div>
  );
}

const TASK_TABS = ['pending', 'held', 'done', 'rejected', 'skipped', 'all'] as const;

function TasksCard() {
  const t = useTranslations('socialManage');
  const [status, setStatus] = useState<(typeof TASK_TABS)[number]>('pending');
  const tasks = useQuery({
    queryKey: ['social', 'library', 'tasks', status],
    queryFn: () => api<ManualTaskView[]>(`/social/library/tasks?status=${status}`),
    refetchInterval: 60_000,
  });
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-semibold">{t('tasks')}</h2>
      <p className="text-sm text-muted">{t('tasksHelp')}</p>
      <TabBar
        label={t('tasks')}
        tabs={TASK_TABS.map((k) => ({
          key: k,
          label: t(`taskStatus.${k}`),
        }))}
        value={status}
        onChange={setStatus}
      />
      <QueryState
        query={tasks}
        empty={
          tasks.data?.length === 0 ? (
            <p className="text-sm text-muted">{t('noTasks')}</p>
          ) : undefined
        }
      >
        <ul className="flex flex-col gap-3">
          {tasks.data?.map((task) => (
            <TaskItem key={task.id} task={task} />
          ))}
        </ul>
      </QueryState>
    </Card>
  );
}

/** Where to post when the task has no address of its own. */
const PLATFORM_HOME: Record<string, string | undefined> = {
  linkedin: 'https://www.linkedin.com/feed/',
  linkedin_profile: 'https://www.linkedin.com/feed/',
  snapchat: 'https://www.snapchat.com/',
  tiktok: 'https://www.tiktok.com/upload',
  youtube: 'https://studio.youtube.com/',
  x: 'https://x.com/compose/post',
  instagram: 'https://www.instagram.com/',
  facebook: 'https://www.facebook.com/',
  pinterest: 'https://www.pinterest.com/pin-creation-tool/',
};

/**
 * One post to publish by hand (ADR 0051, 0074): why the CRM does not send it itself, what to do in
 * order, the text and files ready to use, and where to say it is posted.
 */
export function TaskItem({ task }: { task: ManualTaskView }) {
  const t = useTranslations('socialManage');
  const d = useDates();
  const qc = useQueryClient();
  const toast = useToast();
  const [postedUrl, setPostedUrl] = useState(task.postedUrl ?? '');
  const [problem, setProblem] = useState<'' | 'warning' | 'restriction'>('');
  const [moving, setMoving] = useState(false);
  const [newTime, setNewTime] = useState(() => isoToZonedInput(task.dueAt, d.timeZone));
  const group = isGroupKind(task.kind);
  const waiting = task.status === 'pending';
  const openUrl = task.destinationUrl ?? PLATFORM_HOME[task.kind] ?? null;
  const reschedule = useMutation({
    mutationFn: () =>
      api<{ dueAt: string }>(`/social/library/tasks/${task.id}/reschedule`, {
        body: { dueAt: zonedInputToIso(newTime, d.timeZone) },
      }),
    onSuccess: (r) => {
      toast(t('rescheduled', { at: d.dateTime(r.dueAt) }));
      setMoving(false);
      void qc.invalidateQueries({ queryKey: ['social'] });
    },
  });
  const update = useMutation({
    mutationFn: (status: 'done' | 'moderation' | 'skipped' | 'pending' | 'rejected') =>
      api(`/social/library/tasks/${task.id}`, {
        method: 'PATCH',
        body: {
          status,
          postedUrl: postedUrl.trim() || null,
          note: null,
          problem: problem || null,
        },
      }),
    onSuccess: () => {
      toast(t('saved'));
      void qc.invalidateQueries({ queryKey: ['social'] });
    },
  });
  const copy = () => {
    void navigator.clipboard.writeText(task.caption).then(() => {
      toast(t('copied'));
    });
  };
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 font-medium">
          {task.destinationName} · {task.contentTitle ?? t('untitled')}
        </p>
        {task.score !== null ? (
          <Badge tone="neutral">{t('taskScore', { n: task.score })}</Badge>
        ) : null}
        <Badge
          tone={
            task.status === 'pending'
              ? 'warning'
              : task.status === 'held' || task.status === 'rejected'
                ? 'danger'
                : 'neutral'
          }
        >
          {t(`taskStatus.${task.status}`)}
        </Badge>
      </div>
      <p className="text-xs text-muted">
        {t('due', { at: d.dateTime(task.dueAt) })}
        {task.refCode ? ` · ${t('taskRef', { ref: task.refCode })}` : ''}
      </p>
      <div className="flex flex-col gap-1 rounded-lg border border-line p-2 text-sm">
        <p>
          <span className="font-medium">{t('manualSteps.why')}</span> {task.reason}
        </p>
        {waiting ? (
          <>
            <p className="font-medium">{t('manualSteps.steps')}</p>
            <ol className="ms-5 list-decimal text-muted">
              <li>{t('manualSteps.copy')}</li>
              {task.media.length ? (
                <li>{t('manualSteps.files', { n: task.media.length })}</li>
              ) : (
                <li>{t('manualSteps.noFiles')}</li>
              )}
              <li>
                {t.has(`manualSteps.open.${task.kind}`)
                  ? t(`manualSteps.open.${task.kind}`)
                  : t('manualSteps.open.other', { name: task.destinationName })}
              </li>
              <li>{t('manualSteps.done')}</li>
            </ol>
          </>
        ) : null}
      </div>
      {group ? (
        <p className="text-xs">
          {task.identityName ? t('postAs', { name: task.identityName }) : t('postAsAnyone')}
        </p>
      ) : null}
      {task.status === 'held' ? <p className="text-xs text-danger">{t('taskHeld')}</p> : null}
      {task.problem ? (
        <p className="text-xs text-danger">{t(`taskProblem.${task.problem}`)}</p>
      ) : null}
      <p className="max-h-32 overflow-y-auto rounded bg-surface2 p-2 text-sm whitespace-pre-line">
        {task.caption}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={copy}>
          <Copy className="size-4" aria-hidden />
          {t('copyCaption')}
        </Button>
        {task.media.map((m, i) => (
          <a
            key={m.id}
            href={mediaUrl(m.id, true)}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-line px-3 text-sm"
          >
            <Download className="size-4" aria-hidden />
            {t('downloadFile', { n: i + 1 })}
          </a>
        ))}
        {openUrl ? (
          <a
            href={openUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-line px-3 text-sm text-link"
          >
            <ExternalLink className="size-4" aria-hidden />
            {t('openDestination')}
          </a>
        ) : null}
      </div>
      {task.status === 'pending' || task.status === 'held' ? (
        moving ? (
          <div className="flex flex-wrap items-end gap-2">
            <Field label={t('newTime')} error={fieldError(reschedule.error, 'dueAt')}>
              {(p) => (
                <Input
                  {...p}
                  type="datetime-local"
                  value={newTime}
                  onChange={(e) => {
                    setNewTime(e.target.value);
                  }}
                />
              )}
            </Field>
            <Button
              size="sm"
              busy={reschedule.isPending}
              disabled={!newTime}
              onClick={() => {
                reschedule.mutate();
              }}
            >
              {t('reschedule')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setMoving(false);
                reschedule.reset();
              }}
            >
              {t('cancel')}
            </Button>
          </div>
        ) : (
          <div>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setMoving(true);
              }}
            >
              <CalendarClock className="size-4" aria-hidden />
              {t('reschedule')}
            </Button>
          </div>
        )
      ) : null}
      {task.status === 'pending' || task.status === 'moderation' ? (
        <div className="flex flex-wrap items-end gap-2">
          <Field label={t('postedUrl')} error={fieldError(update.error, 'postedUrl')}>
            {(p) => (
              <Input
                {...p}
                type="url"
                placeholder="https://"
                value={postedUrl}
                onChange={(e) => {
                  setPostedUrl(e.target.value);
                }}
                className="sm:w-80"
              />
            )}
          </Field>
          <Button
            size="sm"
            busy={update.isPending}
            onClick={() => {
              update.mutate('done');
            }}
          >
            {t('markPosted')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            busy={update.isPending}
            onClick={() => {
              update.mutate('skipped');
            }}
          >
            {t('skip')}
          </Button>
          {group && task.status === 'pending' ? (
            <>
              <Button
                size="sm"
                variant="secondary"
                busy={update.isPending}
                onClick={() => {
                  update.mutate('moderation');
                }}
              >
                {t('markModeration')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                busy={update.isPending}
                onClick={() => {
                  update.mutate('rejected');
                }}
              >
                {t('markRejected')}
              </Button>
              <Field label={t('taskProblemLabel')} hint={t('taskProblemHint')}>
                {(p) => (
                  <Select
                    {...p}
                    value={problem}
                    onChange={(e) => {
                      setProblem(e.target.value as typeof problem);
                    }}
                  >
                    <option value="">{t('taskProblem.none')}</option>
                    <option value="warning">{t('taskProblem.warning')}</option>
                    <option value="restriction">{t('taskProblem.restriction')}</option>
                  </Select>
                )}
              </Field>
            </>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-muted">
          {task.doneAt ? d.dateTime(task.doneAt) : ''}
          {task.postedUrl ? (
            <>
              {' · '}
              <a href={task.postedUrl} target="_blank" rel="noreferrer" className="text-link">
                {t('open')}
              </a>
            </>
          ) : null}
        </p>
      )}
      <ProblemNote error={update.error ?? reschedule.error} />
    </li>
  );
}

export function DestinationsCard({ options }: { options: SocialLibraryOptions }) {
  const t = useTranslations('socialManage');
  const qc = useQueryClient();
  const [editing, setEditing] = useState<ManualDestinationView | 'new' | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api(`/social/library/destinations/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: OPTIONS_KEY });
    },
  });
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{t('manualDestinations')}</h2>
        {options.can.manage ? (
          <Button
            size="sm"
            onClick={() => {
              setEditing('new');
            }}
          >
            <Plus className="size-4" aria-hidden />
            {t('newDestination')}
          </Button>
        ) : null}
      </div>
      <p className="text-sm text-muted">{t('destinationsHelp')}</p>
      <p className="text-sm">
        <Link href="/social/manage?tab=grouplib" className="text-link">
          {t('groupsMoved')}
        </Link>
      </p>
      <ProblemNote error={remove.error} />
      {options.destinations.length === 0 ? (
        <p className="text-sm text-muted">{t('noDestinations')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {options.destinations.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center gap-2 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{x.name}</p>
                <p className="text-xs text-muted">
                  {t(`kind.${x.kind}`)} · {t(`kindReason.${x.kind}`)}
                </p>
              </div>
              {!x.enabled ? <Badge>{t('off')}</Badge> : null}
              {options.can.manage ? (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t('edit')}
                    onClick={() => {
                      setEditing(x);
                    }}
                  >
                    <Pencil className="size-4" aria-hidden />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t('delete')}
                    onClick={() => {
                      if (window.confirm(t('deleteDestinationConfirm'))) remove.mutate(x.id);
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <DestinationDialog
          destination={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
        />
      ) : null}
    </Card>
  );
}

function DestinationDialog({
  destination,
  onClose,
}: {
  destination: ManualDestinationView | null;
  onClose: () => void;
}) {
  const t = useTranslations('socialManage');
  const qc = useQueryClient();
  const [kind, setKind] = useState<ManualDestinationKind>(destination?.kind ?? 'linkedin_profile');
  const [name, setName] = useState(destination?.name ?? '');
  const [url, setUrl] = useState(destination?.url ?? '');
  const [brand, setBrand] = useState(destination?.brand ?? '');
  const [notes, setNotes] = useState(destination?.notes ?? '');
  const [enabled, setEnabled] = useState(destination?.enabled ?? true);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        kind,
        name,
        url,
        brand: brand.trim() || null,
        notes: notes.trim() || null,
        enabled,
      };
      return destination
        ? api(`/social/library/destinations/${destination.id}`, { method: 'PUT', body })
        : api('/social/library/destinations', { body });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: OPTIONS_KEY });
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={destination ? t('editDestination') : t('newDestination')}
    >
      <div className="flex flex-col gap-3">
        <Field label={t('destinationKind')} hint={t(`kindReason.${kind}`)}>
          {(p) => (
            <Select
              {...p}
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as ManualDestinationKind);
              }}
            >
              {MANUAL_DESTINATION_KINDS.filter(
                (k) => !isGroupKind(k) || k === destination?.kind,
              ).map((k) => (
                <option key={k} value={k}>
                  {t(`kind.${k}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('destinationName')} error={fieldError(save.error, 'name')}>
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
        <Field label={t('destinationUrl')} error={fieldError(save.error, 'url')}>
          {(p) => (
            <Input
              {...p}
              type="url"
              placeholder="https://"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('brand')}>
          {(p) => (
            <Input
              {...p}
              value={brand}
              onChange={(e) => {
                setBrand(e.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('notes')}>
          {(p) => (
            <Input
              {...p}
              value={notes}
              onChange={(e) => {
                setNotes(e.target.value);
              }}
            />
          )}
        </Field>
        <Check checked={enabled} onChange={setEnabled} label={t('enabled')} />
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

/** Posting rules: gap between posts, posts per day, repeats, catch-up and approval. */
export function RulesCard({ settings }: { settings: SocialPublishingSettings }) {
  const t = useTranslations('socialManage');
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState(settings);
  const save = useMutation({
    mutationFn: () => api('/social/library/settings', { method: 'PUT', body: v }),
    onSuccess: () => {
      toast(t('saved'));
      void qc.invalidateQueries({ queryKey: OPTIONS_KEY });
    },
  });
  const num = (
    k: 'minIntervalMinutes' | 'maxPostsPerDay' | 'duplicateWindowHours' | 'catchUpMinutes',
  ) => (
    <Field label={t(`rules.${k}`)} hint={t(`rules.${k}Hint`)} error={fieldError(save.error, k)}>
      {(p) => (
        <Input
          {...p}
          type="number"
          min={0}
          value={v[k]}
          onChange={(e) => {
            setV({ ...v, [k]: Number(e.target.value) });
          }}
        />
      )}
    </Field>
  );
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-semibold">{t('rules.title')}</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        {num('minIntervalMinutes')}
        {num('maxPostsPerDay')}
        {num('duplicateWindowHours')}
        {num('catchUpMinutes')}
        <TimeZoneField
          value={v.timeZone}
          onChange={(z) => {
            setV({ ...v, timeZone: z });
          }}
          error={save.error}
        />
      </div>
      <Check
        checked={v.requireApproval}
        onChange={(b) => {
          setV({ ...v, requireApproval: b });
        }}
        label={t('rules.requireApproval')}
      />
      <ProblemNote error={save.error} />
      <Button
        className="self-end"
        busy={save.isPending}
        onClick={() => {
          save.mutate();
        }}
      >
        {t('save')}
      </Button>
    </Card>
  );
}
