'use client';

import type { ImportSummary } from '@flydesk/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { Button } from '../ui/button';
import { QueryState } from '../ui/query-state';

/** Every register import: file, who uploaded it, for whom, when, and what happened to the rows. */
export function ImportHistory() {
  const t = useTranslations('leadRegister');
  const tc = useTranslations('common');
  const d = useDates();
  const q = useInfiniteQuery({
    queryKey: ['lead-register', 'imports'],
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      api<{ rows: ImportSummary[]; more: boolean }>(
        `/lead-register/imports?page=${String(pageParam)}`,
      ),
    getNextPageParam: (last, all) => (last.more ? all.length + 1 : undefined),
  });
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? [];
  return (
    <QueryState
      query={q}
      empty={
        q.data && rows.length === 0 ? (
          <p className="py-10 text-center text-muted">{t('noImports')}</p>
        ) : undefined
      }
    >
      <ul className="flex flex-col divide-y divide-line rounded-xl border border-line bg-surface">
        {rows.map((r) => (
          <li
            key={r.id}
            className="flex flex-col gap-1 p-3 text-sm sm:flex-row sm:items-center sm:gap-4"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium" dir="auto">
                {r.fileName}
              </p>
              <p className="text-muted">
                {t('historyLine', {
                  at: d.dateTime(r.at),
                  by: r.uploadedBy ?? '—',
                  consultant: r.consultant ?? '—',
                })}
              </p>
              <p>
                {t('historyCounts', {
                  total: r.total,
                  imported: r.imported + r.separate,
                  updated: r.updated,
                  skipped: r.skipped,
                  failed: r.failed,
                })}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link
                href={`/leads?tab=register&import=${r.id}`}
                className="inline-flex h-8 items-center rounded-lg border border-line px-3"
              >
                {t('seeLeads')}
              </Link>
              {r.failed ? (
                <a
                  href={`/api/v1/lead-register/imports/${r.id}/failed`}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-3"
                >
                  <Download className="size-4" aria-hidden />
                  {t('failedFile')}
                </a>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {q.hasNextPage ? (
        <Button
          variant="secondary"
          className="self-center"
          busy={q.isFetchingNextPage}
          onClick={() => void q.fetchNextPage()}
        >
          {tc('loadMore')}
        </Button>
      ) : null}
    </QueryState>
  );
}
