'use client';

import type { LicenceView, TradingAccountView } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { Gift, KeyRound, ServerCog } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useDates } from '@/lib/format';
import { Card } from '../ui/card';
import { LiveTrading } from './live-trading';
import { IbButton, portalApi, useIb, usePortalMe } from './portal-shell';

export function PortalDashboard() {
  const t = useTranslations('portalHome');
  const me = usePortalMe();
  const ib = useIb();
  const { dateTime } = useDates();
  const licences = useQuery({
    queryKey: ['portal', 'licences'],
    queryFn: () => portalApi<LicenceView[]>('/portal/store/licences'),
  });
  const accounts = useQuery({
    queryKey: ['portal', 'accounts'],
    queryFn: () => portalApi<TradingAccountView[]>('/portal/store/accounts'),
  });
  const active = licences.data?.filter((l) => l.status === 'active') ?? [];
  const next = active
    .filter((l) => l.expiresAt)
    .sort((a, b) => (a.expiresAt ?? '').localeCompare(b.expiresAt ?? ''))[0];
  const running = accounts.data?.filter((a) => a.setupStatus === 'running').length ?? 0;

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">{t('welcome', { name: me?.displayName ?? '' })}</h1>

      {ib.data?.brokers.length ? (
        <Card
          id="ib"
          className="flex scroll-mt-20 flex-col gap-4 border-accent bg-surface md:flex-row md:items-center"
        >
          <Gift className="size-10 shrink-0 text-accent" aria-hidden />
          <div className="flex-1">
            <h2 className="text-lg font-semibold">{t('ibTitle')}</h2>
            <p className="mt-1 text-sm text-muted">{ib.data.note ?? t('ibNote')}</p>
            <ol className="mt-2 list-decimal ps-5 text-sm">
              <li>{t('ibStep1')}</li>
              <li>{t('ibStep2')}</li>
              <li>
                {t.rich('ibStep3', {
                  link: (c) => (
                    <Link href="/accounts" className="text-link underline">
                      {c}
                    </Link>
                  ),
                })}
              </li>
            </ol>
          </div>
          <div className="flex flex-col gap-2 md:w-64">
            {ib.data.brokers.map((b) => (
              <IbButton key={b.link} ib={b} />
            ))}
          </div>
        </Card>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <Link href="/licences" className="block">
          <Card className="flex h-full items-start gap-3 hover:border-primary">
            <KeyRound className="size-6 text-primary" aria-hidden />
            <div>
              <p className="font-semibold">{t('licences', { count: active.length })}</p>
              <p className="text-sm text-muted">
                {next?.expiresAt
                  ? t('nextExpiry', { name: next.product.name, when: dateTime(next.expiresAt) })
                  : active.length
                    ? t('noExpiry')
                    : t('noLicences')}
              </p>
            </div>
          </Card>
        </Link>
        <Link href="/accounts" className="block">
          <Card className="flex h-full items-start gap-3 hover:border-primary">
            <ServerCog className="size-6 text-primary" aria-hidden />
            <div>
              <p className="font-semibold">
                {t('accounts', { count: accounts.data?.length ?? 0 })}
              </p>
              <p className="text-sm text-muted">{t('running', { count: running })}</p>
            </div>
          </Card>
        </Link>
      </div>

      <LiveTrading />
    </div>
  );
}
