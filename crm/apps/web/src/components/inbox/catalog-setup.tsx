'use client';

import type { CatalogView, ChannelAccountView } from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Store } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Field, Input } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { Switch } from '../ui/switch';

/**
 * Which Commerce Manager catalogue each WhatsApp number sends products from, and Meta's shop
 * button and cart switches (ADR 0042). The products themselves are managed in Commerce Manager.
 */
export function CatalogSetupCard({ accounts }: { accounts: ChannelAccountView[] }) {
  const t = useTranslations('catalog');
  const numbers = accounts.filter((a) => !a.businessApp && a.tokenSet);
  if (!numbers.length) return null;
  return (
    <Card className="flex flex-col gap-4">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Store className="size-5" aria-hidden />
          {t('setupTitle')}
        </h2>
        <p className="mt-1 text-sm text-muted">{t('setupHelp')}</p>
      </div>
      {numbers.map((a) => (
        <NumberCatalog key={a.id} account={a} />
      ))}
    </Card>
  );
}

function NumberCatalog({ account }: { account: ChannelAccountView }) {
  const t = useTranslations('catalog');
  const toast = useToast();
  const qc = useQueryClient();
  const key = ['inbox', 'channel-catalog', account.id];
  const view = useQuery({
    queryKey: key,
    queryFn: () => api<CatalogView>(`/inbox/channels/${account.id}/catalog`),
  });
  const [catalogId, setCatalogId] = useState('');
  const [showCatalog, setShowCatalog] = useState(true);
  const [cart, setCart] = useState(true);
  useEffect(() => {
    if (!view.data) return;
    setCatalogId(view.data.catalogId ?? '');
    setShowCatalog(view.data.showCatalog ?? true);
    setCart(view.data.cart ?? true);
  }, [view.data]);
  const save = useMutation({
    mutationFn: () =>
      api<CatalogView>(`/inbox/channels/${account.id}/catalog`, {
        method: 'PUT',
        body: { catalogId: catalogId.trim() || null, showCatalog, cart },
      }),
    onSuccess: (v) => {
      qc.setQueryData(key, v);
      void qc.invalidateQueries({ queryKey: ['inbox', 'catalog'] });
      toast(v.catalogId ? t('saved', { count: v.products.length }) : t('unlinked'), 'success');
    },
  });
  const idError = save.error instanceof ApiError ? save.error.fieldErrors().catalogId : undefined;

  return (
    <fieldset className="flex flex-col gap-3 rounded-xl border border-line p-3">
      <legend className="px-1 text-sm font-medium">
        {account.displayPhone ? `${account.name} (${account.displayPhone})` : account.name}
      </legend>
      {view.isPending ? (
        <Spinner label={t('loading')} />
      ) : view.error ? (
        <ProblemNote error={view.error} />
      ) : (
        <>
          {view.data.catalogId ? (
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <Badge tone={view.data.problem ? 'warning' : 'success'}>
                {view.data.problem ? t('notReadable') : t('linked')}
              </Badge>
              {view.data.problem ? null : (
                <span className="text-muted">
                  {t('productCount', { count: view.data.products.length })}
                </span>
              )}
            </p>
          ) : null}
          {view.data.problem ? (
            <p className="text-sm text-warning" dir="ltr">
              {view.data.problem}
            </p>
          ) : null}
          <Field label={t('catalogId')} hint={t('catalogIdHint')} error={idError}>
            {(a) => (
              <Input
                {...a}
                dir="ltr"
                inputMode="numeric"
                autoComplete="off"
                className="max-w-xs"
                value={catalogId}
                onChange={(e) => {
                  setCatalogId(e.target.value);
                }}
              />
            )}
          </Field>
          {(
            [
              ['showCatalog', showCatalog, setShowCatalog],
              ['cart', cart, setCart],
            ] as const
          ).map(([k, v, set]) => (
            <div key={k} className="flex max-w-md items-center justify-between gap-3 text-sm">
              <span>
                {t(k)}
                <span className="block text-xs text-muted">{t(`${k}Hint`)}</span>
              </span>
              <Switch checked={v} onCheckedChange={set} label={t(k)} />
            </div>
          ))}
          {save.error && !idError ? <ProblemNote error={save.error} /> : null}
          <div>
            <Button
              busy={save.isPending}
              onClick={() => {
                save.mutate();
              }}
            >
              {t('save')}
            </Button>
          </div>
        </>
      )}
    </fieldset>
  );
}
