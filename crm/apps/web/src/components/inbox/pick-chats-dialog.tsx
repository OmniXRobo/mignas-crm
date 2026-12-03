'use client';

import type { ForwardResult } from '@flydesk/shared';
import { useMutation } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type ReactNode, useRef, useState } from 'react';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { Avatar } from './chat-list';
import { useConversations, useRefreshInbox } from './hooks';

const MAX = 5;

/**
 * Pick up to five chats, as in WhatsApp, then send something to each: a forwarded message, or a
 * file from the Files page. `send` gets the picked chats and one id per dialog, so pressing Send
 * again after a network error never sends twice.
 */
export function PickChatsDialog({
  title,
  preview,
  actionLabel,
  send,
  doneText,
  onClose,
  children,
}: {
  title: string;
  preview: ReactNode;
  actionLabel: string;
  send: (conversationIds: string[], clientId: string) => Promise<ForwardResult>;
  /** The toast when every chat got it (defaults to "Forwarded to N chats"). */
  doneText?: (count: number) => string;
  onClose: () => void;
  /** Extra fields under the chat list (e.g. a caption). */
  children?: ReactNode;
}) {
  const t = useTranslations('inbox');
  const tc = useTranslations('common');
  const toast = useToast();
  const refresh = useRefreshInbox();
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const chats = useConversations('all', 'open', search.trim());
  const clientId = useRef(crypto.randomUUID());
  const run = useMutation({
    mutationFn: () => send(picked, clientId.current),
    onSuccess: (r) => {
      void refresh();
      const failed = r.results.filter((x) => !x.ok);
      if (failed.length === 0)
        toast(doneText?.(r.results.length) ?? t('forwarded', { count: r.results.length }));
      else
        toast(
          t('forwardPartly', {
            ok: r.results.length - failed.length,
            failed: failed.length,
            reason: failed[0]?.error ?? '',
          }),
          'danger',
        );
      onClose();
    },
  });
  const toggle = (id: string) => {
    setPicked((xs) =>
      xs.includes(id) ? xs.filter((x) => x !== id) : xs.length < MAX ? [...xs, id] : xs,
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={title}
      description={t('forwardHelp', { max: MAX })}
    >
      <div className="flex flex-col gap-3">
        {preview}
        <div className="relative">
          <Search
            className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
            }}
            aria-label={t('search')}
            placeholder={t('search')}
            className="h-9 w-full rounded-lg border border-line bg-surface2 ps-9 pe-3 text-sm placeholder:text-muted focus:border-primary focus:outline-none"
          />
        </div>
        <div className="max-h-72 overflow-y-auto">
          {chats.isPending ? (
            <Spinner label={t('loading')} />
          ) : chats.error ? (
            <ProblemNote error={chats.error} />
          ) : (
            <ul className="flex flex-col">
              {chats.data.map((c) => {
                const on = picked.includes(c.id);
                return (
                  <li key={c.id}>
                    <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-surface2">
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={!on && picked.length >= MAX}
                        onChange={() => {
                          toggle(c.id);
                        }}
                        className="size-4 accent-[var(--fd-primary)]"
                      />
                      <Avatar name={c.contact.displayName} />
                      <span className="min-w-0">
                        <span className="block truncate font-medium" dir="auto">
                          {c.contact.displayName}
                        </span>
                        {c.contact.phone ? (
                          <bdi dir="ltr" className="block text-xs text-muted">
                            {c.contact.phone}
                          </bdi>
                        ) : null}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {children}
        <ProblemNote error={run.error} />
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm text-muted">
            {t('selected', { count: picked.length, max: MAX })}
          </span>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              {tc('cancel')}
            </Button>
            <Button
              disabled={picked.length === 0}
              busy={run.isPending}
              onClick={() => {
                run.mutate();
              }}
            >
              {actionLabel}
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
