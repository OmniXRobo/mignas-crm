'use client';

import type { OrderView } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { Receipt } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useDates } from '@/lib/format';
import { useMoney } from '@/lib/money';
import { Badge } from '../ui/badge';
import { Card } from '../ui/card';
import { Icon3D } from './icon-3d';
import { portalApi, QueryState } from './portal-shell';

const TONE = {
  awaiting_payment: 'warning',
  verifying: 'warning',
  paid: 'success',
  rejected: 'danger',
  cancelled: 'neutral',
} as const;

/** Every order and its payments, newest first. */
export function PortalOrders() {
  const t = useTranslations('orders');
  const ts = useTranslations('store');
  const money = useMoney();
  const { dateTime } = useDates();
  const orders = useQuery({
    queryKey: ['portal', 'orders'],
    queryFn: () => portalApi<OrderView[]>('/portal/store/orders'),
  });
  return (
    <div className="flex flex-col gap-5">
      <h1 className="flex items-center gap-3 text-2xl font-semibold">
        <Icon3D icon={Receipt} tone="pink" size="sm" />
        <span>{t('title')}</span>
      </h1>
      <QueryState
        query={orders}
        empty={orders.data?.length === 0 ? <p className="text-muted">{t('empty')}</p> : undefined}
      >
        <Card className="p-0">
          <ul className="divide-y divide-line">
            {orders.data?.map((o) => (
              <li key={o.id}>
                <Link
                  href={`/checkout/${o.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 p-4 hover:bg-surface2"
                >
                  <div>
                    <p className="font-medium">
                      {o.product.name} · {ts(`period.${o.period}`)}
                    </p>
                    <p className="text-xs text-muted">{dateTime(o.createdAt)}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-semibold">{money(o.amountMinor, o.currency)}</span>
                    <Badge tone={TONE[o.status]}>{t(`status.${o.status}`)}</Badge>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      </QueryState>
    </div>
  );
}
