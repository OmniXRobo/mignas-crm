'use client';

import type { QuickReplyView } from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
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

export function useQuickReplies() {
  return useQuery({
    queryKey: ['inbox', 'quick-replies'],
    queryFn: () => api<QuickReplyView[]>('/inbox/quick-replies'),
    staleTime: 60_000,
  });
}

/** Fills {name} with the customer's first name, as WhatsApp Business does with its variables. */
export function fillQuickReply(body: string, contactName: string): string {
  const first = contactName.trim().split(/\s+/)[0] ?? '';
  return body.replace(/\{name\}/gi, first);
}

/** Matches for "/sho…" typed at the start of the message box. */
export function matchQuickReplies(list: QuickReplyView[], typed: string): QuickReplyView[] {
  const q = typed.slice(1).toLowerCase();
  return list
    .filter((r) => r.shortcut.startsWith(q) || (q.length > 1 && r.body.toLowerCase().includes(q)))
    .slice(0, 8);
}

/** The pop-up list above the message box. */
export function QuickReplyPopup({
  items,
  active,
  onPick,
  onManage,
}: {
  items: QuickReplyView[];
  active: number;
  onPick: (r: QuickReplyView) => void;
  onManage: (() => void) | null;
}) {
  const t = useTranslations('inbox');
  return (
    <div className="absolute inset-x-2 bottom-full mb-2 max-h-72 overflow-y-auto rounded-lg border border-line bg-surface shadow-lg">
      <p className="border-b border-line px-3 py-2 text-xs font-medium text-muted">
        {t('quickReplies')}
      </p>
      {items.length === 0 ? (
        <p className="px-3 py-3 text-sm text-muted">{t('noQuickReplies')}</p>
      ) : (
        <ul role="listbox" id="quick-replies" aria-label={t('quickReplies')}>
          {items.map((r, i) => (
            <li
              key={r.id}
              id={`qr-${r.id}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault();
                onPick(r);
              }}
              className={cn(
                'cursor-pointer px-3 py-2 text-sm',
                i === active ? 'bg-surface2' : 'hover:bg-surface2/60',
              )}
            >
              <span className="font-medium text-link">/{r.shortcut}</span>
              <span className="block truncate text-muted" dir="auto">
                {r.body}
              </span>
            </li>
          ))}
        </ul>
      )}
      {onManage ? (
        <button
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            onManage();
          }}
          className="w-full border-t border-line px-3 py-2 text-start text-sm text-link hover:bg-surface2"
        >
          {t('manageQuickReplies')}
        </button>
      ) : null}
    </div>
  );
}

/** Add, change and remove the shared quick replies (managers, Owners, the Founder). */
export function QuickRepliesDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('inbox');
  const me = useMe();
  const list = useQuickReplies();
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<QuickReplyView | 'new' | null>(null);
  const canManage = me.can('conversation.assign');
  const remove = useMutation({
    mutationFn: (id: string) => api(`/inbox/quick-replies/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast(t('quickReplyDeleted'));
      void qc.invalidateQueries({ queryKey: ['inbox', 'quick-replies'] });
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
      title={t('quickReplies')}
      description={t('quickRepliesHelp')}
    >
      {editing ? (
        <QuickReplyForm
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
            <p className="text-sm text-muted">{t('noQuickReplies')}</p>
          ) : (
            <ul className="flex max-h-96 flex-col divide-y divide-line overflow-y-auto">
              {list.data.map((r) => (
                <li key={r.id} className="flex items-start gap-2 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-link">/{r.shortcut}</p>
                    <p className="text-sm break-words whitespace-pre-wrap" dir="auto">
                      {r.body}
                    </p>
                  </div>
                  {canManage ? (
                    <>
                      <button
                        type="button"
                        className="rounded p-1.5 text-muted hover:bg-surface2"
                        aria-label={t('editQuickReply', { shortcut: r.shortcut })}
                        onClick={() => {
                          setEditing(r);
                        }}
                      >
                        <Pencil className="size-4" aria-hidden />
                      </button>
                      <button
                        type="button"
                        className="rounded p-1.5 text-danger hover:bg-surface2"
                        aria-label={t('deleteQuickReply', { shortcut: r.shortcut })}
                        onClick={() => {
                          if (
                            window.confirm(t('confirmDeleteQuickReply', { shortcut: r.shortcut }))
                          )
                            remove.mutate(r.id);
                        }}
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </button>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {canManage ? (
            <Button
              variant="secondary"
              onClick={() => {
                setEditing('new');
              }}
            >
              <Plus className="size-4" aria-hidden />
              {t('addQuickReply')}
            </Button>
          ) : (
            <p className="text-xs text-muted">{t('quickRepliesManagersOnly')}</p>
          )}
        </div>
      )}
    </Dialog>
  );
}

function QuickReplyForm({
  initial,
  onDone,
}: {
  initial: QuickReplyView | null;
  onDone: () => void;
}) {
  const t = useTranslations('inbox');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [shortcut, setShortcut] = useState(initial?.shortcut ?? '');
  const [body, setBody] = useState(initial?.body ?? '');
  const save = useMutation({
    mutationFn: () =>
      initial
        ? api(`/inbox/quick-replies/${initial.id}`, { method: 'PUT', body: { shortcut, body } })
        : api('/inbox/quick-replies', { body: { shortcut, body } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['inbox', 'quick-replies'] });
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
      <Field label={t('shortcut')} error={errors.shortcut} hint={t('shortcutHint')}>
        {(p) => (
          <div className="flex items-center gap-1">
            <span className="text-muted" aria-hidden>
              /
            </span>
            <Input
              {...p}
              value={shortcut}
              onChange={(e) => {
                setShortcut(e.target.value);
              }}
              maxLength={32}
              required
            />
          </div>
        )}
      </Field>
      <Field label={t('quickReplyText')} error={errors.body} hint={t('quickReplyTextHint')}>
        {(p) => (
          <textarea
            {...p}
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
            }}
            rows={5}
            maxLength={4096}
            required
            dir="auto"
            className="rounded-lg border border-line bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none"
          />
        )}
      </Field>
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
