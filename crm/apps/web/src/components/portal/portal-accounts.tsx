'use client';

import type { ProductView, TradingAccountView } from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Server, ServerCog } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type SyntheticEvent, useState } from 'react';
import { ApiError } from '@/lib/api';
import { useDates } from '@/lib/format';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { PasswordInput } from '../ui/password-input';
import { ProblemNote } from '../ui/problem';
import { Icon3D } from './icon-3d';
import { IbButton, portalApi, QueryState, useIb } from './portal-shell';

const SETUP_TONE = {
  none: 'neutral',
  queued: 'warning',
  installing: 'warning',
  running: 'success',
  stopping: 'warning',
  stopped: 'neutral',
  error: 'danger',
} as const;

const IB_TONE = {
  not_ib: 'neutral',
  pending: 'warning',
  verified: 'success',
  rejected: 'danger',
} as const;

function AddAccount({ products, onDone }: { products: ProductView[]; onDone: () => void }) {
  const t = useTranslations('accounts');
  const ib = useIb();
  const [form, setForm] = useState({
    broker: '',
    server: '',
    login: '',
    password: '',
    productId: '',
    viaIb: false,
  });
  const add = useMutation({
    mutationFn: () =>
      portalApi<TradingAccountView>('/portal/store/accounts', {
        body: { ...form, productId: form.productId || null },
      }),
    onSuccess: onDone,
  });
  const errors: Record<string, string> =
    add.error instanceof ApiError ? add.error.fieldErrors() : {};
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
  };
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    add.mutate();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <Field label={t('broker')} error={errors.broker}>
        {(p) => <Input {...p} value={form.broker} onChange={set('broker')} autoComplete="off" />}
      </Field>
      <Field label={t('server')} hint={t('serverHint')} error={errors.server}>
        {(p) => (
          <Input {...p} value={form.server} onChange={set('server')} dir="ltr" autoComplete="off" />
        )}
      </Field>
      <Field label={t('login')} error={errors.login}>
        {(p) => (
          <Input
            {...p}
            value={form.login}
            onChange={set('login')}
            inputMode="numeric"
            dir="ltr"
            autoComplete="off"
          />
        )}
      </Field>
      <Field label={t('password')} hint={t('passwordHint')} error={errors.password}>
        {(p) => (
          <PasswordInput
            {...p}
            value={form.password}
            onChange={set('password')}
            autoComplete="new-password"
          />
        )}
      </Field>
      <Field label={t('ea')} error={errors.productId}>
        {(p) => (
          <Select {...p} value={form.productId} onChange={set('productId')}>
            <option value="">{t('chooseLater')}</option>
            {products.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name} ({x.model})
              </option>
            ))}
          </Select>
        )}
      </Field>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1 size-4 accent-primary"
          checked={form.viaIb}
          onChange={(e) => {
            setForm((f) => ({ ...f, viaIb: e.target.checked }));
          }}
        />
        <span>
          {t('viaIb')}
          <span className="block text-muted">{t('viaIbHint')}</span>
        </span>
      </label>
      {ib.data?.brokers.length && !form.viaIb ? (
        <div className="flex flex-col gap-2 rounded-lg bg-surface2 p-3 text-sm">
          <p>{t('noAccountYet')}</p>
          <div className="flex flex-wrap gap-2">
            {ib.data.brokers.map((b) => (
              <IbButton key={b.link} ib={b} compact />
            ))}
          </div>
        </div>
      ) : null}
      {Object.keys(errors).length ? null : <ProblemNote error={add.error} />}
      <Button type="submit" busy={add.isPending}>
        {t('add')}
      </Button>
    </form>
  );
}

function AccountCard({ a, products }: { a: TradingAccountView; products: ProductView[] }) {
  const t = useTranslations('accounts');
  const qc = useQueryClient();
  const { relative } = useDates();
  const [pw, setPw] = useState(false);
  const [password, setPassword] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: ['portal'] });
  const patch = useMutation({
    mutationFn: (body: { productId?: string | null; running?: boolean; password?: string }) =>
      portalApi<TradingAccountView>(`/portal/store/accounts/${a.id}`, { method: 'PATCH', body }),
    onSuccess: () => {
      setPw(false);
      setPassword('');
      void refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () => portalApi(`/portal/store/accounts/${a.id}`, { method: 'DELETE' }),
    onSuccess: () => void refresh(),
  });
  const live = ['queued', 'installing', 'running'].includes(a.setupStatus);

  return (
    <Card className="flex flex-col gap-3">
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
          <Badge tone={SETUP_TONE[a.setupStatus]}>{t(`setup.${a.setupStatus}`)}</Badge>
          {a.ibStatus !== 'not_ib' ? (
            <Badge tone={IB_TONE[a.ibStatus]}>{t(`ib.${a.ibStatus}`)}</Badge>
          ) : null}
        </div>
      </div>
      {a.setupNote ? <p className="text-sm text-muted">{a.setupNote}</p> : null}
      {a.ibNote && a.ibStatus === 'rejected' ? (
        <p className="text-sm text-danger">{a.ibNote}</p>
      ) : null}
      {a.lastHeartbeatAt && a.setupStatus === 'running' ? (
        <p className="text-xs text-muted">{t('seen', { when: relative(a.lastHeartbeatAt) })}</p>
      ) : null}
      <Field label={t('ea')}>
        {(p) => (
          <Select
            {...p}
            value={a.product?.id ?? ''}
            disabled={patch.isPending}
            onChange={(e) => {
              patch.mutate({ productId: e.target.value || null });
            }}
          >
            <option value="">{t('noEa')}</option>
            {products.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name} ({x.model})
              </option>
            ))}
          </Select>
        )}
      </Field>
      <ProblemNote error={patch.error ?? remove.error} />
      <div className="flex flex-wrap gap-2">
        {a.product ? (
          <Button
            size="sm"
            variant={live ? 'secondary' : 'primary'}
            busy={patch.isPending}
            onClick={() => {
              patch.mutate({ running: !live });
            }}
          >
            {live ? t('stop') : t('start')}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setPw(true);
          }}
        >
          {t('changePassword')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="ms-auto text-danger"
          busy={remove.isPending}
          onClick={() => {
            if (window.confirm(t('removeConfirm', { login: a.login }))) remove.mutate();
          }}
        >
          {t('remove')}
        </Button>
      </div>
      <Dialog
        open={pw}
        onOpenChange={setPw}
        title={t('changePassword')}
        description={t('passwordHint')}
      >
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            patch.mutate({ password });
          }}
        >
          <Field label={t('password')}>
            {(p) => (
              <PasswordInput
                {...p}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                }}
                autoComplete="new-password"
              />
            )}
          </Field>
          <Button type="submit" busy={patch.isPending} disabled={password.length < 4}>
            {t('savePassword')}
          </Button>
        </form>
      </Dialog>
    </Card>
  );
}

/** Real MT5 accounts we run the EA on, on our server (item 5). */
export function PortalAccounts() {
  const t = useTranslations('accounts');
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const accounts = useQuery({
    queryKey: ['portal', 'accounts'],
    queryFn: () => portalApi<TradingAccountView[]>('/portal/store/accounts'),
    refetchInterval: (q) =>
      q.state.data?.some((a) => ['queued', 'installing', 'stopping'].includes(a.setupStatus))
        ? 5000
        : false,
  });
  const products = useQuery({
    queryKey: ['portal', 'products'],
    queryFn: () => portalApi<ProductView[]>('/portal/store/products'),
  });

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-3 text-2xl font-semibold">
            <Icon3D icon={ServerCog} tone="violet" size="sm" />
            <span>{t('title')}</span>
          </h1>
          <p className="max-w-2xl text-sm text-muted">{t('help')}</p>
        </div>
        <Button
          onClick={() => {
            setAdding(true);
          }}
        >
          <Plus className="size-4" aria-hidden />
          {t('addTitle')}
        </Button>
      </div>
      <QueryState
        query={accounts}
        empty={accounts.data?.length === 0 ? <p className="text-muted">{t('empty')}</p> : undefined}
      >
        <div className="grid gap-4 lg:grid-cols-2">
          {accounts.data?.map((a) => (
            <AccountCard key={a.id} a={a} products={products.data ?? []} />
          ))}
        </div>
      </QueryState>
      <Dialog
        open={adding}
        onOpenChange={setAdding}
        title={t('addTitle')}
        description={t('addHelp')}
      >
        <AddAccount
          products={products.data ?? []}
          onDone={() => {
            setAdding(false);
            void qc.invalidateQueries({ queryKey: ['portal'] });
          }}
        />
      </Dialog>
    </div>
  );
}
