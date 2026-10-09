'use client';

import { type OrderView, PLAN_PERIODS, type PlanPeriod, type ProductView } from '@flydesk/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckCircle2, FileText, Gift } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useMoney } from '@/lib/money';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { ProblemNote } from '../ui/problem';
import { portalApi, QueryState } from './portal-shell';

export const fileUrl = (id: string, download = false) =>
  `/api/v1/portal/store/files/${id}${download ? '?download=1' : ''}`;

function ProductCard({ p }: { p: ProductView }) {
  const t = useTranslations('store');
  const money = useMoney();
  const router = useRouter();
  const offered = PLAN_PERIODS.filter((k) => p.prices[k] !== null);
  const [period, setPeriod] = useState<PlanPeriod | undefined>(offered[0]);
  const buy = useMutation({
    mutationFn: () =>
      portalApi<OrderView>('/portal/store/orders', { body: { productId: p.id, period } }),
    onSuccess: (o) => {
      router.push(`/checkout/${o.id}`);
    },
  });
  const sheets = p.files.filter((f) => f.kind === 'performance' || f.kind === 'guide');
  const image = p.files.find((f) => f.kind === 'image');

  return (
    <Card className="flex flex-col gap-4">
      {image ? (
        <img
          src={fileUrl(image.id)}
          alt=""
          className="aspect-video w-full rounded-lg object-cover"
          loading="lazy"
        />
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">{p.name}</h2>
          <p className="text-sm text-muted">{t('model', { model: p.model })}</p>
        </div>
        <div className="flex flex-wrap gap-1">
          {p.owned ? (
            <Badge tone="success">
              <CheckCircle2 className="me-1 size-3" aria-hidden />
              {t('owned')}
            </Badge>
          ) : null}
          {p.ibFree ? (
            <Badge tone="primary">
              <Gift className="me-1 size-3" aria-hidden />
              {t('ibFree')}
            </Badge>
          ) : null}
        </div>
      </div>
      {p.tagline ? <p className="text-sm">{p.tagline}</p> : null}
      {p.markets ? (
        <p className="text-sm text-muted">
          {t('markets')}: <span dir="ltr">{p.markets}</span>
        </p>
      ) : null}
      {p.description ? (
        <details>
          <summary className="cursor-pointer text-sm font-medium text-link">{t('more')}</summary>
          <p className="mt-2 text-sm whitespace-pre-line">{p.description}</p>
        </details>
      ) : null}
      {sheets.length ? (
        <ul className="flex flex-col gap-1">
          {sheets.map((f) => (
            <li key={f.id}>
              <a
                href={fileUrl(f.id)}
                target="_blank"
                rel="noopener"
                className="inline-flex items-center gap-2 text-sm text-link hover:underline"
              >
                <FileText className="size-4" aria-hidden />
                {t(f.kind === 'guide' ? 'guidePdf' : 'performance')}: {f.fileName}
              </a>
            </li>
          ))}
        </ul>
      ) : null}

      {offered.length ? (
        <div className="mt-auto flex flex-col gap-3">
          <fieldset>
            <legend className="mb-2 text-sm font-medium">{t('choosePlan')}</legend>
            <div className="grid grid-cols-3 gap-2">
              {offered.map((k) => (
                <label
                  key={k}
                  className={cn(
                    'flex cursor-pointer flex-col items-center rounded-lg border p-2 text-center',
                    period === k ? 'border-primary bg-surface2' : 'border-line',
                  )}
                >
                  <input
                    type="radio"
                    name={`plan-${p.id}`}
                    value={k}
                    checked={period === k}
                    onChange={() => {
                      setPeriod(k);
                    }}
                    className="sr-only"
                  />
                  <span className="text-xs text-muted">{t(`period.${k}`)}</span>
                  <span className="font-semibold">{money(p.prices[k] ?? 0, p.currency)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <ProblemNote error={buy.error} />
          <Button
            busy={buy.isPending}
            disabled={!period}
            onClick={() => {
              buy.mutate();
            }}
          >
            {p.owned ? t('renew') : t('buy')}
          </Button>
        </div>
      ) : (
        <p className="mt-auto text-sm text-muted">{t('ibOnly')}</p>
      )}
    </Card>
  );
}

/** The EA store: every EA with its plans (items 1 and 8). */
export function PortalStore() {
  const t = useTranslations('store');
  const products = useQuery({
    queryKey: ['portal', 'products'],
    queryFn: () => portalApi<ProductView[]>('/portal/store/products'),
  });
  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted">{t('help')}</p>
      </div>
      <QueryState
        query={products}
        empty={products.data?.length === 0 ? <p className="text-muted">{t('empty')}</p> : undefined}
      >
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {products.data?.map((p) => (
            <ProductCard key={p.id} p={p} />
          ))}
        </div>
      </QueryState>
    </div>
  );
}
