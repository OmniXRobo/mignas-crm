'use client';

import type { LeadTransferEventView, MyLeadView } from '@flydesk/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { CalendarPlus, History, MessageCircle, Phone, Search, UserRoundPlus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { Page } from '../staff-shell';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Dialog } from '../ui/dialog';
import { Input } from '../ui/field';
import { QueryState } from '../ui/query-state';
import { TabBar } from '../ui/tabs';
import { TaskDialog } from '../workspace/task-dialog';
import { TransferDialog } from '../workspace/transfer';

const FILTERS = ['open', 'waiting', 'answered', 'all'] as const;
type Filter = (typeof FILTERS)[number];

/** The leads given to me: answer them, plan a follow-up, or hand one to a colleague. */
export function MyLeadsPage() {
  const t = useTranslations('workspace');
  const tc = useTranslations('common');
  const [filter, setFilter] = useState<Filter>('open');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const h = setTimeout(() => {
      setSearch(typed.trim());
    }, 350);
    return () => {
      clearTimeout(h);
    };
  }, [typed]);
  const q = useInfiniteQuery({
    queryKey: ['workspace', 'leads', filter, search],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => {
      const s = new URLSearchParams({ filter, page: String(pageParam) });
      if (search) s.set('q', search);
      return api<{ rows: MyLeadView[]; more: boolean }>(`/workspace/leads?${s.toString()}`);
    },
    getNextPageParam: (last, all) => (last.more ? all.length + 1 : undefined),
  });
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? [];
  return (
    <Page title={t('myLeads')} permission="conversation.read">
      <p className="-mt-3 text-sm text-muted">{t('myLeadsHelp')}</p>
      <div className="flex flex-wrap items-center gap-3">
        <TabBar
          label={t('show')}
          value={filter}
          onChange={setFilter}
          tabs={FILTERS.map((f) => ({ key: f, label: t(`leads_${f}`) }))}
        />
        <label className="relative min-w-56 flex-1">
          <span className="sr-only">{t('searchLeads')}</span>
          <Search className="absolute start-3 top-3 size-4 text-muted" aria-hidden />
          <Input
            value={typed}
            placeholder={t('searchLeads')}
            className="ps-9"
            onChange={(e) => {
              setTyped(e.target.value);
            }}
          />
        </label>
      </div>
      <QueryState
        query={q}
        empty={
          rows.length === 0 ? (
            <p className="py-10 text-center text-muted">{t('noLeads')}</p>
          ) : undefined
        }
      >
        <ul className="flex flex-col gap-2">
          {rows.map((r) => (
            <LeadRow key={r.id} lead={r} />
          ))}
        </ul>
        {q.hasNextPage ? (
          <Button
            variant="secondary"
            className="self-center"
            busy={q.isFetchingNextPage}
            onClick={() => void q.fetchNextPage()}
          >
            {tc('loadMore')}
          </Button>
        ) : null}
      </QueryState>
    </Page>
  );
}

function LeadRow({ lead }: { lead: MyLeadView }) {
  const t = useTranslations('workspace');
  const d = useDates();
  const me = useMe();
  const [dialog, setDialog] = useState<'transfer' | 'follow' | 'history' | null>(null);
  const name = lead.name ?? lead.phone ?? lead.email ?? t('unnamedLead');
  const close = (o: boolean) => {
    if (!o) setDialog(null);
  };
  return (
    <li>
      <Card className="flex flex-col gap-2 p-3 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium">{name}</p>
            {lead.firstResponseAt ? (
              <Badge tone="success">{t('answered')}</Badge>
            ) : (
              <Badge tone="warning">{t('waiting')}</Badge>
            )}
            {lead.clientStatus ? <Badge>{lead.clientStatus.name}</Badge> : null}
            {lead.priority === 'high' ? <Badge tone="danger">{t('priority_high')}</Badge> : null}
            {lead.openFollowUps ? (
              <Badge tone="primary">{t('followUpsCount', { count: lead.openFollowUps })}</Badge>
            ) : null}
          </div>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted">
            {lead.phone ? (
              <a href={`tel:${lead.phone}`} className="inline-flex items-center gap-1" dir="ltr">
                <Phone className="size-3.5" aria-hidden />
                {lead.phone}
              </a>
            ) : null}
            {lead.email ? <span dir="ltr">{lead.email}</span> : null}
            <span>{[lead.source, lead.campaignName, lead.adName].filter(Boolean).join(' · ')}</span>
            <span>{t('receivedAt', { when: d.relative(lead.receivedAt) })}</span>
          </div>
          {lead.message ? <p className="mt-1 line-clamp-2 text-sm">{lead.message}</p> : null}
        </div>
        <div className="flex flex-wrap gap-1">
          {lead.conversationId ? (
            <Link
              href={`/inbox?c=${lead.conversationId}`}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-primary-fg"
            >
              <MessageCircle className="size-4" aria-hidden />
              {t('openChat')}
            </Link>
          ) : null}
          {me.can('task.manage') ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setDialog('follow');
              }}
            >
              <CalendarPlus className="size-4" aria-hidden />
              {t('addFollowUp')}
            </Button>
          ) : null}
          {me.can('conversation.transfer') ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setDialog('transfer');
              }}
            >
              <UserRoundPlus className="size-4" aria-hidden />
              {t('assignToColleague')}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            aria-label={t('history')}
            onClick={() => {
              setDialog('history');
            }}
          >
            <History className="size-4" aria-hidden />
          </Button>
        </div>
      </Card>
      {dialog === 'transfer' ? (
        <TransferDialog open onOpenChange={close} kind="lead" id={lead.id} name={name} />
      ) : null}
      {dialog === 'follow' ? (
        <TaskDialog
          open
          onOpenChange={close}
          kind="follow_up"
          leadIntakeId={lead.id}
          defaultTitle={t('callBack', { name })}
        />
      ) : null}
      {dialog === 'history' ? <LeadHistory id={lead.id} name={name} onClose={close} /> : null}
    </li>
  );
}

function LeadHistory({
  id,
  name,
  onClose,
}: {
  id: string;
  name: string;
  onClose: (o: boolean) => void;
}) {
  const t = useTranslations('workspace');
  const d = useDates();
  const q = useQuery({
    queryKey: ['workspace', 'leads', 'history', id],
    queryFn: () => api<LeadTransferEventView[]>(`/workspace/leads/${id}/history`),
  });
  return (
    <Dialog open onOpenChange={onClose} title={t('historyTitle', { name })}>
      <QueryState
        query={q}
        empty={
          q.data?.length === 0 ? <p className="text-sm text-muted">{t('noHistory')}</p> : undefined
        }
      >
        <ol className="flex flex-col gap-3">
          {q.data?.map((e) => (
            <li key={e.id} className="border-s-2 border-line ps-3 text-sm">
              <p>
                {e.from
                  ? t('historyMoved', { from: e.from, to: e.to ?? '—' })
                  : t('historyGiven', { to: e.to ?? '—' })}
              </p>
              <p className="text-xs text-muted">
                {[
                  d.dateTime(e.at),
                  e.by ? t('historyBy', { by: e.by }) : null,
                  t(`method_${methodKey(e.method)}`),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {e.reason ? <p className="mt-1 text-xs whitespace-pre-line">{e.reason}</p> : null}
            </li>
          ))}
        </ol>
      </QueryState>
    </Dialog>
  );
}

const METHODS = ['transfer', 'auto', 'manual_override', 'escalation', 'queue'] as const;
function methodKey(m: string): (typeof METHODS)[number] | 'other' {
  return (METHODS as readonly string[]).includes(m) ? (m as (typeof METHODS)[number]) : 'other';
}
