'use client';

import type { ForwardResult, MessageView } from '@flydesk/shared';
import { useMutation } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { useContentText } from './bubble';
import { Avatar } from './chat-list';
import { useConversations, useRefreshInbox } from './hooks';

const MAX = 5;

/** Pick up to five chats, as in WhatsApp, and send the message on to each. */
export function ForwardDialog({ m, onClose }: { m: MessageView; onClose: () => void }) {
  const t = useTranslations('inbox');
  const tc = useTranslations('common');
  const toast = useToast();
  const refresh = useRefreshInbox();
  const text = useContentText();
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const chats = useConversations('all', 'open', search.trim());
  // One id per dialog: pressing Send again after a network error never forwards twice.
  const clientId = useRef(crypto.randomUUID());
  const send = useMutation({
    mutationFn: () =>
      api<ForwardResult>(`/inbox/messages/${m.id}/forward`, {
        body: { conversationIds: picked, clientId: clientId.current },
      }),
    onSuccess: (r) => {
      void refresh();
      const failed = r.results.filter((x) => !x.ok);
      if (failed.length === 0) toast(t('forwarded', { count: r.results.length }));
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
      title={t('forwardTitle')}
      description={t('forwardHelp', { max: MAX })}
    >
      <div className="flex flex-col gap-3">
        <p className="line-clamp-2 rounded-lg bg-surface2 px-3 py-2 text-sm" dir="auto">
          {text(m.content)}
        </p>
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
        <ProblemNote error={send.error} />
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
              busy={send.isPending}
              onClick={() => {
                send.mutate();
              }}
            >
              {t('forward')}
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
