'use client';

import {
  type ClientStatusView,
  LABEL_COLORS,
  type LabelColor,
  PIPELINE_STAGES,
  type PipelineStage,
} from '@flydesk/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Check, CircleDot, Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useMe } from '@/lib/me';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { Field, Input } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { StageBadge, STAGE_ICON, STAGE_SWATCH } from '../pipeline/pipeline';
import { useRefreshInbox } from './hooks';
import { LABEL_SWATCH, LabelDot } from './labels';

/** Same palette as labels, so the colours read the same in light and dark. */
const SWATCH = LABEL_SWATCH;

/** The business's own list of client statuses, in order (ADR 0037). */
export function useClientStatuses() {
  return useQuery({
    queryKey: ['inbox', 'client-statuses'],
    queryFn: () => api<ClientStatusView[]>('/inbox/client-statuses'),
    staleTime: 30_000,
  });
}

export function StatusChip({
  status,
  small,
}: {
  status: { name: string; color: LabelColor };
  small?: boolean;
}) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1 rounded-md font-medium text-text',
        small ? 'px-1.5 py-px text-[0.6875rem]' : 'px-2 py-0.5 text-xs',
      )}
      style={{ backgroundColor: `${SWATCH[status.color]}26` }}
    >
      <LabelDot color={status.color} />
      <span className="truncate" dir="auto">
        {status.name}
      </span>
    </span>
  );
}

/** The client's status in the contact panel: a picker that saves at once. */
export function ChatClientStatus({
  conversationId,
  status,
  canEdit,
}: {
  conversationId: string;
  status: { id: string; name: string; color: LabelColor } | null;
  canEdit: boolean;
}) {
  const t = useTranslations('inbox');
  const me = useMe();
  const list = useClientStatuses();
  const refresh = useRefreshInbox();
  const toast = useToast();
  const [managing, setManaging] = useState(false);
  const save = useMutation({
    mutationFn: (statusId: string | null) =>
      api(`/inbox/conversations/${conversationId}/contact`, {
        method: 'PATCH',
        body: { statusId },
      }),
    onSuccess: () => {
      void refresh();
    },
    onError: (e) => {
      toast(e.message, 'danger');
    },
  });
  const statuses = list.data ?? [];
  const canManage = me.can('conversation.assign');
  if (!statuses.length && !status && !canManage) return null;
  return (
    <section aria-labelledby="cstatus-h" className="flex flex-col gap-2 border-b border-line p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 id="cstatus-h" className="font-semibold">
          {t('clientStatus')}
        </h3>
        {canManage ? (
          <button
            type="button"
            onClick={() => {
              setManaging(true);
            }}
            className="rounded px-2 py-1 text-sm text-link hover:bg-surface2"
          >
            {t('manageStatuses')}
          </button>
        ) : null}
      </div>
      {canEdit && statuses.length ? (
        <div className="flex items-center gap-2">
          {status ? <LabelDot color={status.color} /> : null}
          <label className="sr-only" htmlFor="cstatus-pick">
            {t('clientStatus')}
          </label>
          <select
            id="cstatus-pick"
            value={status?.id ?? ''}
            disabled={save.isPending}
            onChange={(e) => {
              save.mutate(e.target.value || null);
            }}
            className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-sm focus:border-primary focus:outline-none"
          >
            <option value="">{t('noStatus')}</option>
            {statuses.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          {save.isPending ? <Spinner label={t('savingStatus')} /> : null}
        </div>
      ) : status ? (
        <div>
          <StatusChip status={status} />
        </div>
      ) : (
        <p className="text-sm text-muted">{statuses.length ? t('noStatus') : t('noStatusesYet')}</p>
      )}
      {managing ? (
        <ManageStatusesDialog
          onClose={() => {
            setManaging(false);
          }}
        />
      ) : null}
    </section>
  );
}

/** Add, rename, recolour, reorder and remove the client statuses (managers and above). */
export function ManageStatusesDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('inbox');
  const list = useClientStatuses();
  const refresh = useRefreshInbox();
  const toast = useToast();
  const tp = useTranslations('pipeline');
  const [editing, setEditing] = useState<ClientStatusView | 'new' | null>(null);
  const preset = useMutation({
    mutationFn: () =>
      api<{ added: number }>('/inbox/client-statuses/brokerage', { method: 'POST' }),
    onSuccess: (r) => {
      toast(tp('brokerageAdded', { count: r.added }));
      void refresh();
    },
    onError: (e) => {
      toast(e.message, 'danger');
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/inbox/client-statuses/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast(t('statusDeleted'));
      void refresh();
    },
    onError: (e) => {
      toast(e.message, 'danger');
    },
  });
  const order = useMutation({
    mutationFn: (ids: string[]) =>
      api('/inbox/client-statuses/order', { method: 'PUT', body: { ids } }),
    onSuccess: () => {
      void refresh();
    },
    onError: (e) => {
      toast(e.message, 'danger');
    },
  });
  const move = (from: number, to: number) => {
    const ids = (list.data ?? []).map((s) => s.id);
    const [id] = ids.splice(from, 1);
    if (!id) return;
    ids.splice(to, 0, id);
    order.mutate(ids);
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('manageStatuses')}
      description={t('manageStatusesHelp')}
    >
      {editing ? (
        <StatusForm
          initial={editing === 'new' ? null : editing}
          onDone={() => {
            setEditing(null);
          }}
        />
      ) : (
        <div className="flex flex-col gap-3">
          {list.isPending ? (
            <Spinner label={t('loading')} />
          ) : list.error ? (
            <ProblemNote error={list.error} />
          ) : list.data.length === 0 ? (
            <p className="text-sm text-muted">{t('noStatusesYet')}</p>
          ) : (
            <ol className="flex max-h-96 flex-col divide-y divide-line overflow-y-auto">
              {list.data.map((s, i) => (
                <li key={s.id} className="flex items-center gap-1.5 py-2">
                  <LabelDot color={s.color} />
                  <span className="min-w-0 flex-1 truncate text-sm" dir="auto">
                    {s.name}
                  </span>
                  <StageBadge stage={s.stage} small />
                  <span className="shrink-0 text-xs text-muted">
                    {t('statusClients', { count: s.clients })}
                  </span>
                  <button
                    type="button"
                    disabled={i === 0 || order.isPending}
                    className="rounded p-1.5 text-muted hover:bg-surface2 disabled:opacity-30"
                    aria-label={t('moveUp', { name: s.name })}
                    onClick={() => {
                      move(i, i - 1);
                    }}
                  >
                    <ArrowUp className="size-4" aria-hidden />
                  </button>
                  <button
                    type="button"
                    disabled={i === list.data.length - 1 || order.isPending}
                    className="rounded p-1.5 text-muted hover:bg-surface2 disabled:opacity-30"
                    aria-label={t('moveDown', { name: s.name })}
                    onClick={() => {
                      move(i, i + 1);
                    }}
                  >
                    <ArrowDown className="size-4" aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="rounded p-1.5 text-muted hover:bg-surface2"
                    aria-label={t('editStatus', { name: s.name })}
                    onClick={() => {
                      setEditing(s);
                    }}
                  >
                    <Pencil className="size-4" aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="rounded p-1.5 text-danger hover:bg-surface2"
                    aria-label={t('deleteStatus', { name: s.name })}
                    onClick={() => {
                      if (window.confirm(t('confirmDeleteStatus', { name: s.name })))
                        remove.mutate(s.id);
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </li>
              ))}
            </ol>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                setEditing('new');
              }}
            >
              <Plus className="size-4" aria-hidden />
              {t('addStatus')}
            </Button>
            <Button
              variant="ghost"
              busy={preset.isPending}
              onClick={() => {
                preset.mutate();
              }}
            >
              {tp('addBrokerage')}
            </Button>
          </div>
          <p className="text-xs text-muted">{tp('addBrokerageHelp')}</p>
        </div>
      )}
    </Dialog>
  );
}

function StatusForm({ initial, onDone }: { initial: ClientStatusView | null; onDone: () => void }) {
  const t = useTranslations('inbox');
  const tc = useTranslations('common');
  const refresh = useRefreshInbox();
  const [name, setName] = useState(initial?.name ?? '');
  const [color, setColor] = useState<LabelColor>(initial?.color ?? 'blue');
  const tp = useTranslations('pipeline');
  const [stage, setStage] = useState<PipelineStage>(initial?.stage ?? 'open');
  const save = useMutation({
    mutationFn: () =>
      initial
        ? api(`/inbox/client-statuses/${initial.id}`, {
            method: 'PUT',
            body: { name, color, stage },
          })
        : api('/inbox/client-statuses', { body: { name, color, stage } }),
    onSuccess: () => {
      void refresh();
      onDone();
    },
  });
  const errors = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Field label={t('statusName')} error={errors.name} hint={t('statusNameHint')}>
        {(p) => (
          <Input
            {...p}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
            maxLength={40}
            required
            dir="auto"
          />
        )}
      </Field>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-sm font-medium">{t('labelColor')}</legend>
        <div className="flex flex-wrap gap-2">
          {LABEL_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={color === c}
              aria-label={t(`color_${c}`)}
              title={t(`color_${c}`)}
              onClick={() => {
                setColor(c);
              }}
              className={cn(
                'flex size-8 items-center justify-center rounded-full border-2',
                color === c ? 'border-text' : 'border-transparent',
              )}
              style={{ backgroundColor: SWATCH[c] }}
            >
              {color === c ? <Check className="size-4 text-white" aria-hidden /> : null}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-sm font-medium">{tp('stage')}</legend>
        <p className="-mt-1 mb-1 text-sm text-muted">{tp('stageHelp')}</p>
        <div className="grid grid-cols-2 gap-2">
          {PIPELINE_STAGES.map((s) => {
            const Icon = STAGE_ICON[s];
            return (
              <button
                key={s}
                type="button"
                aria-pressed={stage === s}
                onClick={() => {
                  setStage(s);
                }}
                className={cn(
                  'flex items-start gap-2 rounded-lg border p-2.5 text-start text-sm',
                  stage === s ? 'border-text bg-surface2' : 'border-line hover:bg-surface2',
                )}
              >
                <Icon
                  className="mt-0.5 size-4 shrink-0"
                  style={{ color: STAGE_SWATCH[s] }}
                  aria-hidden
                />
                <span>
                  <span className="block font-medium">{tp(`stage_${s}`)}</span>
                  <span className="block text-xs text-muted">{tp(`stageHint_${s}`)}</span>
                </span>
              </button>
            );
          })}
        </div>
      </fieldset>
      {Object.keys(errors).length ? null : <ProblemNote error={save.error} />}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>
          {tc('cancel')}
        </Button>
        <Button type="submit" busy={save.isPending}>
          {tc('save')}
        </Button>
      </div>
    </form>
  );
}

/** The chat list's status filter: all, one status, or clients with none. */
export function StatusFilter({
  value,
  onChange,
}: {
  value: string;
  onChange: (id: string) => void;
}) {
  const t = useTranslations('inbox');
  const list = useClientStatuses();
  const statuses = list.data ?? [];
  if (!statuses.length) return null;
  return (
    <div className="flex items-center gap-1.5">
      <CircleDot className="size-4 shrink-0 text-muted" aria-hidden />
      <label className="sr-only" htmlFor="inbox-status">
        {t('clientStatusFilter')}
      </label>
      <select
        id="inbox-status"
        value={value === 'none' || statuses.some((s) => s.id === value) ? value : ''}
        onChange={(e) => {
          onChange(e.target.value);
        }}
        className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-sm focus:border-primary focus:outline-none"
      >
        <option value="">{t('allClientStatuses')}</option>
        {statuses.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name} ({s.clients})
          </option>
        ))}
        <option value="none">{t('noStatus')}</option>
      </select>
    </div>
  );
}
