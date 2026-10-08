'use client';

import type { IbStatus, StaffTradingAccountView } from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Server } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Dialog } from '../ui/dialog';
import { Field } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { QueryState } from '../ui/query-state';
import { textareaClass } from './store-products';
import { StoreTabs } from './store-tabs';

const FILTERS = ['pending', 'verified', 'rejected', 'not_ib', 'all'] as const;
type Filter = (typeof FILTERS)[number];
const SETUP_TONE = {
  none: 'neutral',
  queued: 'warning',
  installing: 'warning',
  running: 'success',
  stopping: 'warning',
  stopped: 'neutral',
  error: 'danger',
} as const;
const IB_TONE: Record<IbStatus, 'neutral' | 'warning' | 'success' | 'danger'> = {
  not_ib: 'neutral',
  pending: 'warning',
  verified: 'success',
  rejected: 'danger',
};

function AccountCard({ a }: { a: StaffTradingAccountView }) {
  const t = useTranslations('storeAccounts');
  const ta = useTranslations('accounts');
  const me = useMe();
  const { dateTime, relative } = useDates();
  const qc = useQueryClient();
  const notify = useToast();
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const decide = useMutation({
    mutationFn: (body: { verified: boolean; note?: string }) =>
      api(`/store/accounts/${a.id}/ib`, { method: 'POST', body }),
    onSuccess: (_r, body) => {
      setRejecting(false);
      setNote('');
      notify(body.verified ? t('verifiedDone') : t('rejectedDone'));
      void qc.invalidateQueries({ queryKey: ['store'] });
    },
  });
  const canDecide = me.can('trading_account.manage') && a.ibStatus !== 'not_ib';

  return (
    <Card className="flex flex-col gap-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <Server className="size-5 text-primary" aria-hidden />
          <div>
            <h2 className="font-semibold" dir="ltr">
              {a.login}
            </h2>
            <p className="text-xs text-muted" dir="ltr">
              {a.broker} · {a.server}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          <Badge tone={SETUP_TONE[a.setupStatus]}>{ta(`setup.${a.setupStatus}`)}</Badge>
          <Badge tone={IB_TONE[a.ibStatus]}>{ta(`ib.${a.ibStatus}`)}</Badge>
        </div>
      </div>
      <p className="text-sm">
        {a.client.displayName} ·{' '}
        <span className="text-muted" dir="ltr">
          {a.client.phone ?? a.client.email}
        </span>
      </p>
      <p className="text-sm text-muted">
        {t('ea')}: {a.product?.name ?? ta('noEa')} · {t('linked', { when: dateTime(a.createdAt) })}
      </p>
      {a.setupNote ? <p className="text-sm text-muted">{a.setupNote}</p> : null}
      {a.lastHeartbeatAt ? (
        <p className="text-xs text-muted">{ta('seen', { when: relative(a.lastHeartbeatAt) })}</p>
      ) : null}
      {a.ibNote ? <p className="text-sm text-muted">{a.ibNote}</p> : null}
      <ProblemNote error={decide.error} />
      {canDecide ? (
        <div className="flex flex-wrap gap-2">
          {a.ibStatus !== 'verified' ? (
            <Button
              size="sm"
              busy={decide.isPending && decide.variables.verified}
              onClick={() => {
                decide.mutate({ verified: true });
              }}
            >
              {t('verify')}
            </Button>
          ) : null}
          {a.ibStatus !== 'rejected' ? (
            <Button
              size="sm"
              variant="ghost"
              className="text-danger"
              onClick={() => {
                setRejecting(true);
              }}
            >
              {t('notIb')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <Dialog
        open={rejecting}
        onOpenChange={setRejecting}
        title={t('rejectTitle')}
        description={t('rejectHelp')}
      >
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            decide.mutate({ verified: false, note });
          }}
        >
          <Field label={t('note')}>
            {(p) => (
              <textarea
                {...p}
                className={textareaClass}
                value={note}
                onChange={(e) => {
                  setNote(e.target.value);
                }}
              />
            )}
          </Field>
          <Button type="submit" variant="danger" busy={decide.isPending}>
            {t('notIb')}
          </Button>
        </form>
      </Dialog>
    </Card>
  );
}

/** Clients' real MT5 accounts on our server, and the IB checks waiting for a person. */
export function StoreAccountsPage() {
  const t = useTranslations('storeAccounts');
  const me = useMe();
  const [ib, setIb] = useState<Filter>('pending');
  const accounts = useQuery({
    queryKey: ['store', 'accounts', ib],
    queryFn: () => api<StaffTradingAccountView[]>(`/store/accounts?ib=${ib}`),
    enabled: me.can('trading_account.read'),
    refetchInterval: 15_000,
  });
  return (
    <Page title={t('title')} permission="trading_account.read">
      <StoreTabs />
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('filter')}>
        {FILTERS.map((f) => (
          <Button
            key={f}
            size="sm"
            variant={f === ib ? 'primary' : 'secondary'}
            aria-pressed={f === ib}
            onClick={() => {
              setIb(f);
            }}
          >
            {t(`filters.${f}`)}
          </Button>
        ))}
      </div>
      {ib === 'pending' ? <p className="text-sm text-muted">{t('pendingHelp')}</p> : null}
      <QueryState
        query={accounts}
        empty={accounts.data?.length === 0 ? <p className="text-muted">{t('empty')}</p> : undefined}
      >
        <div className="grid gap-4 lg:grid-cols-2">
          {accounts.data?.map((a) => (
            <AccountCard key={a.id} a={a} />
          ))}
        </div>
      </QueryState>
    </Page>
  );
}
