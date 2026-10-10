'use client';

import { type OrderView, PLAN_PERIODS, type PlanPeriod, type ProductView } from '@flydesk/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Bot, CheckCircle2, Gift } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { useMoney } from '@/lib/money';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { ProblemNote } from '../ui/problem';
import { Icon3D as Icon3DTile } from './icon-3d';
import { portalApi, QueryState } from './portal-shell';

export const fileUrl = (id: string, download = false) =>
  `/api/v1/portal/store/files/${id}${download ? '?download=1' : ''}`;

/**
 * Small glossy "3D" icons for the store cards: a raised tile with light from the top-left,
 * a soft drop shadow and a highlight. Pure SVG, so they stay sharp and follow no theme colour.
 */
export function Icon3D({
  kind,
  className,
}: {
  kind: 'robot' | 'gold' | 'chart' | 'guide';
  className?: string;
}) {
  const id = useId().replace(/:/g, '');
  const tile =
    kind === 'gold'
      ? ['#fff3c4', '#f0b429', '#8a5a00']
      : kind === 'guide'
        ? ['#c7f9ff', '#22b8cf', '#0b4f6c']
        : ['#b9fbe0', '#10b981', '#064e3b'];
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden>
      <defs>
        <linearGradient id={`t${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={tile[0]} />
          <stop offset=".45" stopColor={tile[1]} />
          <stop offset="1" stopColor={tile[2]} />
        </linearGradient>
        <linearGradient id={`g${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff7d6" />
          <stop offset=".5" stopColor="#f0cd72" />
          <stop offset="1" stopColor="#a8761c" />
        </linearGradient>
        <radialGradient id={`h${id}`} cx=".3" cy=".2" r=".7">
          <stop offset="0" stopColor="#fff" stopOpacity=".55" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="32" cy="58" rx="20" ry="4" fill="#000" opacity=".35" />
      <rect x="6" y="8" width="52" height="46" rx="14" fill={tile[2]} />
      <rect x="6" y="4" width="52" height="46" rx="14" fill={`url(#t${id})`} />
      <rect x="6" y="4" width="52" height="46" rx="14" fill={`url(#h${id})`} />
      {kind === 'robot' ? (
        <g>
          <rect x="30" y="9" width="4" height="7" rx="2" fill={`url(#g${id})`} />
          <circle cx="32" cy="9" r="3" fill="#ecfdf5" />
          <rect x="16" y="16" width="32" height="26" rx="9" fill="#e8f3ee" />
          <rect x="20" y="21" width="24" height="12" rx="5" fill="#062b20" />
          <circle cx="27" cy="27" r="3" fill="#3fe3a8" />
          <circle cx="37" cy="27" r="3" fill="#3fe3a8" />
          <path
            d="M26 37 Q32 40 38 37"
            stroke="#10b981"
            strokeWidth="2"
            fill="none"
            strokeLinecap="round"
          />
        </g>
      ) : null}
      {kind === 'gold' ? (
        <g>
          <polygon points="14,30 32,22 50,30 32,38" fill={`url(#g${id})`} />
          <polygon points="14,30 32,38 32,44 14,36" fill="#9a6a12" />
          <polygon points="32,38 50,30 50,36 32,44" fill="#c08a24" />
          <text x="32" y="33" textAnchor="middle" fontSize="7" fontWeight="800" fill="#6b4500">
            Au
          </text>
        </g>
      ) : null}
      {kind === 'chart' ? (
        <g>
          <rect x="16" y="30" width="7" height="12" rx="2" fill="#ecfdf5" opacity=".85" />
          <rect x="28" y="24" width="7" height="18" rx="2" fill="#ecfdf5" opacity=".9" />
          <rect x="40" y="16" width="7" height="26" rx="2" fill="#fff" />
          <path
            d="M15 26 L27 19 L35 22 L48 11"
            stroke={`url(#g${id})`}
            strokeWidth="3"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      ) : null}
      {kind === 'guide' ? (
        <g>
          <path d="M14 16 Q23 12 32 17 V42 Q23 37 14 41 Z" fill="#f0fdff" />
          <path d="M50 16 Q41 12 32 17 V42 Q41 37 50 41 Z" fill="#dff7fb" />
          <path
            d="M18 22 H28 M18 27 H28 M36 22 H46 M36 27 H46 M36 32 H43"
            stroke="#0b4f6c"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <circle cx="23" cy="34" r="3" fill={`url(#g${id})`} />
        </g>
      ) : null}
    </svg>
  );
}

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
      <div className="flex items-start gap-3">
        <Icon3D kind="robot" className="size-14 shrink-0" />
        <div className="min-w-0 flex-1">
          <h2 className="text-lg leading-tight font-semibold">{p.name}</h2>
          <p className="mt-0.5 text-sm text-muted">{t('model', { model: p.model })}</p>
        </div>
      </div>
      {p.owned || p.ibFree ? (
        <div className="flex flex-wrap gap-1.5">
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
      ) : null}
      {p.tagline ? <p className="text-sm leading-relaxed">{p.tagline}</p> : null}
      {p.markets ? (
        <div className="flex items-center gap-2.5 rounded-xl border border-line bg-surface2/60 px-3 py-2">
          <Icon3D kind="gold" className="size-8 shrink-0" />
          <div className="min-w-0 text-sm">
            <span className="block text-xs text-muted">{t('markets')}</span>
            <span dir="ltr" className="font-medium">
              {p.markets}
            </span>
          </div>
        </div>
      ) : null}
      {p.description ? (
        <details>
          <summary className="cursor-pointer text-sm font-medium text-link">{t('more')}</summary>
          <p className="mt-2 text-sm leading-relaxed whitespace-pre-line">{p.description}</p>
        </details>
      ) : null}
      {sheets.length ? (
        <div className="grid grid-cols-2 gap-2">
          {sheets.map((f) => (
            <a
              key={f.id}
              href={fileUrl(f.id)}
              target="_blank"
              rel="noopener"
              title={f.fileName}
              className="px-lift flex items-center gap-2.5 rounded-xl border border-line bg-surface2/60 p-2.5 transition-colors hover:border-primary"
            >
              <Icon3D kind={f.kind === 'guide' ? 'guide' : 'chart'} className="size-9 shrink-0" />
              <span className="min-w-0">
                <span className="block text-sm leading-tight font-medium">
                  {t(f.kind === 'guide' ? 'docGuide' : 'docPerformance')}
                </span>
                <span className="text-xs text-muted">{t('docPdf')}</span>
              </span>
            </a>
          ))}
        </div>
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
        <h1 className="flex items-center gap-3 text-2xl font-semibold">
          <Icon3DTile icon={Bot} tone="blue" size="sm" />
          <span>{t('title')}</span>
        </h1>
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
