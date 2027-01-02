'use client';

import {
  MAIL_FOLDERS,
  type MailFolder,
  type MailFolderView,
  type MailList,
  type MailMessageView,
  type MailSummary,
  type MyMailboxView,
} from '@flydesk/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ArrowLeft,
  Download,
  FileText,
  Forward,
  Inbox,
  type LucideIcon,
  MailOpen,
  Paperclip,
  PenSquare,
  RefreshCw,
  Reply,
  ReplyAll,
  Search,
  Send,
  ShieldAlert,
  Star,
  Trash2,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { ComposeDialog, type ComposeStart } from '../email/compose';
import { MailFrame } from '../email/mail-frame';
import { MAILBOX_KEY, MyMailboxCard } from '../email/settings';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { Input } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { QueryState } from '../ui/query-state';
import { Spinner } from '../ui/spinner';

const FOLDER_ICON: Record<MailFolder, LucideIcon> = {
  inbox: Inbox,
  sent: Send,
  drafts: FileText,
  junk: ShieldAlert,
  trash: Trash2,
  archive: Archive,
};

function sizeLabel(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;
}

/**
 * Company email (ADR 0065): the person's own mailbox (e.g. Hostinger) inside the CRM. Folders,
 * the message list and the open message side by side on a computer; one at a time on a phone.
 */
export function EmailPage() {
  const t = useTranslations('email');
  const mailbox = useQuery({
    queryKey: MAILBOX_KEY,
    queryFn: () => api<MyMailboxView>('/email/mailbox'),
  });
  const box = mailbox.data?.mailbox;
  const [compose, setCompose] = useState<ComposeStart | null>(null);
  return (
    <Page
      title={t('title')}
      permission="email.use"
      actions={
        box ? (
          <div className="flex gap-2">
            <Link
              href="/settings#email"
              className="inline-flex h-10 items-center rounded-lg border border-line bg-surface2 px-4 text-sm font-medium"
            >
              {t('settings')}
            </Link>
            <Button
              onClick={() => {
                setCompose({ mode: 'new' });
              }}
            >
              <PenSquare className="size-4" aria-hidden />
              {t('compose')}
            </Button>
          </div>
        ) : null
      }
    >
      <QueryState query={mailbox}>
        {!box || box.status === 'error' ? <MyMailboxCard /> : <Mailbox onCompose={setCompose} />}
      </QueryState>
      {box ? (
        <ComposeDialog
          start={compose}
          address={box.address}
          signature={box.signature}
          signatureImage={box.signatureImage}
          onClose={() => {
            setCompose(null);
          }}
        />
      ) : null}
    </Page>
  );
}

function Mailbox({ onCompose }: { onCompose: (s: ComposeStart) => void }) {
  const t = useTranslations('email');
  const qc = useQueryClient();
  const [folder, setFolder] = useState<MailFolder>('inbox');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [unread, setUnread] = useState(false);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<number | null>(null);

  const folders = useQuery({
    queryKey: ['email', 'folders'],
    queryFn: () => api<MailFolderView[]>('/email/folders'),
    refetchInterval: 60_000,
  });
  const params = new URLSearchParams({ folder, page: String(page) });
  if (q) params.set('q', q);
  if (unread) params.set('unread', 'true');
  const messages = useQuery({
    queryKey: ['email', 'messages', folder, q, unread, page],
    queryFn: () => api<MailList>(`/email/messages?${params.toString()}`),
    placeholderData: keepPreviousData,
    refetchInterval: folder === 'inbox' && page === 1 ? 60_000 : false,
  });

  const pick = (f: MailFolder) => {
    setFolder(f);
    setPage(1);
    setOpen(null);
  };
  const available = folders.data?.map((f) => f.folder) ?? ['inbox'];

  return (
    <div className="flex flex-col gap-3 lg:grid lg:grid-cols-[12rem_minmax(18rem,24rem)_1fr] lg:items-start">
      {/* Folders: a column on a computer, a row of chips on a phone. */}
      <nav
        aria-label={t('folders')}
        className={cn(
          'flex gap-2 overflow-x-auto lg:flex-col lg:overflow-visible',
          open !== null && 'max-lg:hidden',
        )}
      >
        {MAIL_FOLDERS.filter((f) => available.includes(f)).map((f) => {
          const Icon = FOLDER_ICON[f];
          const count = folders.data?.find((x) => x.folder === f)?.unread ?? 0;
          return (
            <button
              key={f}
              type="button"
              aria-current={folder === f ? 'page' : undefined}
              onClick={() => {
                pick(f);
              }}
              className={cn(
                'flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm whitespace-nowrap',
                folder === f
                  ? 'bg-primary text-primary-fg'
                  : 'border border-line bg-surface hover:bg-surface2 lg:border-transparent lg:bg-transparent',
              )}
            >
              <Icon className="size-4" aria-hidden />
              <span className="flex-1 text-start">{t(`folder_${f}`)}</span>
              {count > 0 && f !== 'sent' && f !== 'trash' ? (
                <span className="rounded-full bg-accent px-1.5 text-xs font-semibold text-accent-fg">
                  {count}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      <Card className={cn('flex min-w-0 flex-col gap-3 p-3', open !== null && 'max-lg:hidden')}>
        <form
          role="search"
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setQ(search.trim());
            setPage(1);
          }}
        >
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted"
              aria-hidden
            />
            <Input
              type="search"
              aria-label={t('search')}
              placeholder={t('search')}
              className="ps-9"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                if (!e.target.value) setQ('');
              }}
            />
          </div>
          <Button
            variant="ghost"
            aria-label={t('refresh')}
            onClick={() => {
              void qc.invalidateQueries({ queryKey: ['email'] });
            }}
          >
            <RefreshCw className={cn('size-4', messages.isFetching && 'animate-spin')} />
          </Button>
        </form>
        <label className="flex items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={unread}
            onChange={(e) => {
              setUnread(e.target.checked);
              setPage(1);
            }}
          />
          {t('unreadOnly')}
        </label>
        <QueryState
          query={messages}
          empty={
            messages.data && messages.data.rows.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted">
                {q || unread ? t('noResults') : t('emptyFolder')}
              </p>
            ) : undefined
          }
        >
          {messages.data ? (
            <>
              <ul className="-mx-3 divide-y divide-line">
                {messages.data.rows.map((m) => (
                  <MessageRow
                    key={m.uid}
                    m={m}
                    folder={folder}
                    active={open === m.uid}
                    onOpen={() => {
                      setOpen(m.uid);
                    }}
                  />
                ))}
              </ul>
              <div className="flex items-center justify-between text-sm text-muted">
                <span>{t('count', { total: messages.data.total })}</span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={page === 1}
                    onClick={() => {
                      setPage(page - 1);
                    }}
                  >
                    {t('newer')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!messages.data.more}
                    onClick={() => {
                      setPage(page + 1);
                    }}
                  >
                    {t('older')}
                  </Button>
                </div>
              </div>
            </>
          ) : null}
        </QueryState>
      </Card>

      <div className={cn('min-w-0', open === null && 'max-lg:hidden')}>
        {open === null ? (
          <Card className="hidden flex-col items-center gap-2 py-16 text-center text-muted lg:flex">
            <MailOpen className="size-8" aria-hidden />
            <p>{t('pickMessage')}</p>
          </Card>
        ) : (
          <Reader
            key={`${folder}-${String(open)}`}
            folder={folder}
            uid={open}
            onBack={() => {
              setOpen(null);
            }}
            onCompose={onCompose}
          />
        )}
      </div>
    </div>
  );
}

function MessageRow({
  m,
  folder,
  active,
  onOpen,
}: {
  m: MailSummary;
  folder: MailFolder;
  active: boolean;
  onOpen: () => void;
}) {
  const t = useTranslations('email');
  const dates = useDates();
  // In Sent the person cares who it went to; everywhere else, who it came from.
  const who =
    folder === 'sent' || folder === 'drafts'
      ? m.to.map((a) => a.name || a.address).join(', ')
      : m.from
        ? m.from.name || m.from.address
        : '';
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? 'true' : undefined}
        className={cn(
          'flex w-full flex-col gap-0.5 px-3 py-2.5 text-start hover:bg-surface2',
          active && 'bg-surface2',
        )}
      >
        <span className="flex items-center gap-2">
          {!m.seen ? (
            <span className="size-2 shrink-0 rounded-full bg-primary" aria-label={t('unread')} />
          ) : null}
          <span className={cn('min-w-0 flex-1 truncate text-sm', !m.seen && 'font-semibold')}>
            {who || t('noSender')}
          </span>
          {m.flagged ? (
            <Star className="size-3.5 fill-current text-accent" aria-label={t('flagged')} />
          ) : null}
          {m.hasAttachments ? (
            <Paperclip className="size-3.5 text-muted" aria-label={t('attachments')} />
          ) : null}
          {m.answered ? <Reply className="size-3.5 text-muted" aria-label={t('answered')} /> : null}
          {m.date ? (
            <span className="shrink-0 text-xs text-muted">
              {dates.dayKey(m.date) === dates.dayKey(new Date().toISOString())
                ? dates.time(m.date)
                : dates.dateTime(m.date)}
            </span>
          ) : null}
        </span>
        <span className={cn('truncate text-sm', m.seen ? 'text-muted' : 'text-text')}>
          {m.subject || t('noSubject')}
        </span>
      </button>
    </li>
  );
}

function Reader({
  folder,
  uid,
  onBack,
  onCompose,
}: {
  folder: MailFolder;
  uid: number;
  onBack: () => void;
  onCompose: (s: ComposeStart) => void;
}) {
  const t = useTranslations('email');
  const dates = useDates();
  const toast = useToast();
  const qc = useQueryClient();
  const msg = useQuery({
    queryKey: ['email', 'message', folder, uid],
    queryFn: async () => {
      const m = await api<MailMessageView>(`/email/messages/${folder}/${String(uid)}`);
      // Opening marks it read: refresh the list and the counts.
      void qc.invalidateQueries({ queryKey: ['email', 'messages'] });
      void qc.invalidateQueries({ queryKey: ['email', 'folders'] });
      void qc.invalidateQueries({ queryKey: ['email', 'unread'] });
      return m;
    },
    staleTime: Infinity,
  });
  const flags = useMutation({
    mutationFn: (body: { seen?: boolean; flagged?: boolean }) =>
      api(`/email/messages/${folder}/${String(uid)}`, { method: 'PATCH', body }),
    onSuccess: (_, body) => {
      if (body.seen === false) onBack();
      else void msg.refetch();
      void qc.invalidateQueries({ queryKey: ['email'] });
    },
  });
  const remove = useMutation({
    mutationFn: () =>
      api<{ deleted: 'trash' | 'permanently' }>(`/email/messages/${folder}/${String(uid)}`, {
        method: 'DELETE',
      }),
    onSuccess: (r) => {
      toast(r.deleted === 'trash' ? t('movedToTrash') : t('deletedForGood'), 'success');
      onBack();
      void qc.invalidateQueries({ queryKey: ['email'] });
    },
  });
  const m = msg.data;
  const addresses = (list: { name: string; address: string }[]) =>
    list.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(', ');

  return (
    <Card className="flex min-h-[32rem] flex-col gap-4">
      <div className="flex flex-wrap items-center gap-1">
        <Button variant="ghost" size="sm" className="lg:hidden" onClick={onBack}>
          <ArrowLeft className="size-4 rtl:rotate-180" aria-hidden />
          {t('back')}
        </Button>
        <div className="ms-auto flex flex-wrap gap-1">
          <ToolButton
            icon={Reply}
            label={t('reply')}
            disabled={!m}
            onClick={() => {
              if (m) onCompose({ mode: 'reply', original: m });
            }}
          />
          <ToolButton
            icon={ReplyAll}
            label={t('replyAll')}
            disabled={!m}
            onClick={() => {
              if (m) onCompose({ mode: 'replyAll', original: m });
            }}
          />
          <ToolButton
            icon={Forward}
            label={t('forward')}
            disabled={!m}
            onClick={() => {
              if (m) onCompose({ mode: 'forward', original: m });
            }}
          />
          <ToolButton
            icon={Star}
            label={m?.flagged ? t('unflag') : t('flag')}
            disabled={!m || flags.isPending}
            onClick={() => {
              flags.mutate({ flagged: !m?.flagged });
            }}
          />
          <ToolButton
            icon={MailOpen}
            label={t('markUnread')}
            disabled={!m || flags.isPending}
            onClick={() => {
              flags.mutate({ seen: false });
            }}
          />
          <ToolButton
            icon={Trash2}
            label={folder === 'trash' ? t('deleteForGood') : t('delete')}
            disabled={!m || remove.isPending}
            onClick={() => {
              remove.mutate();
            }}
          />
        </div>
      </div>
      {flags.error ? <ProblemNote error={flags.error} /> : null}
      {remove.error ? <ProblemNote error={remove.error} /> : null}
      {msg.isPending ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : msg.error ? (
        <ProblemNote error={msg.error} />
      ) : m ? (
        <>
          <div className="flex flex-col gap-1">
            <h2 className="text-xl font-semibold break-words" dir="auto">
              {m.subject || t('noSubject')}
            </h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">
              <dt className="text-muted">{t('from')}</dt>
              <dd className="break-all" dir="ltr">
                {m.from ? addresses([m.from]) : t('noSender')}
              </dd>
              <dt className="text-muted">{t('to')}</dt>
              <dd className="break-all" dir="ltr">
                {addresses(m.to)}
              </dd>
              {m.cc.length ? (
                <>
                  <dt className="text-muted">{t('cc')}</dt>
                  <dd className="break-all" dir="ltr">
                    {addresses(m.cc)}
                  </dd>
                </>
              ) : null}
              {m.date ? (
                <>
                  <dt className="text-muted">{t('date')}</dt>
                  <dd>{dates.dateTime(m.date)}</dd>
                </>
              ) : null}
            </dl>
          </div>
          {m.attachments.length ? (
            <ul className="flex flex-wrap gap-2">
              {m.attachments.map((a) => (
                <li key={a.index}>
                  <a
                    href={`/api/v1/email/messages/${folder}/${String(uid)}/attachments/${String(a.index)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex max-w-xs items-center gap-2 rounded-lg border border-line bg-surface2 px-3 py-2 text-sm hover:bg-line"
                  >
                    <Download className="size-4 shrink-0" aria-hidden />
                    <span className="truncate">{a.fileName}</span>
                    <span className="shrink-0 text-xs text-muted">{sizeLabel(a.size)}</span>
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
          {m.html ? (
            <MailFrame html={m.html} title={m.subject || t('noSubject')} />
          ) : (
            <div className="text-sm break-words whitespace-pre-wrap" dir="auto">
              {m.text}
            </div>
          )}
        </>
      ) : null}
    </Card>
  );
}

function ToolButton({
  icon: Icon,
  label,
  onClick,
  disabled,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon className="size-4" aria-hidden />
      <span className="hidden xl:inline">{label}</span>
    </Button>
  );
}
