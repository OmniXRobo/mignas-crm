'use client';

import {
  INTAKE_STATUSES,
  LEAD_SOURCES,
  type IntakeView,
  type LeadAssignmentEventView,
  type LeadAutomationOptions,
} from '@flydesk/shared';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { History, MessageCircle, UserPlus } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { QueryState } from '../ui/query-state';
import { fieldError, useMethodLabel } from './common';

type Status = (typeof INTAKE_STATUSES)[number] | 'all';

const TONE = { assigned: 'success', unassigned: 'warning', duplicate: 'neutral' } as const;

/** Leads with who got them and why; the unassigned queue is the default view. */
export function LeadsTab({
  options,
  initial,
}: {
  options: LeadAutomationOptions;
  initial: Status;
}) {
  const t = useTranslations('leadAuto');
  const [status, setStatus] = useState<Status>(initial);
  const [source, setSource] = useState('');
  const [q, setQ] = useState('');
  const [assigning, setAssigning] = useState<IntakeView | null>(null);
  const [history, setHistory] = useState<IntakeView | null>(null);
  const list = useInfiniteQuery({
    queryKey: ['lead-automation', 'leads', status, source, q],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ status, page: String(pageParam) });
      if (source) p.set('source', source);
      if (q.trim()) p.set('q', q.trim());
      return api<{ rows: IntakeView[]; more: boolean }>(`/lead-automation/leads?${p.toString()}`);
    },
    getNextPageParam: (last, all) => (last.more ? all.length + 1 : undefined),
    refetchInterval: 30_000,
  });
  const rows = list.data?.pages.flatMap((p) => p.rows) ?? [];
  return (
    <div className="flex flex-col gap-4">
      <Card className="grid gap-3 sm:grid-cols-3">
        <Field label={t('status')}>
          {(p) => (
            <Select
              {...p}
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as Status);
              }}
            >
              {(['all', ...INTAKE_STATUSES] as const).map((s) => (
                <option key={s} value={s}>
                  {t(`intakeStatus.${s}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('field.source')}>
          {(p) => (
            <Select
              {...p}
              value={source}
              onChange={(e) => {
                setSource(e.target.value);
              }}
            >
              <option value="">{t('any')}</option>
              {LEAD_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {t(`source.${s}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('search')}>
          {(p) => (
            <Input
              {...p}
              type="search"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
              }}
            />
          )}
        </Field>
      </Card>
      <QueryState
        query={list}
        empty={
          list.data && rows.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted">{t('noLeads')}</p>
          ) : undefined
        }
      >
        <ul className="flex flex-col divide-y divide-line rounded-xl border border-line bg-surface">
          {rows.map((l) => (
            <LeadRow
              key={l.id}
              lead={l}
              canAssign={options.can.assign}
              onAssign={() => {
                setAssigning(l);
              }}
              onHistory={() => {
                setHistory(l);
              }}
            />
          ))}
        </ul>
        {list.hasNextPage ? (
          <Button
            variant="secondary"
            className="self-center"
            busy={list.isFetchingNextPage}
            onClick={() => {
              void list.fetchNextPage();
            }}
          >
            {t('loadMore')}
          </Button>
        ) : null}
      </QueryState>
      {assigning ? (
        <AssignDialog
          lead={assigning}
          options={options}
          onClose={() => {
            setAssigning(null);
          }}
        />
      ) : null}
      {history ? (
        <HistoryDialog
          lead={history}
          onClose={() => {
            setHistory(null);
          }}
        />
      ) : null}
    </div>
  );
}

function LeadRow({
  lead: l,
  canAssign,
  onAssign,
  onHistory,
}: {
  lead: IntakeView;
  canAssign: boolean;
  onAssign: () => void;
  onHistory: () => void;
}) {
  const t = useTranslations('leadAuto');
  const d = useDates();
  const method = useMethodLabel();
  return (
    <li className="flex flex-col gap-1.5 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 truncate font-medium">
          {l.contactName ?? t('unknownContact')}
        </p>
        <Badge tone={TONE[l.status]}>{t(`intakeStatus.${l.status}`)}</Badge>
        {l.priority ? (
          <Badge tone={l.priority === 'urgent' || l.priority === 'high' ? 'danger' : 'neutral'}>
            {t(`priority.${l.priority}`)}
          </Badge>
        ) : null}
        {l.repeat ? <Badge>{t('repeat')}</Badge> : null}
      </div>
      <p className="text-sm text-muted">
        {t(`source.${l.source}`)} · {d.dateTime(l.receivedAt)}
        {l.campaignName ? ` · ${l.campaignName}` : ''}
        {l.adName ? ` · ${l.adName}` : ''}
      </p>
      <p className="text-sm">
        {l.assignee ? l.assignee.name : t('queue')}
        {l.department ? ` · ${l.department}` : ''}
        {l.pool ? ` · ${l.pool}` : ''}
        {l.category ? ` · ${l.category}` : ''}
      </p>
      <p className="text-xs text-muted">
        {l.rule ? t('byRule', { name: l.rule.name }) : l.stage ? t(`stage.${l.stage}`) : ''}
        {l.method ? ` · ${method(l.method)}` : ''}
        {l.reason ? ` · ${l.reason}` : ''}
        {l.firstResponseAt ? ` · ${t('answered', { at: d.relative(l.firstResponseAt) })}` : ''}
        {l.escalations ? ` · ${t('escalatedN', { n: l.escalations })}` : ''}
      </p>
      <div className="flex flex-wrap gap-2">
        {canAssign ? (
          <Button size="sm" onClick={onAssign}>
            <UserPlus className="size-4" aria-hidden />
            {l.assignee ? t('reassign') : t('assign')}
          </Button>
        ) : null}
        <Button size="sm" variant="secondary" onClick={onHistory}>
          <History className="size-4" aria-hidden />
          {t('history')}
        </Button>
        {l.conversationId ? (
          <Link
            href={`/inbox?c=${l.conversationId}`}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-line px-3 text-sm"
          >
            <MessageCircle className="size-4" aria-hidden />
            {t('openChat')}
          </Link>
        ) : null}
      </div>
    </li>
  );
}

function AssignDialog({
  lead,
  options,
  onClose,
}: {
  lead: IntakeView;
  options: LeadAutomationOptions;
  onClose: () => void;
}) {
  const t = useTranslations('leadAuto');
  const qc = useQueryClient();
  const toast = useToast();
  const [userId, setUserId] = useState(lead.assignee?.id ?? '');
  const [reason, setReason] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api(`/lead-automation/leads/${lead.id}/assign`, { body: { userId: userId || null, reason } }),
    onSuccess: () => {
      toast(t('assigned'));
      void qc.invalidateQueries({ queryKey: ['lead-automation'] });
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('assignLead')}
      description={lead.contactName ?? undefined}
    >
      <div className="flex flex-col gap-3">
        <Field label={t('consultant')} error={fieldError(save.error, 'userId')}>
          {(p) => (
            <Select
              {...p}
              value={userId}
              onChange={(e) => {
                setUserId(e.target.value);
              }}
            >
              <option value="">{t('unassignedQueue')}</option>
              {options.users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('reason')} error={fieldError(save.error, 'reason')}>
          {(p) => (
            <Input
              {...p}
              value={reason}
              maxLength={300}
              onChange={(e) => {
                setReason(e.target.value);
              }}
            />
          )}
        </Field>
        <ProblemNote error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('close')}
          </Button>
          <Button
            busy={save.isPending}
            onClick={() => {
              save.mutate();
            }}
          >
            {t('save')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function EventList({ rows }: { rows: LeadAssignmentEventView[] }) {
  const t = useTranslations('leadAuto');
  const d = useDates();
  const method = useMethodLabel();
  return (
    <ul className="flex flex-col divide-y divide-line">
      {rows.map((e) => (
        <li key={e.id} className="py-2 text-sm">
          <p>
            {e.from ?? t('queue')} → {e.to ?? t('queue')}
            <span className="text-muted"> · {method(e.method)}</span>
          </p>
          <p className="text-xs text-muted">
            {d.dateTime(e.at)}
            {e.by ? ` · ${t('byPerson', { name: e.by })}` : ''}
            {e.rule ? ` · ${e.rule}` : ''}
            {e.reason ? ` · ${e.reason}` : ''}
          </p>
        </li>
      ))}
    </ul>
  );
}

function HistoryDialog({ lead, onClose }: { lead: IntakeView; onClose: () => void }) {
  const t = useTranslations('leadAuto');
  const q = useQuery({
    queryKey: ['lead-automation', 'history', lead.id],
    queryFn: () =>
      api<{ rows: LeadAssignmentEventView[]; more: boolean }>(
        `/lead-automation/leads/${lead.id}/history`,
      ),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('history')}
      description={lead.contactName ?? undefined}
    >
      <QueryState
        query={q}
        empty={
          q.data?.rows.length === 0 ? (
            <p className="text-sm text-muted">{t('noData')}</p>
          ) : undefined
        }
      >
        <EventList rows={q.data?.rows ?? []} />
      </QueryState>
    </Dialog>
  );
}

/** Every assignment, reassignment and escalation, newest first, plus all leads. */
export function LogsTab({ options }: { options: LeadAutomationOptions }) {
  const t = useTranslations('leadAuto');
  const [view, setView] = useState<'events' | 'leads'>('events');
  const events = useInfiniteQuery({
    queryKey: ['lead-automation', 'logs'],
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      api<{ rows: LeadAssignmentEventView[]; more: boolean }>(
        `/lead-automation/logs?page=${String(pageParam)}`,
      ),
    getNextPageParam: (last, all) => (last.more ? all.length + 1 : undefined),
    enabled: view === 'events',
  });
  const rows = events.data?.pages.flatMap((p) => p.rows) ?? [];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-2">
        <Button
          size="sm"
          variant={view === 'events' ? 'primary' : 'secondary'}
          onClick={() => {
            setView('events');
          }}
        >
          {t('logEvents')}
        </Button>
        <Button
          size="sm"
          variant={view === 'leads' ? 'primary' : 'secondary'}
          onClick={() => {
            setView('leads');
          }}
        >
          {t('logLeads')}
        </Button>
      </div>
      {view === 'leads' ? (
        <LeadsTab options={options} initial="all" />
      ) : (
        <QueryState
          query={events}
          empty={
            events.data && rows.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted">{t('noData')}</p>
            ) : undefined
          }
        >
          <Card>
            <EventList rows={rows} />
          </Card>
          {events.hasNextPage ? (
            <Button
              variant="secondary"
              className="self-center"
              busy={events.isFetchingNextPage}
              onClick={() => {
                void events.fetchNextPage();
              }}
            >
              {t('loadMore')}
            </Button>
          ) : null}
        </QueryState>
      )}
    </div>
  );
}
