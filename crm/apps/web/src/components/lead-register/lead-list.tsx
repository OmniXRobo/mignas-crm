'use client';

import type { RegisterLeadView, RegisterOptions } from '@flydesk/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import {
  CalendarPlus,
  Download,
  FileSpreadsheet,
  ListFilter,
  MessageCircle,
  Phone,
  Plus,
  Upload,
  UserRoundPlus,
} from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { StatusChip } from '../inbox/client-status';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Field, Input, Select } from '../ui/field';
import { QueryState } from '../ui/query-state';
import { TabBar } from '../ui/tabs';
import { TaskDialog } from '../workspace/task-dialog';
import { looksLikePhone, maskPhone, waMeLink } from '../ui/masked-phone';
import { TransferDialog } from '../workspace/transfer';
import { TEMPLATE_URL, useAed, useRegisterOptions } from './common';
import { LeadDetailsDialog, NewLeadDialog } from './lead-details';

const QUICK = ['open', 'waiting', 'answered', 'all'] as const;
type Quick = (typeof QUICK)[number];

const FILTER_KEYS = [
  'consultantId',
  'statusId',
  'from',
  'to',
  'name',
  'mobile',
  'business',
  'interest',
  'budgetMin',
  'budgetMax',
  'followUpFrom',
  'followUpTo',
] as const;
type FilterKey = (typeof FILTER_KEYS)[number];
type Filters = Partial<Record<FilterKey, string>>;

/** Waits until typing stops before the list asks again. */
function useSettled<T>(value: T, ms = 350): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const h = setTimeout(() => {
      setV(value);
    }, ms);
    return () => {
      clearTimeout(h);
    };
  }, [value, ms]);
  return v;
}

/**
 * Leads with the lead register's details and filters (ADR 0067): imported and other leads
 * together. `mine` is My Leads; otherwise every lead the person may see.
 */
export function LeadRegisterList({
  mine,
  importId,
}: {
  mine: boolean;
  importId?: string | undefined;
}) {
  const t = useTranslations('leadRegister');
  const tc = useTranslations('common');
  const options = useRegisterOptions();
  const [quick, setQuick] = useState<Quick>(mine ? 'open' : 'all');
  const [showFilters, setShowFilters] = useState(false);
  const [typed, setTyped] = useState<Filters>({});
  const [creating, setCreating] = useState(false);
  const filters = useSettled(typed);
  const params = useMemo(() => {
    const p = new URLSearchParams({ filter: quick });
    if (mine) p.set('mine', 'true');
    if (importId) p.set('importId', importId);
    for (const k of FILTER_KEYS) {
      const v = filters[k]?.trim();
      if (v) p.set(k, k.startsWith('budget') ? v.replace(/[,\s]/g, '') : v);
    }
    return p;
  }, [quick, mine, importId, filters]);
  const list = useInfiniteQuery({
    queryKey: ['lead-register', 'leads', params.toString()],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams(params);
      p.set('page', String(pageParam));
      return api<{ rows: RegisterLeadView[]; more: boolean }>(
        `/lead-register/leads?${p.toString()}`,
      );
    },
    getNextPageParam: (last, all) => (last.more ? all.length + 1 : undefined),
  });
  const rows = list.data?.pages.flatMap((p) => p.rows) ?? [];
  const o = options.data;
  const active = FILTER_KEYS.filter((k) => typed[k]?.trim()).length;
  const set = (k: FilterKey) => (v: string) => {
    setTyped((f) => ({ ...f, [k]: v }));
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <TabBar
          label={t('show')}
          value={quick}
          onChange={setQuick}
          tabs={QUICK.map((f) => ({ key: f, label: t(`quick.${f}`) }))}
        />
        <Button
          variant="secondary"
          size="sm"
          aria-expanded={showFilters}
          onClick={() => {
            setShowFilters((s) => !s);
          }}
        >
          <ListFilter className="size-4" aria-hidden />
          {active ? t('filtersCount', { n: active }) : t('filters')}
        </Button>
        <div className="ms-auto flex flex-wrap gap-2">
          {o?.can.import && !mine ? (
            <Link
              href="/leads/import"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-primary-fg"
            >
              <Upload className="size-4" aria-hidden />
              {t('importLeads')}
            </Link>
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setCreating(true);
            }}
          >
            <Plus className="size-4" aria-hidden />
            {t('newLead')}
          </Button>
          {o?.can.export ? (
            <a
              href={`/api/v1/lead-register/export?${params.toString()}`}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface2 px-3 text-sm font-medium"
            >
              <Download className="size-4" aria-hidden />
              {t('exportExcel')}
            </a>
          ) : null}
          <a
            href={TEMPLATE_URL}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-sm text-muted hover:bg-surface2"
          >
            <FileSpreadsheet className="size-4" aria-hidden />
            {t('template')}
          </a>
        </div>
      </div>
      {showFilters ? (
        <FilterPanel
          options={o}
          mine={mine}
          value={typed}
          set={set}
          onClear={() => {
            setTyped({});
          }}
        />
      ) : null}
      <QueryState
        query={list}
        empty={
          list.data && rows.length === 0 ? (
            <p className="py-10 text-center text-muted">{active ? t('noMatch') : t('noLeads')}</p>
          ) : undefined
        }
      >
        <ul className="flex flex-col gap-2">
          {rows.map((r) => (
            <LeadCard key={r.id} lead={r} mine={mine} />
          ))}
        </ul>
        {list.hasNextPage ? (
          <Button
            variant="secondary"
            className="self-center"
            busy={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            {tc('loadMore')}
          </Button>
        ) : null}
      </QueryState>
      {creating && o ? (
        <NewLeadDialog
          options={o}
          onClose={() => {
            setCreating(false);
          }}
        />
      ) : null}
    </div>
  );
}

function FilterPanel({
  options,
  mine,
  value,
  set,
  onClear,
}: {
  options: RegisterOptions | undefined;
  mine: boolean;
  value: Filters;
  set: (k: FilterKey) => (v: string) => void;
  onClear: () => void;
}) {
  const t = useTranslations('leadRegister');
  const text = (k: FilterKey, label: string, type = 'text') => (
    <Field label={label}>
      {(p) => (
        <Input
          {...p}
          type={type}
          value={value[k] ?? ''}
          inputMode={k.startsWith('budget') ? 'decimal' : undefined}
          dir={k === 'mobile' ? 'ltr' : undefined}
          onChange={(e) => {
            set(k)(e.target.value);
          }}
        />
      )}
    </Field>
  );
  return (
    <Card className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {!mine && options?.consultants.length ? (
        <Field label={t('col.consultant')}>
          {(p) => (
            <Select
              {...p}
              value={value.consultantId ?? ''}
              onChange={(e) => {
                set('consultantId')(e.target.value);
              }}
            >
              <option value="">{t('any')}</option>
              {options.consultants.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}
      <Field label={t('col.status')}>
        {(p) => (
          <Select
            {...p}
            value={value.statusId ?? ''}
            onChange={(e) => {
              set('statusId')(e.target.value);
            }}
          >
            <option value="">{t('any')}</option>
            <option value="none">{t('noStatus')}</option>
            {options?.statuses.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {text('from', t('dateFrom'), 'date')}
      {text('to', t('dateTo'), 'date')}
      {text('name', t('col.name'))}
      {text('mobile', t('col.mobile'), 'search')}
      {text('business', t('col.currentBusiness'))}
      {text('interest', t('col.interest'))}
      {text('budgetMin', t('budgetMin'))}
      {text('budgetMax', t('budgetMax'))}
      {text('followUpFrom', t('followUpFrom'), 'date')}
      {text('followUpTo', t('followUpTo'), 'date')}
      <div className="flex items-end">
        <Button variant="ghost" onClick={onClear}>
          {t('clearFilters')}
        </Button>
      </div>
    </Card>
  );
}

function LeadCard({ lead, mine }: { lead: RegisterLeadView; mine: boolean }) {
  const t = useTranslations('leadRegister');
  const d = useDates();
  const aed = useAed();
  const me = useMe();
  const [dialog, setDialog] = useState<'details' | 'transfer' | 'follow' | null>(null);
  const name =
    lead.name && !looksLikePhone(lead.name)
      ? lead.name
      : lead.mobile || lead.name
        ? maskPhone(lead.mobile ?? lead.name ?? '')
        : (lead.email ?? t('unnamed'));
  const close = (o: boolean) => {
    if (!o) setDialog(null);
  };
  return (
    <li>
      <Card className="flex flex-col gap-2 p-3 sm:flex-row sm:items-start">
        <button
          type="button"
          className="min-w-0 flex-1 text-start"
          onClick={() => {
            setDialog('details');
          }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium" dir="auto">
              {name}
            </p>
            {lead.status ? <StatusChip status={lead.status} /> : null}
            {lead.firstResponseAt ? null : <Badge tone="warning">{t('waiting')}</Badge>}
            {lead.source === 'import' ? <Badge>{t('imported')}</Badge> : null}
            {lead.repeat ? <Badge tone="primary">{t('opportunity')}</Badge> : null}
          </div>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted">
            {lead.mobile ? <span dir="ltr">{maskPhone(lead.mobile)}</span> : null}
            {lead.email ? <span dir="ltr">{lead.email}</span> : null}
            {!mine && lead.consultant ? <span>{lead.consultant.name}</span> : null}
            <span>
              {lead.leadDate
                ? t('leadDate', { date: lead.leadDate })
                : t('receivedAt', { when: d.relative(lead.receivedAt) })}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-sm">
            {lead.interest ? <span dir="auto">{lead.interest}</span> : null}
            {lead.currentBusiness ? (
              <span className="text-muted" dir="auto">
                {t('nowIn', { business: lead.currentBusiness })}
              </span>
            ) : null}
            {lead.budget !== null ? <span className="font-medium">{aed(lead.budget)}</span> : null}
            {lead.nextFollowUpAt ? (
              <span className="text-primary">
                {t('followUpOn', { when: d.dateTime(lead.nextFollowUpAt) })}
              </span>
            ) : null}
          </div>
        </button>
        <div className="flex flex-wrap gap-1">
          {lead.mobile ? (
            <a
              href={`tel:${lead.mobile.replace(/[^\d+]/g, '')}`}
              aria-label={t('call')}
              className="inline-flex size-8 items-center justify-center rounded-lg border border-line"
            >
              <Phone className="size-4" aria-hidden />
            </a>
          ) : null}
          {lead.mobile ? (
            <a
              href={waMeLink(lead.mobile)}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t('whatsappApp')}
              title={t('whatsappApp')}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-2.5 text-sm font-medium text-[#128C7E]"
            >
              <MessageCircle className="size-4" aria-hidden />
              {t('whatsappApp')}
            </a>
          ) : null}
          {lead.conversationId ? (
            <Link
              href={`/inbox?c=${lead.conversationId}`}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-primary-fg"
            >
              <MessageCircle className="size-4" aria-hidden />
              {t('whatsapp')}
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
              {t('followUp')}
            </Button>
          ) : null}
          {lead.can.transfer ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setDialog('transfer');
              }}
            >
              <UserRoundPlus className="size-4" aria-hidden />
              {t('assign')}
            </Button>
          ) : null}
        </div>
      </Card>
      {dialog === 'details' ? <LeadDetailsDialog id={lead.id} onClose={close} /> : null}
      {dialog === 'transfer' ? (
        <TransferDialog open onOpenChange={close} kind="lead" id={lead.id} name={name} />
      ) : null}
      {dialog === 'follow' ? (
        <TaskDialog
          open
          onOpenChange={close}
          kind="follow_up"
          leadIntakeId={lead.id}
          conversationId={lead.conversationId}
          defaultTitle={t('callBack', { name })}
        />
      ) : null}
    </li>
  );
}
