'use client';

import type { SocialReportView } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { Card } from '../../ui/card';
import { ProblemNote } from '../../ui/problem';
import { Spinner } from '../../ui/spinner';
import { Change, Figure } from './figure';

const SHOWN = ['published', 'failed', 'manual', 'views', 'engagement', 'leads'] as const;

/** Yesterday on social media, on the dashboard (ADR 0074), in the business's time zone. */
export function YesterdaySocial() {
  const t = useTranslations('socialReport');
  const f = useFormatter();
  const d = useDates();
  const me = useMe();
  const q = useQuery({
    queryKey: ['social', 'report', 'yesterday'],
    queryFn: () => api<SocialReportView>('/social/report?period=yesterday'),
    refetchInterval: 10 * 60_000,
  });
  const href = me.can('social_post.create') ? '/social/manage?tab=report' : '/social/report';
  return (
    <section aria-labelledby="yesterday-social">
      <Card className="flex flex-col gap-3 rounded-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="yesterday-social" className="font-semibold">
            {t('yesterday')}
          </h2>
          <Link href={href} className="text-sm text-link hover:underline">
            {t('open')}
          </Link>
        </div>
        {q.isPending ? <Spinner label={t('loading')} /> : null}
        <ProblemNote error={q.error} />
        {q.data ? (
          <>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
              {SHOWN.map((m) => (
                <div key={m} className="flex flex-col gap-0.5 rounded-xl bg-surface2 p-3">
                  <dt className="text-sm text-muted">{t(`metric.${m}`)}</dt>
                  <dd className="flex flex-wrap items-baseline gap-x-2">
                    <Figure figure={q.data.totals[m]} big />
                    <Change figure={q.data.totals[m]} />
                  </dd>
                </div>
              ))}
            </dl>
            <p className="text-xs text-muted">
              {t('widgetNote', {
                day: f.dateTime(new Date(`${q.data.from}T00:00:00Z`), {
                  dateStyle: 'medium',
                  timeZone: 'UTC',
                }),
                zone: q.data.timeZone,
              })}{' '}
              {q.data.lastSyncedAt
                ? t('synced', { at: d.dateTime(q.data.lastSyncedAt) })
                : t('neverSynced')}
            </p>
          </>
        ) : null}
      </Card>
    </section>
  );
}
