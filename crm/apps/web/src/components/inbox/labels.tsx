'use client';

import { LABEL_COLORS, type LabelColor, type LabelView } from '@flydesk/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Check, Pencil, Plus, Tag, Trash2 } from 'lucide-react';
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
import { useRefreshInbox } from './hooks';

/** Dot colours readable on both light and dark surfaces; the label text keeps the theme's colour. */
export const LABEL_SWATCH: Record<LabelColor, string> = {
  green: '#25A244',
  blue: '#2F80ED',
  amber: '#E2A400',
  red: '#E5484D',
  teal: '#0FA3A3',
  gray: '#8696A0',
  purple: '#8E4EC6',
  orange: '#F2711C',
};
const DOT = LABEL_SWATCH;

export function useLabels() {
  return useQuery({
    queryKey: ['inbox', 'labels'],
    queryFn: () => api<LabelView[]>('/inbox/labels'),
    staleTime: 30_000,
  });
}

export function LabelDot({ color }: { color: LabelColor }) {
  return (
    <span
      aria-hidden
      className="inline-block size-2 shrink-0 rounded-full"
      style={{ backgroundColor: DOT[color] }}
    />
  );
}

export function LabelChip({
  label,
  small,
}: {
  label: { name: string; color: LabelColor };
  small?: boolean;
}) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1 rounded-full border border-line bg-surface2 text-text',
        small ? 'px-1.5 py-px text-[0.6875rem]' : 'px-2 py-0.5 text-xs',
      )}
    >
      <LabelDot color={label.color} />
      <span className="truncate" dir="auto">
        {label.name}
      </span>
    </span>
  );
}

/** The labels on one chat, shown in the contact panel, with a button to change them. */
export function ChatLabels({
  conversationId,
  labels,
  canEdit,
}: {
  conversationId: string;
  labels: { id: string; name: string; color: LabelColor }[];
  canEdit: boolean;
}) {
  const t = useTranslations('inbox');
  const [open, setOpen] = useState(false);
  return (
    <section aria-labelledby="labels-h" className="flex flex-col gap-2 border-b border-line p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 id="labels-h" className="font-semibold">
          {t('labels')}
        </h3>
        {canEdit ? (
          <button
            type="button"
            onClick={() => {
              setOpen(true);
            }}
            className="rounded px-2 py-1 text-sm text-link hover:bg-surface2"
          >
            {t('editLabels')}
          </button>
        ) : null}
      </div>
      {labels.length ? (
        <ul className="flex flex-wrap gap-1.5">
          {labels.map((l) => (
            <li key={l.id}>
              <LabelChip label={l} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t('noLabelsOnChat')}</p>
      )}
      {open ? (
        <PickLabelsDialog
          conversationId={conversationId}
          current={labels.map((l) => l.id)}
          onClose={() => {
            setOpen(false);
          }}
        />
      ) : null}
    </section>
  );
}

function PickLabelsDialog({
  conversationId,
  current,
  onClose,
}: {
  conversationId: string;
  current: string[];
  onClose: () => void;
}) {
  const t = useTranslations('inbox');
  const tc = useTranslations('common');
  const me = useMe();
  const list = useLabels();
  const refresh = useRefreshInbox();
  const [picked, setPicked] = useState<string[]>(current);
  const [managing, setManaging] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      api(`/inbox/conversations/${conversationId}/labels`, {
        method: 'PUT',
        body: { labelIds: picked },
      }),
    onSuccess: () => {
      void refresh();
      onClose();
    },
  });
  if (managing)
    return (
      <ManageLabelsDialog
        onClose={() => {
          setManaging(false);
        }}
      />
    );
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('labelsTitle')}
      description={t('labelsHelp')}
    >
      <div className="flex flex-col gap-3">
        {list.isPending ? (
          <Spinner label={t('loading')} />
        ) : list.error ? (
          <ProblemNote error={list.error} />
        ) : list.data.length === 0 ? (
          <p className="text-sm text-muted">
            {me.can('conversation.assign') ? t('noLabelsYet') : t('noLabelsAskManager')}
          </p>
        ) : (
          <ul className="flex max-h-80 flex-col overflow-y-auto">
            {list.data.map((l) => (
              <li key={l.id}>
                <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-surface2">
                  <input
                    type="checkbox"
                    checked={picked.includes(l.id)}
                    onChange={(e) => {
                      const on = e.target.checked;
                      setPicked((xs) => (on ? [...xs, l.id] : xs.filter((x) => x !== l.id)));
                    }}
                    className="size-4 accent-[var(--fd-primary)]"
                  />
                  <LabelDot color={l.color} />
                  <span className="min-w-0 flex-1 truncate text-sm" dir="auto">
                    {l.name}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <ProblemNote error={save.error} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          {me.can('conversation.assign') ? (
            <button
              type="button"
              onClick={() => {
                setManaging(true);
              }}
              className="text-sm text-link hover:underline"
            >
              {t('manageLabels')}
            </button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              {tc('cancel')}
            </Button>
            <Button
              busy={save.isPending}
              onClick={() => {
                save.mutate();
              }}
            >
              {tc('save')}
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

/** Add, rename, recolour and remove the shared labels (managers, Owners, the Founder). */
export function ManageLabelsDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('inbox');
  const list = useLabels();
  const refresh = useRefreshInbox();
  const toast = useToast();
  const [editing, setEditing] = useState<LabelView | 'new' | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api(`/inbox/labels/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast(t('labelDeleted'));
      void refresh();
    },
    onError: (e) => {
      toast(e.message, 'danger');
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('manageLabels')}
      description={t('manageLabelsHelp')}
    >
      {editing ? (
        <LabelForm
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
            <p className="text-sm text-muted">{t('noLabelsYet')}</p>
          ) : (
            <ul className="flex max-h-96 flex-col divide-y divide-line overflow-y-auto">
              {list.data.map((l) => (
                <li key={l.id} className="flex items-center gap-2 py-2">
                  <LabelDot color={l.color} />
                  <span className="min-w-0 flex-1 truncate text-sm" dir="auto">
                    {l.name}
                  </span>
                  <span className="shrink-0 text-xs text-muted">
                    {t('labelOpenChats', { count: l.openChats })}
                  </span>
                  <button
                    type="button"
                    className="rounded p-1.5 text-muted hover:bg-surface2"
                    aria-label={t('editLabel', { name: l.name })}
                    onClick={() => {
                      setEditing(l);
                    }}
                  >
                    <Pencil className="size-4" aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="rounded p-1.5 text-danger hover:bg-surface2"
                    aria-label={t('deleteLabel', { name: l.name })}
                    onClick={() => {
                      if (window.confirm(t('confirmDeleteLabel', { name: l.name })))
                        remove.mutate(l.id);
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <Button
            variant="secondary"
            onClick={() => {
              setEditing('new');
            }}
          >
            <Plus className="size-4" aria-hidden />
            {t('addLabel')}
          </Button>
        </div>
      )}
    </Dialog>
  );
}

function LabelForm({ initial, onDone }: { initial: LabelView | null; onDone: () => void }) {
  const t = useTranslations('inbox');
  const tc = useTranslations('common');
  const refresh = useRefreshInbox();
  const [name, setName] = useState(initial?.name ?? '');
  const [color, setColor] = useState<LabelColor>(initial?.color ?? 'green');
  const save = useMutation({
    mutationFn: () =>
      initial
        ? api(`/inbox/labels/${initial.id}`, { method: 'PUT', body: { name, color } })
        : api('/inbox/labels', { body: { name, color } }),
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
      <Field label={t('labelName')} error={errors.name} hint={t('labelNameHint')}>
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
              style={{ backgroundColor: DOT[c] }}
            >
              {color === c ? <Check className="size-4 text-white" aria-hidden /> : null}
            </button>
          ))}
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

/** The chat list's filter: all chats, or only those with one label. */
export function LabelFilter({
  value,
  onChange,
}: {
  value: string;
  onChange: (id: string) => void;
}) {
  const t = useTranslations('inbox');
  const me = useMe();
  const list = useLabels();
  const [managing, setManaging] = useState(false);
  const labels = list.data ?? [];
  const canManage = me.can('conversation.assign');
  if (!labels.length && !canManage) return null;
  return (
    <div className="flex items-center gap-1.5">
      <Tag className="size-4 shrink-0 text-muted" aria-hidden />
      <label className="sr-only" htmlFor="inbox-label">
        {t('labelFilter')}
      </label>
      <select
        id="inbox-label"
        value={labels.some((l) => l.id === value) ? value : ''}
        onChange={(e) => {
          if (e.target.value === '__manage') setManaging(true);
          else onChange(e.target.value);
        }}
        className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-sm focus:border-primary focus:outline-none"
      >
        <option value="">{t('allLabels')}</option>
        {labels.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name} ({l.openChats})
          </option>
        ))}
        {canManage ? <option value="__manage">{t('manageLabelsOption')}</option> : null}
      </select>
      {managing ? (
        <ManageLabelsDialog
          onClose={() => {
            setManaging(false);
          }}
        />
      ) : null}
    </div>
  );
}
