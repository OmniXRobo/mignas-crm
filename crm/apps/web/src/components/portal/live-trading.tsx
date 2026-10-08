'use client';

import { useQuery } from '@tanstack/react-query';
import { Activity } from 'lucide-react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useDates } from '@/lib/format';
import { Badge } from '../ui/badge';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { portalApi, QueryState } from './portal-shell';

interface Snapshot {
  account: {
    login: string;
    server: string;
    company?: string;
    currency: string;
    leverage?: number;
    balance: number;
    equity: number;
    margin: number;
    freeMargin: number;
    profit: number;
  };
  positions: {
    ticket: string;
    symbol: string;
    type: 'buy' | 'sell';
    volume: number;
    openPrice: number;
    currentPrice: number;
    sl?: number;
    tp?: number;
    profit: number;
    openTime: string;
  }[];
  deals: {
    ticket: string;
    symbol: string;
    type: 'buy' | 'sell';
    volume: number;
    price: number;
    profit: number;
    time: string;
  }[];
}

interface Feed {
  id: string;
  name: string;
  updatedAt: string | null;
  online: boolean;
  snapshot: Snapshot | null;
  history: { t: string; equity: number; balance: number }[];
}

/** Equity over the last week as a light line; no chart library needed. */
function EquityChart({
  points,
  label,
}: {
  points: { t: string; equity: number }[];
  label: string;
}) {
  if (points.length < 2) return null;
  const w = 600;
  const h = 120;
  const values = points.map((p) => p.equity);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const d = points
    .map((p, i) => {
      const x = (i / (points.length - 1)) * w;
      const y = h - 8 - ((p.equity - min) / span) * (h - 16);
      return `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg
      viewBox={`0 0 ${String(w)} ${String(h)}`}
      className="h-28 w-full text-primary"
      role="img"
      aria-label={label}
      preserveAspectRatio="none"
    >
      <path
        d={`${d} L${String(w)},${String(h)} L0,${String(h)} Z`}
        className="fill-current opacity-10"
      />
      <path
        d={d}
        className="stroke-current"
        fill="none"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/** Our own MT5 accounts, live (item 18). Refreshes every 5 seconds while the page is open. */
export function LiveTrading() {
  const t = useTranslations('live');
  const f = useFormatter();
  const locale = useLocale();
  const { relative } = useDates();
  const feeds = useQuery({
    queryKey: ['portal', 'live'],
    queryFn: () => portalApi<Feed[]>('/portal/store/live'),
    refetchInterval: 5000,
  });
  const money = (v: number, currency: string) =>
    f.number(v, { style: 'currency', currency, maximumFractionDigits: 2 });
  const num = (v: number) =>
    new Intl.NumberFormat(locale === 'ar' ? 'ar-AE' : 'en-US', { maximumFractionDigits: 5 }).format(
      v,
    );
  const tone = (v: number) => (v > 0 ? 'text-success' : v < 0 ? 'text-danger' : 'text-muted');

  return (
    <section aria-labelledby="live-title" className="flex flex-col gap-3">
      <h2 id="live-title" className="flex items-center gap-2 text-lg font-semibold">
        <Activity className="size-5 text-primary" aria-hidden />
        {t('title')}
      </h2>
      <QueryState
        query={feeds}
        empty={
          feeds.data?.length === 0 ? <p className="text-sm text-muted">{t('none')}</p> : undefined
        }
      >
        {feeds.data?.map((feed) => {
          const s = feed.snapshot;
          return (
            <Card key={feed.id} className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-semibold">{feed.name}</h3>
                  {s ? (
                    <p className="text-xs text-muted" dir="ltr">
                      {s.account.company ? `${s.account.company} · ` : ''}
                      {s.account.server}
                    </p>
                  ) : null}
                </div>
                <div className="flex items-center gap-2 text-xs text-muted">
                  <Badge tone={feed.online ? 'success' : 'neutral'}>
                    <span
                      className={cn(
                        'me-1 inline-block size-2 rounded-full',
                        feed.online ? 'animate-pulse bg-success' : 'bg-muted',
                      )}
                      aria-hidden
                    />
                    {feed.online ? t('live') : t('offline')}
                  </Badge>
                  {feed.updatedAt ? (
                    <span>{t('updated', { when: relative(feed.updatedAt) })}</span>
                  ) : null}
                </div>
              </div>
              {s ? (
                <>
                  <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {(
                      [
                        ['balance', s.account.balance],
                        ['equity', s.account.equity],
                        ['profit', s.account.profit],
                        ['freeMargin', s.account.freeMargin],
                      ] as const
                    ).map(([k, v]) => (
                      <div key={k} className="rounded-lg bg-surface2 p-3">
                        <dt className="text-xs text-muted">{t(k)}</dt>
                        <dd className={cn('text-lg font-semibold', k === 'profit' && tone(v))}>
                          {money(v, s.account.currency)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  <EquityChart points={feed.history} label={t('chart')} />
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <caption className="mb-2 text-start font-medium">
                        {t('open', { count: s.positions.length })}
                      </caption>
                      <thead className="text-xs text-muted">
                        <tr>
                          <th className="py-1 text-start font-medium">{t('symbol')}</th>
                          <th className="py-1 text-start font-medium">{t('side')}</th>
                          <th className="py-1 text-end font-medium">{t('volume')}</th>
                          <th className="py-1 text-end font-medium">{t('openPrice')}</th>
                          <th className="py-1 text-end font-medium">{t('price')}</th>
                          <th className="py-1 text-end font-medium">{t('profit')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {s.positions.map((p) => (
                          <tr key={p.ticket} className="border-t border-line">
                            <td className="py-1.5 font-medium" dir="ltr">
                              {p.symbol}
                            </td>
                            <td className={p.type === 'buy' ? 'text-success' : 'text-danger'}>
                              {t(p.type)}
                            </td>
                            <td className="text-end tabular-nums">{num(p.volume)}</td>
                            <td className="text-end tabular-nums">{num(p.openPrice)}</td>
                            <td className="text-end tabular-nums">{num(p.currentPrice)}</td>
                            <td className={cn('text-end tabular-nums', tone(p.profit))}>
                              {money(p.profit, s.account.currency)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {s.deals.length ? (
                    <details>
                      <summary className="cursor-pointer text-sm font-medium">
                        {t('recent', { count: s.deals.length })}
                      </summary>
                      <ul className="mt-2 flex flex-col gap-1 text-sm">
                        {s.deals.slice(0, 20).map((d) => (
                          <li
                            key={d.ticket}
                            className="flex justify-between gap-3 border-t border-line pt-1"
                          >
                            <span dir="ltr">
                              {d.symbol} · {t(d.type)} {num(d.volume)}
                            </span>
                            <span className={cn('tabular-nums', tone(d.profit))}>
                              {money(d.profit, s.account.currency)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                </>
              ) : (
                <p className="text-sm text-muted">{t('waiting')}</p>
              )}
            </Card>
          );
        })}
      </QueryState>
    </section>
  );
}
