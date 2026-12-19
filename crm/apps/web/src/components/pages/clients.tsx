'use client';

import { chatListCursor, CONTACT_TYPES, type ConversationSummary } from '@flydesk/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { Avatar } from '../inbox/chat-list';
import { LeadsWithoutChat } from '../lead-register/leads-without-chat';
import { StatusChip, useClientStatuses } from '../inbox/client-status';
import { Page } from '../staff-shell';
import { looksLikePhone, MaskedPhone, maskPhone } from '../ui/masked-phone';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

const PAGE = 50;

/**
 * Everyone the business talks to, as a table: every chat the viewer may see, open or closed,
 * including people imported from Respond.io who have not written since. Opens the chat.
 */
export function ClientsPage() {
  const t = useTranslations('clients');
  const ti = useTranslations('inbox');
  const dates = useDates();
  const f = useFormatter();
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('all');
  const [clientStatus, setClientStatus] = useState('');
  const statuses = useClientStatuses();
  useEffect(() => {
    const h = setTimeout(() => {
      setSearch(typed.trim());
    }, 300);
    return () => {
      clearTimeout(h);
    };
  }, [typed]);

  const list = useInfiniteQuery({
    queryKey: ['inbox', 'list', { clients: true, search, kind, status, clientStatus }],
    initialPageParam: '',
    queryFn: ({ pageParam }) =>
      api<ConversationSummary[]>(
        `/inbox/conversations?${new URLSearchParams({
          view: 'all',
          status,
          ...(search ? { search } : {}),
          ...(kind ? { contactType: kind } : {}),
          ...(clientStatus ? { statusId: clientStatus } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        }).toString()}`,
      ),
    getNextPageParam: (last) => {
      const row = last.at(-1);
      return last.length === PAGE && row ? chatListCursor(row) : undefined;
    },
  });
  const rows = useMemo(() => {
    const seen = new Set<string>();
    return (list.data?.pages ?? []).flat().filter((c) => !seen.has(c.id) && seen.add(c.id));
  }, [list.data]);

  const when = (iso: string | null) =>
    iso ? f.dateTime(new Date(iso), { dateStyle: 'medium', timeZone: dates.timeZone }) : '—';
  const holder = (c: ConversationSummary) =>
    c.assignee?.name ?? (c.heldByManagement ? ti('management') : ti('unassigned'));

  return (
    <Page title={t('title')} permission="conversation.read">
      <p className="-mt-3 text-sm text-muted">{t('help')}</p>
      <div className="flex flex-wrap items-center gap-3">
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
            className="h-10 w-full rounded-lg border border-line bg-surface ps-9 pe-3 text-sm placeholder:text-muted focus:border-primary focus:outline-none"
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted">{t('kind')}</span>
          <Select
            className="h-10 w-auto"
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
            }}
          >
            <option value="">{t('allKinds')}</option>
            {CONTACT_TYPES.map((k) => (
              <option key={k} value={k}>
                {ti(`contactType_${k}`)}
              </option>
            ))}
          </Select>
        </label>
        {statuses.data?.length ? (
          <label className="flex items-center gap-2 text-sm">
            <span className="text-muted">{ti('clientStatus')}</span>
            <Select
              className="h-10 w-auto"
              value={clientStatus}
              onChange={(e) => {
                setClientStatus(e.target.value);
              }}
            >
              <option value="">{ti('allClientStatuses')}</option>
              {statuses.data.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.clients})
                </option>
              ))}
              <option value="none">{ti('noStatus')}</option>
            </Select>
          </label>
        ) : null}
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted">{t('chats')}</span>
          <Select
            className="h-10 w-auto"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
            }}
          >
            <option value="all">{ti('statusAll')}</option>
            <option value="open">{ti('statusOpen')}</option>
            <option value="resolved">{ti('statusResolved')}</option>
          </Select>
        </label>
      </div>

      {list.isPending ? (
        <Spinner label={t('loading')} />
      ) : list.error ? (
        <ProblemNote error={list.error} />
      ) : rows.length === 0 ? (
        <p className="text-muted">{search || kind ? t('noMatches') : t('empty')}</p>
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[720px] text-start text-sm">
            <thead className="bg-surface2 text-xs text-muted">
              <tr>
                <th className="px-4 py-2 text-start font-medium">{t('name')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('phone')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('kind')}</th>
                <th className="px-4 py-2 text-start font-medium">{ti('clientStatus')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('with')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('lastMessage')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('chat')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id} className="border-t border-line hover:bg-surface2/60">
                  <td className="px-4 py-2">
                    <Link
                      href={`/inbox?c=${c.id}`}
                      className="flex items-center gap-3 font-medium text-link hover:underline"
                    >
                      <Avatar name={c.contact.displayName} />
                      <span dir="auto">
                        {looksLikePhone(c.contact.displayName)
                          ? maskPhone(c.contact.displayName)
                          : c.contact.displayName}
                      </span>
                    </Link>
                  </td>
                  <td className="px-4 py-2 whitespace-nowrap">
                    {c.contact.phone ? <MaskedPhone phone={c.contact.phone} /> : '—'}
                  </td>
                  <td className="px-4 py-2">
                    {(CONTACT_TYPES as readonly string[]).includes(c.contact.type)
                      ? ti(`contactType_${c.contact.type as (typeof CONTACT_TYPES)[number]}`)
                      : c.contact.type}
                  </td>
                  <td className="px-4 py-2">
                    {c.contact.status ? <StatusChip status={c.contact.status} /> : '—'}
                  </td>
                  <td className="px-4 py-2">{holder(c)}</td>
                  <td className="px-4 py-2 whitespace-nowrap">{when(c.lastMessageAt)}</td>
                  <td className="px-4 py-2">
                    {c.status === 'resolved' ? t('closed') : t('open')}
                    {c.unreadCount > 0 ? (
                      <span className="ms-2 rounded-full bg-accent px-1.5 text-xs font-semibold text-accent-fg">
                        {ti('unread', { count: c.unreadCount })}
                      </span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {list.hasNextPage ? (
        <div className="flex justify-center">
          <Button
            variant="secondary"
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            {list.isFetchingNextPage ? t('loading') : t('more')}
          </Button>
        </div>
      ) : null}
      {kind || status === 'resolved' ? null : (
        <LeadsWithoutChat search={search} statusId={clientStatus} />
      )}
    </Page>
  );
}
