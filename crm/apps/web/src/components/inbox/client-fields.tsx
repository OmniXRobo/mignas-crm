'use client';

import type { ClientFieldKind, ClientFieldView } from '@flydesk/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useMe } from '@/lib/me';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { useRefreshInbox } from './hooks';

/** The business's own client details, in order (ADR 0044). */
export function useClientFields() {
  return useQuery({
    queryKey: ['inbox', 'client-fields'],
    queryFn: () => api<ClientFieldView[]>('/inbox/client-fields'),
    staleTime: 30_000,
  });
}

/**
 * A client's details: read-only, or a small form that saves the changed values in one request.
 * Used in the chat's contact panel and in a card's details on the client board.
 */
export function ClientDetails({
  conversationId,
  values,
  canEdit,
  headingId,
}: {
  conversationId: string;
  values: Record<string, string>;
  canEdit: boolean;
  headingId: string;
}) {
  const t = useTranslations('board');
  const tc = useTranslations('common');
  const me = useMe();
  const fields = useClientFields();
  const refresh = useRefreshInbox();
  const toast = useToast();
  const [draft, setDraft] = useState<Record<string, string>>(values);
  const [managing, setManaging] = useState(false);
  const key = JSON.stringify(values);
  useEffect(() => {
    setDraft(JSON.parse(key) as Record<string, string>);
  }, [key]);
  const list = fields.data ?? [];
  const changed = Object.fromEntries(
    list
      .filter((f) => (draft[f.id] ?? '').trim() !== (values[f.id] ?? ''))
      .map((f) => [f.id, (draft[f.id] ?? '').trim() || null]),
  );
  const save = useMutation({
    mutationFn: () =>
      api(`/inbox/conversations/${conversationId}/contact`, {
        method: 'PATCH',
        body: { fields: changed },
      }),
    onSuccess: () => {
      toast(t('detailsSaved'));
      void refresh();
    },
  });
  const canManage = me.can('conversation.assign');
  if (!list.length && !canManage) return null;
  const errors = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h3 id={headingId} className="font-semibold">
          {t('details')}
        </h3>
        {canManage ? (
          <button
            type="button"
            onClick={() => {
              setManaging(true);
            }}
            className="rounded px-2 py-1 text-sm text-link hover:bg-surface2"
          >
            {t('manageFields')}
          </button>
        ) : null}
      </div>
      {fields.isPending ? (
        <Spinner label={t('loading')} />
      ) : !list.length ? (
        <p className="text-sm text-muted">{t('noFieldsYet')}</p>
      ) : canEdit ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          {list.map((f) => (
            <Field key={f.id} label={f.label} error={errors[`fields.${f.id}`]}>
              {(p) =>
                f.kind === 'choice' ? (
                  <Select
                    {...p}
                    value={draft[f.id] ?? ''}
                    onChange={(e) => {
                      setDraft({ ...draft, [f.id]: e.target.value });
                    }}
                  >
                    <option value="">{t('notSet')}</option>
                    {/* Keep a value from before the choices changed, so saving doesn't drop it. */}
                    {values[f.id] && !f.options.includes(values[f.id] ?? '') ? (
                      <option value={values[f.id]}>{values[f.id]}</option>
                    ) : null}
                    {f.options.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Input
                    {...p}
                    value={draft[f.id] ?? ''}
                    onChange={(e) => {
                      setDraft({ ...draft, [f.id]: e.target.value });
                    }}
                    maxLength={200}
                    dir="auto"
                  />
                )
              }
            </Field>
          ))}
          {Object.keys(errors).length ? null : <ProblemNote error={save.error} />}
          {Object.keys(changed).length ? (
            <div className="flex justify-end gap-2">
              <Button
                variant="ghost"
                onClick={() => {
                  setDraft(values);
                }}
              >
                {tc('cancel')}
              </Button>
              <Button type="submit" busy={save.isPending}>
                {tc('save')}
              </Button>
            </div>
          ) : null}
        </form>
      ) : (
        <dl className="flex flex-col gap-2 text-sm">
          {list.map((f) => (
            <div key={f.id}>
              <dt className="text-muted">{f.label}</dt>
              <dd dir="auto">{values[f.id] ?? '—'}</dd>
            </div>
          ))}
        </dl>
      )}
      {managing ? (
        <ManageFieldsDialog
          onClose={() => {
            setManaging(false);
          }}
        />
      ) : null}
    </section>
  );
}

/** Add, rename, reorder and remove the client details (managers and above). */
export function ManageFieldsDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('board');
  const list = useClientFields();
  const refresh = useRefreshInbox();
  const toast = useToast();
  const [editing, setEditing] = useState<ClientFieldView | 'new' | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api(`/inbox/client-fields/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast(t('fieldDeleted'));
      void refresh();
    },
    onError: (e) => {
      toast(e.message, 'danger');
    },
  });
  const order = useMutation({
    mutationFn: (ids: string[]) =>
      api('/inbox/client-fields/order', { method: 'PUT', body: { ids } }),
    onSuccess: () => {
      void refresh();
    },
    onError: (e) => {
      toast(e.message, 'danger');
    },
  });
  const move = (from: number, to: number) => {
    const ids = (list.data ?? []).map((f) => f.id);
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
      title={t('manageFields')}
      description={t('manageFieldsHelp')}
    >
      {editing ? (
        <FieldForm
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
            <p className="text-sm text-muted">{t('noFieldsYet')}</p>
          ) : (
            <ol className="flex max-h-96 flex-col divide-y divide-line overflow-y-auto">
              {list.data.map((f, i) => (
                <li key={f.id} className="flex items-center gap-1.5 py-2">
                  <span className="min-w-0 flex-1 truncate text-sm" dir="auto">
                    {f.label}
                    <span className="ms-2 text-xs text-muted">
                      {t(`kind_${f.kind}`)}
                      {f.onCard ? ` · ${t('onCardTag')}` : ''}
                    </span>
                  </span>
                  <button
                    type="button"
                    disabled={i === 0 || order.isPending}
                    className="rounded p-1.5 text-muted hover:bg-surface2 disabled:opacity-30"
                    aria-label={t('moveUp', { name: f.label })}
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
                    aria-label={t('moveDown', { name: f.label })}
                    onClick={() => {
                      move(i, i + 1);
                    }}
                  >
                    <ArrowDown className="size-4" aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="rounded p-1.5 text-muted hover:bg-surface2"
                    aria-label={t('editField', { name: f.label })}
                    onClick={() => {
                      setEditing(f);
                    }}
                  >
                    <Pencil className="size-4" aria-hidden />
                  </button>
                  <button
                    type="button"
                    className="rounded p-1.5 text-danger hover:bg-surface2"
                    aria-label={t('deleteField', { name: f.label })}
                    onClick={() => {
                      if (window.confirm(t('confirmDeleteField', { name: f.label })))
                        remove.mutate(f.id);
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </li>
              ))}
            </ol>
          )}
          <Button
            variant="secondary"
            onClick={() => {
              setEditing('new');
            }}
          >
            <Plus className="size-4" aria-hidden />
            {t('addField')}
          </Button>
        </div>
      )}
    </Dialog>
  );
}

function FieldForm({ initial, onDone }: { initial: ClientFieldView | null; onDone: () => void }) {
  const t = useTranslations('board');
  const tc = useTranslations('common');
  const refresh = useRefreshInbox();
  const [label, setLabel] = useState(initial?.label ?? '');
  const [kind, setKind] = useState<ClientFieldKind>(initial?.kind ?? 'text');
  const [options, setOptions] = useState((initial?.options ?? []).join('\n'));
  const [onCard, setOnCard] = useState(initial?.onCard ?? true);
  const body = () => ({
    label,
    kind,
    options:
      kind === 'choice'
        ? options
            .split('\n')
            .map((o) => o.trim())
            .filter(Boolean)
        : [],
    onCard,
  });
  const save = useMutation({
    mutationFn: () =>
      initial
        ? api(`/inbox/client-fields/${initial.id}`, { method: 'PUT', body: body() })
        : api('/inbox/client-fields', { body: body() }),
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
      <Field label={t('fieldLabel')} error={errors.label} hint={t('fieldLabelHint')}>
        {(p) => (
          <Input
            {...p}
            value={label}
            onChange={(e) => {
              setLabel(e.target.value);
            }}
            maxLength={40}
            required
            dir="auto"
          />
        )}
      </Field>
      <Field label={t('fieldKind')}>
        {(p) => (
          <Select
            {...p}
            value={kind}
            onChange={(e) => {
              setKind(e.target.value === 'choice' ? 'choice' : 'text');
            }}
          >
            <option value="text">{t('kind_text')}</option>
            <option value="choice">{t('kind_choice')}</option>
          </Select>
        )}
      </Field>
      {kind === 'choice' ? (
        <Field label={t('fieldOptions')} error={errors.options} hint={t('fieldOptionsHint')}>
          {(p) => (
            <textarea
              {...p}
              value={options}
              onChange={(e) => {
                setOptions(e.target.value);
              }}
              rows={4}
              dir="auto"
              className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none"
            />
          )}
        </Field>
      ) : null}
      <label className="flex cursor-pointer items-start gap-3 text-sm">
        <input
          type="checkbox"
          checked={onCard}
          onChange={(e) => {
            setOnCard(e.target.checked);
          }}
          className="mt-0.5 size-4 accent-[var(--fd-primary)]"
        />
        <span>
          <span className="font-medium">{t('onCard')}</span>
          <span className="block text-muted">{t('onCardHint')}</span>
        </span>
      </label>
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
