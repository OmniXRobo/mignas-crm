'use client';

import {
  type BulkAssignResult,
  chatListCursor,
  type ConversationSummary,
  type StaffOption,
} from '@flydesk/shared';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Search } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { AdsAssignCard } from '../inbox/ads-assign';
import { AutoAssignCard } from '../inbox/auto-assign';
import { Avatar } from '../inbox/chat-list';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

const PAGE = 50;
const QUEUE = 'queue';
const ALL = 'all';

/**
 * One place to hand out chats: tick as many as needed (or all shown), pick a colleague, press
 * Assign. Admins, Owners and the Founder only; the API skips anything they may not assign.
 */
export function InboxAssignPage() {
  const t = useTranslations('inbox');
  const dates = useDates();
  const toast = useToast();
  const qc = useQueryClient();
  const [show, setShow] = useState<string>(QUEUE);
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [to, setTo] = useState('');

  useEffect(() => {
    const h = setTimeout(() => {
      setSearch(typed.trim());
    }, 300);
    return () => {
      clearTimeout(h);
    };
  }, [typed]);

  const staff = useQuery({
    queryKey: ['inbox', 'staff'],
    queryFn: () => api<StaffOption[]>('/inbox/staff'),
  });

  const chats = useInfiniteQuery({
    queryKey: ['inbox', 'assign-list', { show, search }],
    initialPageParam: '',
    queryFn: ({ pageParam }) =>
      api<ConversationSummary[]>(
        `/inbox/conversations?${new URLSearchParams({
          view: show === QUEUE ? 'queue' : 'all',
          status: 'open',
          ...(show !== QUEUE && show !== ALL ? { assigneeId: show } : {}),
          ...(search ? { search } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        }).toString()}`,
      ),
    getNextPageParam: (last) => {
      const row = last.at(-1);
      return last.length === PAGE && row ? chatListCursor(row) : undefined;
    },
  });
  const rows = useMemo(() => chats.data?.pages.flat() ?? [], [chats.data]);

  // A new filter starts a new selection, so nobody assigns chats they can no longer see.
  useEffect(() => {
    setPicked(new Set());
  }, [show, search]);

  const allShown = rows.length > 0 && rows.every((r) => picked.has(r.id));
  const someShown = rows.some((r) => picked.has(r.id));
  const headBox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (headBox.current) headBox.current.indeterminate = someShown && !allShown;
  }, [someShown, allShown]);

  const toggle = (id: string) => {
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  };

  const assign = useMutation({
    mutationFn: () =>
      api<BulkAssignResult>('/inbox/conversations/assign', {
        body: { conversationIds: [...picked], assigneeId: to === QUEUE ? null : to },
      }),
    onSuccess: (r) => {
      const count = r.assigned + r.unchanged;
      const who = staff.data?.find((s) => s.id === to)?.name ?? '';
      toast(
        r.skipped > 0
          ? t('bulkAssignedSome', { count, who: who || t('backToQueue'), skipped: r.skipped })
          : to === QUEUE
            ? t('bulkUnassigned', { count })
            : t('bulkAssigned', { count, who }),
        r.skipped > 0 ? 'danger' : 'success',
      );
      setPicked(new Set());
      void qc.invalidateQueries({ queryKey: ['inbox'] });
    },
  });

  const holder = (c: ConversationSummary) =>
    c.assignee?.name ?? (c.heldByManagement ? t('management') : t('unassigned'));

  return (
    <Page
      title={t('bulkAssignTitle')}
      permission="conversation.assign"
      actions={
        <Link
          href="/inbox"
          className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-link hover:bg-surface2"
        >
          <ArrowLeft className="size-4 rtl:rotate-180" aria-hidden />
          {t('backToChats')}
        </Link>
      }
    >
      <AutoAssignCard staff={staff.data ?? []} />
      <AdsAssignCard staff={staff.data ?? []} />
      <p className="text-sm text-muted">{t('assignHelp')}</p>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted">{t('showChats')}</span>
          <Select
            className="h-9 w-auto"
            value={show}
            onChange={(e) => {
              setShow(e.target.value);
            }}
          >
            <option value={QUEUE}>{t('showWaiting')}</option>
            <option value={ALL}>{t('showAllOpen')}</option>
            {staff.data?.length ? (
              <optgroup label={t('showHeldBy')}>
                {staff.data.map((s) => (
                  <option key={s.id} value={s.id}>
                    {t('staffWithCount', { name: s.name, count: s.openChats })}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </Select>
        </label>
        <div className="relative min-w-56 flex-1">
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
            className="h-9 w-full rounded-lg border border-line bg-surface ps-9 pe-3 text-sm placeholder:text-muted focus:border-primary focus:outline-none"
          />
        </div>
      </div>

      {chats.isPending ? (
        <Spinner label={t('loading')} />
      ) : chats.error ? (
        <ProblemNote error={chats.error} />
      ) : rows.length === 0 ? (
        <p className="text-muted">{show === QUEUE ? t('noneWaiting') : t('noChatsHere')}</p>
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[640px] text-start text-sm">
            <thead className="bg-surface2 text-xs text-muted">
              <tr>
                <th className="w-10 px-4 py-2">
                  <input
                    ref={headBox}
                    type="checkbox"
                    checked={allShown}
                    onChange={() => {
                      setPicked((s) => {
                        const n = new Set(s);
                        for (const r of rows) {
                          if (allShown) n.delete(r.id);
                          else n.add(r.id);
                        }
                        return n;
                      });
                    }}
                    aria-label={t('selectAllShown', { count: rows.length })}
                    className="size-4 accent-[var(--fd-primary)]"
                  />
                </th>
                <th className="px-4 py-2 text-start font-medium">{t('customer')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('heldBy')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('lastMessage')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((c) => (
                <tr
                  key={c.id}
                  className={picked.has(c.id) ? 'bg-surface2' : undefined}
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest('input,a')) return;
                    toggle(c.id);
                  }}
                >
                  <td className="px-4 py-3">
                    <input
                      type="checkbox"
                      checked={picked.has(c.id)}
                      onChange={() => {
                        toggle(c.id);
                      }}
                      aria-label={t('selectChat', { name: c.contact.displayName })}
                      className="size-4 accent-[var(--fd-primary)]"
                    />
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <Avatar name={c.contact.displayName} />
                      <div className="min-w-0">
                        <p className="truncate font-medium" dir="auto">
                          {c.contact.displayName}
                        </p>
                        {c.contact.phone ? (
                          <bdi dir="ltr" className="block text-xs text-muted">
                            {c.contact.phone}
                          </bdi>
                        ) : null}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <span className={c.assignee || c.heldByManagement ? undefined : 'text-muted'}>
                      {holder(c)}
                    </span>
                  </td>
                  <td className="max-w-72 px-4 py-3">
                    <p className="truncate" dir="auto">
                      {c.lastMessagePreview ?? ''}
                    </p>
                    {c.lastMessageAt ? (
                      <p className="text-xs text-muted">{dates.relative(c.lastMessageAt)}</p>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {chats.hasNextPage ? (
            <div className="border-t border-line p-3 text-center">
              <Button
                variant="ghost"
                busy={chats.isFetchingNextPage}
                onClick={() => {
                  void chats.fetchNextPage();
                }}
              >
                {t('showMore')}
              </Button>
            </div>
          ) : null}
        </Card>
      )}

      <div
        role="region"
        aria-label={t('assignBar')}
        className="sticky bottom-0 -mx-4 flex flex-wrap items-center gap-3 border-t border-line bg-surface px-4 py-3 shadow-[0_-4px_12px_rgb(0_0_0/0.06)] sm:mx-0 sm:rounded-lg sm:border"
      >
        <span className="text-sm font-medium" aria-live="polite">
          {t('chatsSelected', { count: picked.size })}
        </span>
        <label className="flex flex-1 items-center gap-2 text-sm">
          <span className="text-muted">{t('assignTo')}</span>
          <Select
            className="h-9 min-w-48 flex-1 sm:flex-none"
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
            }}
          >
            <option value="" disabled>
              {t('chooseColleague')}
            </option>
            {staff.data?.map((s) => (
              <option key={s.id} value={s.id}>
                {t('staffWithCount', { name: s.name, count: s.openChats })}
              </option>
            ))}
            <option value={QUEUE}>{t('backToQueue')}</option>
          </Select>
        </label>
        <Button
          disabled={picked.size === 0 || !to}
          busy={assign.isPending}
          onClick={() => {
            assign.mutate();
          }}
        >
          {t('assignSelected', { count: picked.size })}
        </Button>
        {staff.error ? <ProblemNote error={staff.error} /> : null}
        {assign.error ? <ProblemNote error={assign.error} /> : null}
      </div>
    </Page>
  );
}
