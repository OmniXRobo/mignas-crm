'use client';

import type { PublicJob } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { Briefcase, MapPin } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { api } from '@/lib/api';
import { Card } from '../ui/card';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

/** Open jobs HR chose to show (ADR 0024). */
export function CareersList() {
  const t = useTranslations('careers');
  const tr = useTranslations('recruitment');
  const jobs = useQuery({
    queryKey: ['careers', 'jobs'],
    queryFn: () => api<PublicJob[]>('/careers/jobs', { noRefresh: true }),
  });
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="mt-1 text-muted">{t('intro')}</p>
      </div>
      {jobs.isPending ? (
        <Spinner />
      ) : jobs.error ? (
        <ProblemNote error={jobs.error} />
      ) : jobs.data.length === 0 ? (
        <Card>
          <p className="text-muted">{t('none')}</p>
        </Card>
      ) : (
        <ul className="flex flex-col gap-3">
          {jobs.data.map((j) => (
            <li key={j.id}>
              <Link
                href={`/careers/${j.id}`}
                className="block rounded-2xl border border-line bg-surface p-4 shadow-sm hover:border-primary focus-visible:outline-2 focus-visible:outline-primary"
              >
                <h2 className="font-semibold text-link" dir="auto">
                  {j.title}
                </h2>
                <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
                  <span className="inline-flex items-center gap-1">
                    <Briefcase className="size-4" aria-hidden />
                    {tr(`type_${j.employmentType}`)}
                    {j.department ? ` · ${j.department}` : ''}
                  </span>
                  {j.location ? (
                    <span className="inline-flex items-center gap-1" dir="auto">
                      <MapPin className="size-4" aria-hidden />
                      {j.location}
                    </span>
                  ) : null}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
