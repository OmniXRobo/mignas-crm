'use client';

import type { SocialThreadDetail, SocialThreadView, StaffOption } from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  CheckCheck,
  ExternalLink,
  MessageSquare,
  MessagesSquare,
  RotateCcw,
  Send,
  UserPlus,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { PlatformIcon } from './platform';

type View = 'all' | 'mine' | 'unassigned';
type Kind = '' | 'dm' | 'comment';

/**
 * The social inbox (ADR 0047): DMs and comments from Facebook, Instagram, LinkedIn, X and YouTube
 * in one list. Managers see all and give threads to one or more consultants; a consultant sees
 * the threads given to them and answers from here.
 */
export function SocialInboxPage() {
  const t = useTranslations('social');
  const [view, setView] = useState<View>('all');
  const [kind, setKind] = useState<Kind>('');
  const [status, setStatus] = useState<'open' | 'resolved'>('open');
  const [open, setOpen] = useState<string | null>(null);
  const params = new URLSearchParams({ view, status, ...(kind ? { kind } : {}) });
  const list = useQuery({
    queryKey: ['social', 'threads', view, kind, status],
    queryFn: () => api<SocialThreadView[]>(`/social/threads?${params.toString()}`),
  });

  return (
    <Page title={t('inboxTitle')} permission="social_inbox.read">
      <p className="-mt-3 text-sm text-muted">{t('inboxHelp')}</p>
      {/* A fixed height, so the chat list and the conversation each scroll on their own. */}
      <div className="grid h-[calc(100dvh-13rem)] min-h-[26rem] gap-4 md:grid-cols-[minmax(260px,360px)_1fr]">
        <Card
          className={cn(
            'flex min-h-0 flex-col gap-3 overflow-hidden p-3',
            open ? 'hidden md:flex' : 'flex',
          )}
        >
          <div className="grid grid-cols-2 gap-2">
            <Select
              className="col-span-2"
              aria-label={t('filterView')}
              value={view}
              onChange={(e) => {
                setView(e.target.value as View);
              }}
            >
              <option value="all">{t('viewAll')}</option>
              <option value="mine">{t('viewMine')}</option>
              <option value="unassigned">{t('viewUnassigned')}</option>
            </Select>
            <Select
              aria-label={t('filterKind')}
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as Kind);
              }}
            >
              <option value="">{t('kindAll')}</option>
              <option value="dm">{t('kindDm')}</option>
              <option value="comment">{t('kindComment')}</option>
            </Select>
            <Select
              aria-label={t('filterStatus')}
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as 'open' | 'resolved');
              }}
            >
              <option value="open">{t('statusOpen')}</option>
              <option value="resolved">{t('statusResolved')}</option>
            </Select>
          </div>
          {list.isPending ? (
            <Spinner label={t('loading')} />
          ) : list.error ? (
            <ProblemNote error={list.error} />
          ) : list.data.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted">{t('noThreads')}</p>
          ) : (
            <ul className="-mx-3 -mb-3 flex min-h-0 flex-1 flex-col divide-y divide-line overflow-y-auto">
              {list.data.map((th) => (
                <ThreadRow
                  key={th.id}
                  thread={th}
                  active={open === th.id}
                  onOpen={() => {
                    setOpen(th.id);
                  }}
                />
              ))}
            </ul>
          )}
        </Card>
        <Card
          className={cn(
            'flex min-h-0 flex-col overflow-hidden p-0',
            open ? 'flex' : 'hidden md:flex',
          )}
        >
          {open ? (
            <Conversation
              id={open}
              onBack={() => {
                setOpen(null);
              }}
            />
          ) : (
            <div className="m-auto flex flex-col items-center gap-2 p-8 text-center text-muted">
              <MessagesSquare className="size-10" aria-hidden />
              <p className="text-sm">{t('pickThread')}</p>
            </div>
          )}
        </Card>
      </div>
    </Page>
  );
}

function ThreadRow({
  thread,
  active,
  onOpen,
}: {
  thread: SocialThreadView;
  active: boolean;
  onOpen: () => void;
}) {
  const t = useTranslations('social');
  const d = useDates();
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        aria-current={active || undefined}
        className={cn(
          'flex w-full items-start gap-3 px-3 py-2.5 text-start hover:bg-surface2',
          active && 'bg-surface2',
        )}
      >
        <PlatformIcon platform={thread.platform} className="mt-0.5 size-5 shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate font-medium" dir="auto">
              {thread.participantName ?? thread.participantHandle ?? t('someone')}
            </span>
            <span className="ms-auto shrink-0 text-xs text-muted">
              {thread.lastMessageAt ? d.relative(thread.lastMessageAt) : ''}
            </span>
          </span>
          <span className="mt-0.5 flex items-center gap-2 text-sm text-muted">
            {thread.kind === 'comment' ? (
              <MessageSquare className="size-3.5 shrink-0" aria-label={t('kindComment')} />
            ) : null}
            <span className="truncate" dir="auto">
              {thread.lastDirection === 'outbound' ? `${t('you')}: ` : ''}
              {thread.lastPreview ?? ''}
            </span>
            {thread.unreadCount ? (
              <span className="ms-auto rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-fg">
                {thread.unreadCount}
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 block truncate text-xs text-muted">
            {thread.accountName}
            {thread.assignees.length
              ? ` · ${thread.assignees.map((a) => a.name).join(', ')}`
              : ` · ${t('unassigned')}`}
          </span>
        </span>
      </button>
    </li>
  );
}

function Conversation({ id, onBack }: { id: string; onBack: () => void }) {
  const t = useTranslations('social');
  const d = useDates();
  const qc = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState('');
  const [assigning, setAssigning] = useState(false);
  const scroller = useRef<HTMLOListElement>(null);
  const detail = useQuery({
    queryKey: ['social', 'thread', id],
    queryFn: () => api<SocialThreadDetail>(`/social/threads/${id}`),
  });
  const reply = useMutation({
    mutationFn: () =>
      api<SocialThreadDetail>(`/social/threads/${id}/reply`, { method: 'POST', body: { text } }),
    onSuccess: (r) => {
      qc.setQueryData(['social', 'thread', id], r);
      const last = r.messages.at(-1);
      if (last?.status === 'failed') toast(last.error ?? t('sendFailed'), 'danger');
      else setText('');
      void qc.invalidateQueries({ queryKey: ['social', 'threads'] });
    },
  });
  const setStatus = useMutation({
    mutationFn: (status: 'open' | 'resolved') =>
      api(`/social/threads/${id}/status`, { method: 'PATCH', body: { status } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['social'] });
    },
  });

  // Open at the newest message, and follow new ones, so the reply box sits right under it.
  const count = detail.data?.messages.length ?? 0;
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [id, count]);

  if (detail.isPending) return <Spinner label={t('loading')} />;
  if (detail.error) return <ProblemNote error={detail.error} />;
  const { thread, messages, replyBlocked, replyNote, can } = detail.data;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b border-line p-3">
        <Button
          variant="ghost"
          size="sm"
          className="md:hidden"
          onClick={onBack}
          aria-label={t('back')}
        >
          <ArrowLeft className="size-4 rtl:rotate-180" aria-hidden />
        </Button>
        <PlatformIcon platform={thread.platform} className="size-5" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold" dir="auto">
            {thread.participantName ?? thread.participantHandle ?? t('someone')}
          </p>
          <p className="truncate text-xs text-muted">
            {thread.kind === 'dm' ? t('kindDm') : t('kindComment')} · {thread.accountName}
            {thread.assignees.length
              ? ` · ${thread.assignees.map((a) => a.name).join(', ')}`
              : ` · ${t('unassigned')}`}
          </p>
        </div>
        {thread.postUrl ? (
          <a
            href={thread.postUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-sm text-link hover:bg-surface2"
          >
            <ExternalLink className="size-4" aria-hidden />
            {t('openPost')}
          </a>
        ) : null}
        {can.assign ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setAssigning(true);
            }}
          >
            <UserPlus className="size-4" aria-hidden />
            {t('assign')}
          </Button>
        ) : null}
        {can.reply ? (
          thread.status === 'open' ? (
            <Button
              variant="ghost"
              size="sm"
              busy={setStatus.isPending}
              onClick={() => {
                setStatus.mutate('resolved');
              }}
            >
              <CheckCheck className="size-4" aria-hidden />
              {t('resolve')}
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              busy={setStatus.isPending}
              onClick={() => {
                setStatus.mutate('open');
              }}
            >
              <RotateCcw className="size-4" aria-hidden />
              {t('reopen')}
            </Button>
          )
        ) : null}
      </header>
      {thread.postPreview ? (
        <p className="border-b border-line bg-surface2 px-3 py-2 text-xs text-muted" dir="auto">
          {t('onPost')}: {thread.postPreview}
        </p>
      ) : null}
      <ol
        ref={scroller}
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3"
        aria-live="polite"
      >
        {messages.map((m) => (
          <li
            key={m.id}
            className={cn(
              'max-w-[85%] rounded-xl px-3 py-2 text-sm shadow-sm',
              m.direction === 'outbound'
                ? 'ms-auto bg-bubble-out text-text'
                : 'me-auto border border-line bg-bubble-in',
            )}
          >
            {m.authorName || m.sentBy ? (
              <p className="mb-0.5 text-xs font-medium text-muted" dir="auto">
                {m.sentBy ?? m.authorName}
              </p>
            ) : null}
            {m.text ? (
              <p className="whitespace-pre-wrap break-words" dir="auto">
                {m.text}
              </p>
            ) : null}
            {m.media.map((x, i) => (
              <a
                key={i}
                href={x.url}
                target="_blank"
                rel="noopener noreferrer"
                className="block text-link underline"
              >
                {t('attachment', { kind: x.type })}
              </a>
            ))}
            <p className="mt-1 text-end text-[11px] text-muted">
              {d.dateTime(m.sentAt)}
              {m.status === 'failed' ? (
                <span className="ms-1 text-danger">· {t('failed')}</span>
              ) : m.status === 'sending' ? (
                <span className="ms-1">· {t('sending')}</span>
              ) : null}
            </p>
            {m.status === 'failed' && m.error ? (
              <p className="mt-1 text-xs text-danger">{m.error}</p>
            ) : null}
          </li>
        ))}
      </ol>
      {can.reply ? (
        replyBlocked ? (
          <p className="border-t border-line p-3 text-sm text-muted">{replyBlocked}</p>
        ) : (
          <div className="border-t border-line">
            {replyNote ? (
              <p className="px-3 pt-3 text-xs text-muted" role="note">
                {t(`replyNote_${replyNote}`)}
              </p>
            ) : null}
            <form
              className="flex items-end gap-2 p-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (text.trim()) reply.mutate();
              }}
            >
              <textarea
                aria-label={t('replyLabel')}
                placeholder={thread.kind === 'dm' ? t('replyDm') : t('replyComment')}
                value={text}
                rows={2}
                maxLength={4000}
                dir="auto"
                onChange={(e) => {
                  setText(e.target.value);
                }}
                className="min-h-10 flex-1 resize-y rounded-lg border border-line bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none"
              />
              <Button
                type="submit"
                busy={reply.isPending}
                disabled={!text.trim()}
                aria-label={t('send')}
              >
                <Send className="size-4 rtl:rotate-180" aria-hidden />
              </Button>
            </form>
          </div>
        )
      ) : null}
      {reply.error ? (
        <div className="px-3 pb-3">
          <ProblemNote error={reply.error} />
        </div>
      ) : null}
      {assigning ? (
        <AssignDialog
          thread={thread}
          onClose={() => {
            setAssigning(false);
          }}
        />
      ) : null}
    </div>
  );
}

function AssignDialog({ thread, onClose }: { thread: SocialThreadView; onClose: () => void }) {
  const t = useTranslations('social');
  const qc = useQueryClient();
  const toast = useToast();
  const [picked, setPicked] = useState<string[]>(thread.assignees.map((a) => a.id));
  const staff = useQuery({
    queryKey: ['social', 'staff'],
    queryFn: () => api<StaffOption[]>('/social/threads/staff'),
  });
  const save = useMutation({
    mutationFn: () =>
      api(`/social/threads/${thread.id}/assignees`, { method: 'PUT', body: { userIds: picked } }),
    onSuccess: () => {
      toast(t('assigned'), 'success');
      void qc.invalidateQueries({ queryKey: ['social'] });
      onClose();
    },
  });
  return (
    <Dialog
      open
      title={t('assignTitle')}
      description={t('assignHelp')}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      {staff.isPending ? (
        <Spinner label={t('loading')} />
      ) : staff.error ? (
        <ProblemNote error={staff.error} />
      ) : staff.data.length === 0 ? (
        <p className="text-sm text-muted">{t('noStaff')}</p>
      ) : (
        <fieldset className="flex max-h-72 flex-col gap-1 overflow-y-auto">
          <legend className="sr-only">{t('assignTitle')}</legend>
          {staff.data.map((s) => (
            <label
              key={s.id}
              className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-surface2"
            >
              <input
                type="checkbox"
                className="size-4"
                checked={picked.includes(s.id)}
                disabled={!picked.includes(s.id) && picked.length >= 5}
                onChange={(e) => {
                  setPicked((p) => (e.target.checked ? [...p, s.id] : p.filter((x) => x !== s.id)));
                }}
              />
              <span className="flex-1" dir="auto">
                {s.name}
              </span>
              <Badge>{t('openCount', { n: s.openChats })}</Badge>
            </label>
          ))}
        </fieldset>
      )}
      {save.error ? <ProblemNote error={save.error} /> : null}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          {t('cancel')}
        </Button>
        <Button
          busy={save.isPending}
          onClick={() => {
            save.mutate();
          }}
        >
          {picked.length ? t('assignSave') : t('unassign')}
        </Button>
      </div>
    </Dialog>
  );
}
