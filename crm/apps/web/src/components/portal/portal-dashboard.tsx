'use client';

import type { LicenceView, TradingAccountView } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Bot, Gift, KeyRound, ServerCog, Sparkles } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useDates } from '@/lib/format';
import { Logo } from '../logo';
import { Card } from '../ui/card';
import { LiveTrading } from './live-trading';
import { PortalAppDownload } from './portal-app-download';
import { IbButton, portalApi, useIb, usePortalMe } from './portal-shell';

/** Heights of the neon candles that rise behind the welcome banner. */
const CANDLES = [38, 52, 44, 66, 58, 74, 62, 86, 70, 92, 80, 100];

export function PortalDashboard() {
  const t = useTranslations('portalHome');
  const tn = useTranslations('portalNav');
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
      <section className="px-hero grid items-center gap-4 p-5 sm:p-8 md:grid-cols-[1fr_auto]">
        <div className="px-candles" aria-hidden>
          {CANDLES.map((h, i) => (
            <i
              key={i}
              style={{ height: `${String(h)}%`, animationDelay: `${String(-i * 0.37)}s` }}
            />
          ))}
        </div>
        <div className="relative flex flex-col gap-3">
          <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-xs font-semibold text-link">
            <Sparkles className="size-3.5" aria-hidden />
            {t('heroTag')}
          </span>
          <h1 className="text-3xl leading-tight font-bold sm:text-4xl">
            {t('welcome', { name: me?.displayName ?? '' })}
          </h1>
          <p className="max-w-xl text-sm text-muted sm:text-base">{t('intro')}</p>
          <div className="mt-2 flex flex-wrap gap-3">
            <Link
              href="/store"
              className="inline-flex h-11 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-primary-fg"
            >
              <Bot className="size-4" aria-hidden />
              {t('explore')}
              <ArrowRight className="size-4 rtl:-scale-x-100" aria-hidden />
            </Link>
            {ib.data?.brokers.length ? (
              <Link
                href="#ib"
                className="inline-flex h-11 items-center gap-2 rounded-xl bg-accent px-5 text-sm font-semibold text-accent-fg"
              >
                <Gift className="size-4" aria-hidden />
                {tn('freeEa')}
              </Link>
            ) : null}
          </div>
        </div>
        <div
          className="px-orbit mx-auto hidden w-56 place-items-center md:grid lg:w-64"
          aria-hidden
        >
          <span className="px-glow" />
          <Logo />
        </div>
      </section>

      <PortalAppDownload />

      {ib.data?.brokers.length ? (
        <Card
          id="ib"
          className="flex scroll-mt-20 flex-col gap-4 border-accent/60 md:flex-row md:items-center"
        >
          <span
            className="px-orb px-bob size-14 shrink-0"
            style={{ ['--c1' as string]: '#f59e0b', ['--c2' as string]: '#ec4899' }}
          >
            <Gift className="size-7" aria-hidden />
          </span>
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
        <Link href="/licences" className="block rounded-xl">
          <Card className="flex h-full items-center gap-4">
            <span
              className="px-orb px-bob size-12 shrink-0"
              style={{ ['--c1' as string]: '#059669', ['--c2' as string]: '#22d3ee' }}
            >
              <KeyRound className="size-6" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-lg font-semibold">{t('licences', { count: active.length })}</p>
              <p className="text-sm text-muted">
                {next?.expiresAt
                  ? t('nextExpiry', { name: next.product.name, when: dateTime(next.expiresAt) })
                  : active.length
                    ? t('noExpiry')
                    : t('noLicences')}
              </p>
            </div>
            <ArrowRight className="size-5 shrink-0 text-muted rtl:-scale-x-100" aria-hidden />
          </Card>
        </Link>
        <Link href="/accounts" className="block rounded-xl">
          <Card className="flex h-full items-center gap-4">
            <span
              className="px-orb px-bob size-12 shrink-0"
              style={{
                ['--c1' as string]: '#2f7bff',
                ['--c2' as string]: '#8b5cf6',
                animationDelay: '-1.5s',
              }}
            >
              <ServerCog className="size-6" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-lg font-semibold">
                {t('accounts', { count: accounts.data?.length ?? 0 })}
              </p>
              <p className="text-sm text-muted">{t('running', { count: running })}</p>
            </div>
            <ArrowRight className="size-5 shrink-0 text-muted rtl:-scale-x-100" aria-hidden />
          </Card>
        </Link>
      </div>

      <LiveTrading />
    </div>
  );
}
