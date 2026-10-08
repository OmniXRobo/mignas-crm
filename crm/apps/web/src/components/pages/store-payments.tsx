'use client';

import { NETWORK_LABELS, type StaffPaymentView } from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { useMoney } from '@/lib/money';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { Field } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { QueryState } from '../ui/query-state';
import { textareaClass } from './store-products';
import { StoreTabs } from './store-tabs';

const QUEUES = ['review', 'checking', 'confirmed', 'rejected', 'all'] as const;
type Queue = (typeof QUEUES)[number];

type Decision =
  { action: 'confirm' } | { action: 'reject'; reason: string } | { action: 'recheck' };

function PaymentCard({ p, canVerify }: { p: StaffPaymentView; canVerify: boolean }) {
  const t = useTranslations('storePayments');
  const ts = useTranslations('store');
  const tk = useTranslations('checkout');
  const money = useMoney();
  const { dateTime } = useDates();
  const qc = useQueryClient();
  const notify = useToast();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const decide = useMutation({
    mutationFn: (body: Decision) =>
      api(`/store/payments/${p.id}/decision`, { method: 'POST', body }),
    onSuccess: (_r, body) => {
      setRejecting(false);
      setReason('');
      notify(t(`done.${body.action}`));
      void qc.invalidateQueries({ queryKey: ['store'] });
    },
  });
  const open = p.status === 'checking';
  const short = p.receivedMinor !== null && p.receivedMinor < p.amountMinor;

  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-semibold">
            {p.product.name} · {ts(`period.${p.period}`)}
          </h2>
          <p className="text-sm text-muted">
            {p.client.displayName} · <span dir="ltr">{p.client.phone ?? p.client.email}</span>
          </p>
        </div>
        <Badge
          tone={
            p.status === 'confirmed' ? 'success' : p.status === 'rejected' ? 'danger' : 'warning'
          }
        >
          {open && p.autoChecking ? (
            <Loader2 className="me-1 size-3 animate-spin" aria-hidden />
          ) : null}
          {tk(`status.${open && !p.autoChecking ? 'review' : p.status}`)}
        </Badge>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted">{t('due')}</dt>
          <dd className="font-medium">{money(p.amountMinor)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">{t('received')}</dt>
          <dd className={cn('font-medium', short && 'text-danger')}>
            {p.receivedMinor === null ? '—' : money(p.receivedMinor)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">{tk('network')}</dt>
          <dd>{NETWORK_LABELS[p.network]}</dd>
        </div>
        <div className="col-span-2 sm:col-span-3">
          <dt className="text-xs text-muted">{t('sentAt')}</dt>
          <dd>{dateTime(p.createdAt)}</dd>
        </div>
      </dl>
      {p.txHash ? (
        <p className="flex flex-wrap items-center gap-2 text-xs break-all" dir="ltr">
          {p.txHash}
          {p.explorerUrl ? (
            <a
              href={p.explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-link"
            >
              {tk('explorer')}
              <ExternalLink className="size-3" aria-hidden />
            </a>
          ) : null}
        </p>
      ) : (
        <p className="text-sm text-muted">{t('noHash')}</p>
      )}
      {p.checkNote && open ? <p className="text-sm text-muted">{p.checkNote}</p> : null}
      {p.rejectReason && p.status === 'rejected' ? (
        <p className="text-sm text-danger">{p.rejectReason}</p>
      ) : null}
      {p.verifiedAt ? (
        <p className="text-xs text-muted">
          {p.verifiedBy === 'chain'
            ? t('byChain', { when: dateTime(p.verifiedAt) })
            : t('byStaff', { name: p.verifiedByName ?? '—', when: dateTime(p.verifiedAt) })}
        </p>
      ) : null}
      {p.hasReceipt ? (
        <a
          href={`/api/v1/store/payments/${p.id}/receipt`}
          target="_blank"
          rel="noopener"
          className="text-sm text-link hover:underline"
        >
          {tk('viewReceipt')}
        </a>
      ) : null}
      <ProblemNote error={decide.error} />
      {canVerify && open ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            busy={decide.isPending && decide.variables.action === 'confirm'}
            onClick={() => {
              if (window.confirm(t('confirmAsk', { amount: money(p.amountMinor) })))
                decide.mutate({ action: 'confirm' });
            }}
          >
            {t('confirm')}
          </Button>
          {p.txHash ? (
            <Button
              size="sm"
              variant="secondary"
              busy={decide.isPending && decide.variables.action === 'recheck'}
              onClick={() => {
                decide.mutate({ action: 'recheck' });
              }}
            >
              {t('recheck')}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            className="text-danger"
            onClick={() => {
              setRejecting(true);
            }}
          >
            {t('reject')}
          </Button>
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
            decide.mutate({ action: 'reject', reason });
          }}
        >
          <Field label={t('reason')}>
            {(f) => (
              <textarea
                {...f}
                className={textareaClass}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                }}
              />
            )}
          </Field>
          <ProblemNote error={decide.error} />
          <Button
            type="submit"
            variant="danger"
            busy={decide.isPending}
            disabled={reason.trim().length < 3}
          >
            {t('reject')}
          </Button>
        </form>
      </Dialog>
    </Card>
  );
}

/** Crypto payments: most confirm themselves on the chain; the rest wait here for a person. */
export function StorePaymentsPage() {
  const t = useTranslations('storePayments');
  const me = useMe();
  const [queue, setQueue] = useState<Queue>('review');
  const payments = useQuery({
    queryKey: ['store', 'payments', queue],
    queryFn: () => api<StaffPaymentView[]>(`/store/payments?queue=${queue}`),
    enabled: me.can('payment.read'),
    refetchInterval: queue === 'review' || queue === 'checking' ? 15_000 : false,
  });
  return (
    <Page title={t('title')} permission="payment.read">
      <StoreTabs />
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('queue')}>
        {QUEUES.map((q) => (
          <Button
            key={q}
            size="sm"
            variant={q === queue ? 'primary' : 'secondary'}
            aria-pressed={q === queue}
            onClick={() => {
              setQueue(q);
            }}
          >
            {t(`queues.${q}`)}
          </Button>
        ))}
      </div>
      <p className="text-sm text-muted">{t(`queueHelp.${queue}`)}</p>
      <QueryState
        query={payments}
        empty={payments.data?.length === 0 ? <p className="text-muted">{t('empty')}</p> : undefined}
      >
        <div className="grid gap-4 lg:grid-cols-2">
          {payments.data?.map((p) => (
            <PaymentCard key={p.id} p={p} canVerify={me.can('payment.verify')} />
          ))}
        </div>
      </QueryState>
    </Page>
  );
}
