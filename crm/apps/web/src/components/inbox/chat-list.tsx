'use client';

import type { ConversationSummary } from '@flydesk/shared';
import {
  FileText,
  Image as ImageIcon,
  MapPin,
  MessageCircle,
  MessageSquarePlus,
  Mic,
  Phone,
  Search,
  ShoppingBag,
  ShoppingCart,
  UserRoundCog,
  Video,
} from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { MyWhatsAppBar } from './my-whatsapp-bar';
import { cn } from '../ui/cn';
import { Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import {
  initials,
  type InboxFilter,
  type InboxStatus,
  type InboxView,
  useChatPages,
  useCounts,
} from './hooks';
import { StatusChip, StatusFilter } from './client-status';
import { LabelChip, LabelFilter } from './labels';
import { NewChatDialog } from './new-chat';

export function Avatar({ name, size = 'md' }: { name: string; size?: 'md' | 'lg' }) {
  return (
    <span
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full bg-surface2 font-semibold text-muted',
        size === 'lg' ? 'size-20 text-2xl' : 'size-11 text-sm',
      )}
    >
      {initials(name)}
    </span>
  );
}

export function ChatList({
  selectedId,
  onSelect,
}: {
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations('inbox');
  const me = useMe();
  const [view, setView] = useState<InboxView>('all');
  const [status, setStatus] = useState<InboxStatus>('open');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [labelId, setLabelId] = useState('');
  const [statusId, setStatusId] = useState('');
  const [filter, setFilter] = useState<InboxFilter>('');
  const [starting, setStarting] = useState(false);
  useEffect(() => {
    const h = setTimeout(() => {
      setSearch(typed.trim());
    }, 300);
    return () => {
      clearTimeout(h);
    };
  }, [typed]);
  const list = useChatPages(view, status, search, labelId, filter, statusId);
  const counts = useCounts();
  const rows = useMemo(() => {
    const seen = new Set<string>();
    return (list.data?.pages ?? []).flat().filter((c) => !seen.has(c.id) && seen.add(c.id));
  }, [list.data]);
  // Loads the next page when the end of the list scrolls into view.
  const end = useRef<HTMLLIElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  useEffect(() => {
    const el = end.current;
    if (!el || !hasNextPage) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
    });
    io.observe(el);
    return () => {
      io.disconnect();
    };
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, rows.length]);
  const filters: { key: InboxFilter; label: string }[] = [
    { key: 'unread', label: t('filter_unread') },
    { key: 'waiting', label: t('filter_waiting') },
  ];

  const tabs: { key: InboxView; count?: number | undefined }[] = [
    { key: 'all' },
    { key: 'mine', count: counts.data?.mine },
    { key: 'queue', count: counts.data?.queue },
  ];

  return (
    <section aria-label={t('chats')} className="flex h-full min-h-0 flex-col bg-surface">
      <MyWhatsAppBar />
      <div className="flex flex-col gap-2 border-b border-line p-3">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-xl font-semibold">{t('title')}</h1>
          {me.can('conversation.reply') ? (
            <button
              type="button"
              onClick={() => {
                setStarting(true);
              }}
              className="rounded-full p-2 text-muted hover:bg-surface2 hover:text-text"
              aria-label={t('newChat')}
              title={t('newChat')}
            >
              <MessageSquarePlus className="size-5" aria-hidden />
            </button>
          ) : null}
          {me.can('conversation.assign') ? (
            <Link
              href="/inbox/assign"
              className="ms-auto flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm text-link hover:bg-surface2"
            >
              <UserRoundCog className="size-4" aria-hidden />
              {t('assignMany')}
            </Link>
          ) : null}
          <label className="sr-only" htmlFor="inbox-status">
            {t('statusFilter')}
          </label>
          <Select
            id="inbox-status"
            className="h-8 w-auto"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as InboxStatus);
            }}
          >
            <option value="open">{t('statusOpen')}</option>
            <option value="resolved">{t('statusResolved')}</option>
            <option value="all">{t('statusAll')}</option>
          </Select>
        </div>
        <div className="relative">
          <Search
            className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <input
            type="search"
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value);
            }}
            aria-label={t('search')}
            placeholder={t('search')}
            className="h-9 w-full rounded-lg border border-line bg-surface2 ps-9 pe-3 text-sm placeholder:text-muted focus:border-primary focus:outline-none"
          />
        </div>
        <LabelFilter value={labelId} onChange={setLabelId} />
        <StatusFilter value={statusId} onChange={setStatusId} />
        <div className="flex flex-wrap items-center gap-1">
          <div role="tablist" aria-label={t('views')} className="flex gap-1">
            {tabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={view === tab.key}
                onClick={() => {
                  setView(tab.key);
                }}
                className={cn(
                  'flex items-center gap-1.5 rounded-full px-3 py-1 text-sm',
                  view === tab.key
                    ? 'bg-rail-active text-rail-active-fg'
                    : 'bg-surface2 text-muted hover:text-text',
                )}
              >
                {t(`view_${tab.key}`)}
                {tab.count ? (
                  <span className="rounded-full bg-accent px-1.5 text-xs font-semibold text-accent-fg">
                    {tab.count}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
          <span className="mx-1 h-5 w-px bg-line" aria-hidden />
          <div role="group" aria-label={t('quickFilters')} className="flex gap-1">
            {filters.map((f) => (
              <button
                key={f.key}
                type="button"
                aria-pressed={filter === f.key}
                onClick={() => {
                  setFilter(filter === f.key ? '' : f.key);
                }}
                className={cn(
                  'rounded-full px-3 py-1 text-sm',
                  filter === f.key
                    ? 'bg-rail-active text-rail-active-fg'
                    : 'bg-surface2 text-muted hover:text-text',
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {list.isPending ? (
          <div className="flex justify-center p-6 text-muted">
            <Spinner label={t('loading')} />
          </div>
        ) : list.error ? (
          <div className="p-3">
            <ProblemNote error={list.error} />
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center gap-2 p-8 text-center text-sm text-muted">
            <MessageCircle className="size-8" aria-hidden />
            <p>{search || labelId || statusId || filter ? t('noMatches') : t(`empty_${view}`)}</p>
            {!search &&
            !labelId &&
            !statusId &&
            !filter &&
            view === 'all' &&
            me.can('integration.manage') ? (
              <Link href="/settings/whatsapp" className="text-link underline">
                {t('connectHint')}
              </Link>
            ) : null}
          </div>
        ) : (
          <ul>
            {rows.map((c) => (
              <li key={c.id}>
                <ChatRow c={c} selected={c.id === selectedId} onSelect={onSelect} />
              </li>
            ))}
            {hasNextPage ? (
              <li ref={end} className="flex justify-center p-3 text-muted">
                <Spinner label={t('loadingMore')} />
              </li>
            ) : null}
          </ul>
        )}
      </div>
      {starting ? (
        <NewChatDialog
          onOpen={onSelect}
          onClose={() => {
            setStarting(false);
          }}
        />
      ) : null}
    </section>
  );
}

function ChatRow({
  c,
  selected,
  onSelect,
}: {
  c: ConversationSummary;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations('inbox');
  const dates = useDates();
  const f = useFormatter();
  const when = c.lastMessageAt
    ? dates.dayKey(c.lastMessageAt) === dates.dayKey(new Date().toISOString())
      ? dates.time(c.lastMessageAt)
      : f.dateTime(new Date(c.lastMessageAt), { dateStyle: 'short', timeZone: dates.timeZone })
    : '';
  const unread = c.unreadCount > 0;
  return (
    <button
      type="button"
      onClick={() => {
        onSelect(c.id);
      }}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'flex w-full items-center gap-3 border-b border-line px-3 py-2.5 text-start',
        selected ? 'bg-surface2' : 'hover:bg-surface2/60',
      )}
    >
      <Avatar name={c.contact.displayName} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-baseline justify-between gap-2">
          <span className="truncate font-medium" dir="auto">
            {c.contact.displayName}
          </span>
          <span
            className={cn('shrink-0 text-xs', unread ? 'font-semibold text-link' : 'text-muted')}
          >
            {when}
          </span>
        </span>
        <span className="flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1 text-sm text-muted">
            {c.lastMessageDirection === 'outbound' ? (
              <span className="shrink-0">{t('youPrefix')}</span>
            ) : null}
            <PreviewIcon kind={c.lastMessageKind} />
            <span className="truncate" dir="auto">
              {c.lastMessagePreview ||
                (c.lastMessageKind && PREVIEW_KINDS.has(c.lastMessageKind)
                  ? t(`kind_${c.lastMessageKind}` as 'kind_image')
                  : '')}
            </span>
          </span>
          {unread ? (
            <span
              className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-accent px-1.5 text-xs font-semibold text-accent-fg"
              aria-label={t('unread', { count: c.unreadCount })}
            >
              {c.unreadCount}
            </span>
          ) : null}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
          <span className="min-w-0 truncate">
            {c.assignee
              ? t('assignedTo', { name: c.assignee.name })
              : c.heldByManagement
                ? t('assignedTo', { name: t('management') })
                : t('unassigned')}
          </span>
          {c.ad ? (
            <span
              className="shrink-0 rounded bg-surface2 px-1 font-medium"
              title={c.ad.headline ?? undefined}
            >
              {t('fromAd')}
            </span>
          ) : null}
          {c.contact.status ? <StatusChip status={c.contact.status} small /> : null}
          {c.labels.slice(0, 2).map((l) => (
            <LabelChip key={l.id} label={l} small />
          ))}
          {c.labels.length > 2 ? <span className="shrink-0">+{c.labels.length - 2}</span> : null}
        </span>
      </span>
    </button>
  );
}

const PREVIEW_KINDS = new Set([
  'image',
  'video',
  'audio',
  'document',
  'sticker',
  'location',
  'call',
]);

function PreviewIcon({ kind }: { kind: string | null }) {
  const Icon =
    kind === 'image' || kind === 'sticker'
      ? ImageIcon
      : kind === 'video'
        ? Video
        : kind === 'audio'
          ? Mic
          : kind === 'document'
            ? FileText
            : kind === 'location'
              ? MapPin
              : kind === 'call'
                ? Phone
                : kind === 'products' || kind === 'catalog'
                  ? ShoppingBag
                  : kind === 'order'
                    ? ShoppingCart
                    : null;
  return Icon ? <Icon className="size-3.5 shrink-0" aria-hidden /> : null;
}
