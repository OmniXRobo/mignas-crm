'use client';

import {
  type ClientRef,
  PLAN_PERIODS,
  type PlanPeriod,
  type StaffLicenceView,
  type StaffProductView,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useDeferredValue, useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { QueryState } from '../ui/query-state';
import { textareaClass } from './store-products';
import { StoreTabs } from './store-tabs';

const FILTERS = ['active', 'expired', 'revoked', 'all'] as const;
type Filter = (typeof FILTERS)[number];
const STATUS_TONE = { active: 'success', expired: 'neutral', revoked: 'danger' } as const;

function IssueForm({ onDone }: { onDone: () => void }) {
  const t = useTranslations('storeLicences');
  const ts = useTranslations('store');
  const [search, setSearch] = useState('');
  const q = useDeferredValue(search);
  const [client, setClient] = useState<ClientRef | null>(null);
  const [productId, setProductId] = useState('');
  const [period, setPeriod] = useState<PlanPeriod>('monthly');
  const clients = useQuery({
    queryKey: ['store', 'clients', q],
    queryFn: () => api<ClientRef[]>(`/store/clients?search=${encodeURIComponent(q)}`),
    enabled: !client,
  });
  const products = useQuery({
    queryKey: ['store', 'products'],
    queryFn: () => api<StaffProductView[]>('/store/products'),
  });
  const issue = useMutation({
    mutationFn: () =>
      api('/store/licences', {
        body: { portalAccountId: client?.id, productId, period },
      }),
    onSuccess: onDone,
  });

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        issue.mutate();
      }}
    >
      {client ? (
        <div className="flex items-center justify-between gap-2 rounded-lg bg-surface2 p-3 text-sm">
          <span>
            <span className="font-medium">{client.displayName}</span>
            <span className="block text-muted" dir="ltr">
              {client.email}
            </span>
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setClient(null);
            }}
          >
            {t('change')}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <Field label={t('client')} hint={t('clientHint')}>
            {(p) => (
              <Input
                {...p}
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                }}
                placeholder={t('searchClients')}
              />
            )}
          </Field>
          <ul className="flex max-h-56 flex-col overflow-y-auto rounded-lg border border-line">
            {clients.data?.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className="w-full px-3 py-2 text-start text-sm hover:bg-surface2"
                  onClick={() => {
                    setClient(c);
                  }}
                >
                  {c.displayName}
                  <span className="block text-xs text-muted" dir="ltr">
                    {c.email}
                    {c.phone ? ` · ${c.phone}` : ''}
                  </span>
                </button>
              </li>
            ))}
            {clients.data?.length === 0 ? (
              <li className="px-3 py-2 text-sm text-muted">{t('noClients')}</li>
            ) : null}
          </ul>
        </div>
      )}
      <Field label={t('ea')}>
        {(p) => (
          <Select
            {...p}
            value={productId}
            onChange={(e) => {
              setProductId(e.target.value);
            }}
          >
            <option value="">{t('chooseEa')}</option>
            {products.data
              ?.filter((x) => x.status !== 'archived')
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name} ({x.model})
                </option>
              ))}
          </Select>
        )}
      </Field>
      <Field label={t('plan')}>
        {(p) => (
          <Select
            {...p}
            value={period}
            onChange={(e) => {
              setPeriod(e.target.value as PlanPeriod);
            }}
          >
            {PLAN_PERIODS.map((k) => (
              <option key={k} value={k}>
                {ts(`period.${k}`)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <p className="text-sm text-muted">{t('issueNote')}</p>
      <ProblemNote error={issue.error} />
      <Button type="submit" busy={issue.isPending} disabled={!client || !productId}>
        {t('issue')}
      </Button>
    </form>
  );
}

function LicenceRow({ l }: { l: StaffLicenceView }) {
  const t = useTranslations('storeLicences');
  const tl = useTranslations('licences');
  const ts = useTranslations('store');
  const me = useMe();
  const { dateTime } = useDates();
  const qc = useQueryClient();
  const notify = useToast();
  const [revoking, setRevoking] = useState(false);
  const [reason, setReason] = useState('');
  const done = (msg: string) => {
    notify(msg);
    void qc.invalidateQueries({ queryKey: ['store', 'licences'] });
  };
  const revoke = useMutation({
    mutationFn: () => api(`/store/licences/${l.id}/revoke`, { method: 'POST', body: { reason } }),
    onSuccess: () => {
      setRevoking(false);
      setReason('');
      done(t('revoked'));
    },
  });
  const release = useMutation({
    mutationFn: () => api(`/store/licences/${l.id}/release`, { method: 'POST' }),
    onSuccess: () => {
      done(t('released'));
    },
  });

  return (
    <Card className="flex flex-col gap-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-semibold">
            {l.product.name}{' '}
            <span className="text-sm font-normal text-muted">({l.product.model})</span>
          </h2>
          <p className="text-sm text-muted">
            {l.client.displayName} · <span dir="ltr">{l.client.phone ?? l.client.email}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          <Badge tone={STATUS_TONE[l.status]}>{tl(`status.${l.status}`)}</Badge>
          <Badge>{t(`source.${l.source}`)}</Badge>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-xs text-muted">{tl('key')}</dt>
          <dd className="font-mono" dir="ltr">
            {l.keyPrefix}…
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">{tl('plan')}</dt>
          <dd>{l.period ? ts(`period.${l.period}`) : '—'}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">{tl('expires')}</dt>
          <dd>{l.expiresAt ? dateTime(l.expiresAt) : tl('never')}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">{tl('account')}</dt>
          <dd dir="ltr">{l.accountLogin ?? tl('anyAccount')}</dd>
        </div>
      </dl>
      <p className="text-xs text-muted">
        {l.issuedByName
          ? t('issuedBy', { name: l.issuedByName, when: dateTime(l.startsAt) })
          : t('since', { when: dateTime(l.startsAt) })}
        {l.lastCheckAt ? ` · ${t('lastCheck', { when: dateTime(l.lastCheckAt) })}` : ''}
      </p>
      {l.revokeReason ? <p className="text-sm text-danger">{l.revokeReason}</p> : null}
      <ProblemNote error={revoke.error ?? release.error} />
      {l.status === 'active' ? (
        <div className="flex flex-wrap gap-2">
          {l.accountLogin && me.can('license.issue') ? (
            <Button
              size="sm"
              variant="secondary"
              busy={release.isPending}
              onClick={() => {
                if (window.confirm(t('releaseConfirm', { login: l.accountLogin ?? '' })))
                  release.mutate();
              }}
            >
              {t('release')}
            </Button>
          ) : null}
          {me.can('license.revoke') ? (
            <Button
              size="sm"
              variant="ghost"
              className="text-danger"
              onClick={() => {
                setRevoking(true);
              }}
            >
              {t('revoke')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <Dialog
        open={revoking}
        onOpenChange={setRevoking}
        title={t('revokeTitle')}
        description={t('revokeHelp')}
      >
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            revoke.mutate();
          }}
        >
          <Field label={t('reason')}>
            {(p) => (
              <textarea
                {...p}
                className={textareaClass}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                }}
              />
            )}
          </Field>
          <Button
            type="submit"
            variant="danger"
            busy={revoke.isPending}
            disabled={reason.trim().length < 3}
          >
            {t('revoke')}
          </Button>
        </form>
      </Dialog>
    </Card>
  );
}

/** Every licence key the company has given out, by purchase, IB account or by hand. */
export function StoreLicencesPage() {
  const t = useTranslations('storeLicences');
  const me = useMe();
  const qc = useQueryClient();
  const notify = useToast();
  const [status, setStatus] = useState<Filter>('active');
  const [search, setSearch] = useState('');
  const q = useDeferredValue(search.trim());
  const [issuing, setIssuing] = useState(false);
  const licences = useQuery({
    queryKey: ['store', 'licences', status, q],
    queryFn: () =>
      api<StaffLicenceView[]>(`/store/licences?status=${status}&search=${encodeURIComponent(q)}`),
    enabled: me.can('license.read'),
  });
  return (
    <Page
      title={t('title')}
      permission="license.read"
      actions={
        me.can('license.issue') ? (
          <Button
            onClick={() => {
              setIssuing(true);
            }}
          >
            <Plus className="size-4" aria-hidden />
            {t('issueTitle')}
          </Button>
        ) : null
      }
    >
      <StoreTabs />
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <Search
            className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <Input
            aria-label={t('search')}
            placeholder={t('search')}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
            }}
            className="ps-9"
          />
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label={t('filter')}>
          {FILTERS.map((f) => (
            <Button
              key={f}
              size="sm"
              variant={f === status ? 'primary' : 'secondary'}
              aria-pressed={f === status}
              onClick={() => {
                setStatus(f);
              }}
            >
              {t(`filters.${f}`)}
            </Button>
          ))}
        </div>
      </div>
      <QueryState
        query={licences}
        empty={licences.data?.length === 0 ? <p className="text-muted">{t('empty')}</p> : undefined}
      >
        <div className={cn('grid gap-4 lg:grid-cols-2')}>
          {licences.data?.map((l) => (
            <LicenceRow key={l.id} l={l} />
          ))}
        </div>
      </QueryState>
      <Dialog
        open={issuing}
        onOpenChange={setIssuing}
        title={t('issueTitle')}
        description={t('issueHelp')}
      >
        <IssueForm
          onDone={() => {
            setIssuing(false);
            notify(t('issued'));
            void qc.invalidateQueries({ queryKey: ['store', 'licences'] });
          }}
        />
      </Dialog>
    </Page>
  );
}
