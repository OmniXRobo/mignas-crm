'use client';

import { RESULT_STATUSES, type ResultStatus, type SocialResultRow } from '@flydesk/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Download, ExternalLink, RotateCcw, Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Card } from '../../ui/card';
import { Input } from '../../ui/field';
import { ProblemNote } from '../../ui/problem';
import { QueryState } from '../../ui/query-state';
import { useToast } from '../../toast';
import { PLATFORM_LABEL } from '../platform';
import { mediaUrl } from './common';

type Filter = ResultStatus | 'all';
const FILTERS: readonly Filter[] = ['all', ...RESULT_STATUSES];

const TONE: Record<ResultStatus, 'neutral' | 'success' | 'warning' | 'danger' | 'primary'> = {
  scheduled: 'primary',
  published: 'success',
  failed: 'danger',
  manual_action: 'warning',
  moderation: 'neutral',
};

interface ResultsPage {
  rows: SocialResultRow[];
  more: boolean;
  counts: Record<ResultStatus, number>;
}

/**
 * Publishing History (ADR 0061): one row per platform, account or group and date, with a plain
 * status. "Published" is shown only once the platform confirmed it (or a person did, for a group).
 */
export function PublishingHistoryTab() {
  const t = useTranslations('socialSimple');
  const [status, setStatus] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const qs = new URLSearchParams({ status, page: String(page) });
  if (q.trim()) qs.set('q', q.trim());
  const results = useQuery({
    queryKey: ['social', 'library', 'results', status, q.trim(), page],
    queryFn: () => api<ResultsPage>(`/social/library/results?${qs.toString()}`),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  const counts = results.data?.counts;
  const total = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : 0;
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-semibold">{t('history.title')}</h2>
      <div
        className="flex flex-wrap items-center gap-2"
        role="group"
        aria-label={t('history.filter')}
      >
        {FILTERS.map((f) => (
          <Button
            key={f}
            size="sm"
            variant={status === f ? 'primary' : 'secondary'}
            onClick={() => {
              setStatus(f);
              setPage(1);
            }}
          >
            {t(`history.status.${f}`)}
            {counts ? ` (${String(f === 'all' ? total : counts[f])})` : ''}
          </Button>
        ))}
        <label className="relative ms-auto w-full sm:w-64">
          <span className="sr-only">{t('history.search')}</span>
          <Search
            className="pointer-events-none absolute start-3 top-3 size-4 text-muted"
            aria-hidden
          />
          <Input
            className="ps-9"
            value={q}
            placeholder={t('history.search')}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
        </label>
      </div>
      <QueryState query={results}>
        {results.data ? (
          results.data.rows.length === 0 ? (
            <p className="text-sm text-muted">{t('history.none')}</p>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[860px] text-sm">
                  <thead className="text-start text-xs text-muted">
                    <tr>
                      <th className="p-2 text-start font-medium">{t('history.col.post')}</th>
                      <th className="p-2 text-start font-medium">{t('history.col.platform')}</th>
                      <th className="p-2 text-start font-medium">{t('history.col.type')}</th>
                      <th className="p-2 text-start font-medium">{t('history.col.where')}</th>
                      <th className="p-2 text-start font-medium">{t('history.col.scheduled')}</th>
                      <th className="p-2 text-start font-medium">{t('history.col.published')}</th>
                      <th className="p-2 text-start font-medium">{t('history.col.status')}</th>
                      <th className="p-2 text-start font-medium">{t('history.col.actions')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {results.data.rows.map((r) => (
                      <ResultLine key={r.id} row={r} />
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-end gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={page === 1}
                  onClick={() => {
                    setPage((p) => p - 1);
                  }}
                >
                  {t('history.prev')}
                </Button>
                <span className="text-sm text-muted">{t('history.page', { n: page })}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!results.data.more}
                  onClick={() => {
                    setPage((p) => p + 1);
                  }}
                >
                  {t('history.next')}
                </Button>
              </div>
            </>
          )
        ) : null}
      </QueryState>
    </Card>
  );
}

function ResultLine({ row: r }: { row: SocialResultRow }) {
  const t = useTranslations('socialSimple');
  const tb = useTranslations('socialBuffer');
  const d = useDates();
  const qc = useQueryClient();
  const toast = useToast();
  const retry = useMutation({
    mutationFn: () => api(`/social/library/history/${r.id.slice(2)}/retry`, { method: 'POST' }),
    onSuccess: () => {
      toast(t('history.retrying'), 'success');
      void qc.invalidateQueries({ queryKey: ['social'] });
    },
  });
  const copy = () => {
    if (!r.caption) return;
    void navigator.clipboard.writeText(r.caption).then(() => {
      toast(t('history.copied'), 'success');
    });
  };
  return (
    <tr className="align-top">
      <td className="max-w-[220px] p-2" dir="auto">
        <span className="line-clamp-2">{r.title}</span>
      </td>
      <td className="p-2">
        {(PLATFORM_LABEL as Record<string, string | undefined>)[r.platform] ??
          (t.has(`history.kind.${r.platform}`) ? t(`history.kind.${r.platform}`) : r.platform)}
      </td>
      <td className="p-2 whitespace-nowrap">
        {r.postType && t.has(`format.type.${r.postType}`) ? t(`format.type.${r.postType}`) : '—'}
      </td>
      <td className="max-w-[200px] p-2" dir="auto">
        {r.destinationUrl ? (
          <a
            href={r.destinationUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:underline"
          >
            {r.destination}
          </a>
        ) : (
          r.destination
        )}
      </td>
      <td className="p-2 whitespace-nowrap">{d.dateTime(r.scheduledAt)}</td>
      <td className="p-2 whitespace-nowrap">{r.publishedAt ? d.dateTime(r.publishedAt) : '—'}</td>
      <td className="p-2">
        <Badge tone={TONE[r.status]}>{t(`history.status.${r.status}`)}</Badge>
        {r.buffer ? (
          <p className="mt-1 text-xs text-muted">
            {tb('viaBufferStatus', { status: tb(`status.${r.buffer.status}`) })}
            {r.buffer.note ? <span dir="auto"> · {r.buffer.note}</span> : null}
          </p>
        ) : null}
        {r.waitsUntil ? (
          <p className="mt-1 max-w-[260px] text-xs text-muted">
            {t(r.error ? 'history.triesAt' : 'history.movedTo', { at: d.dateTime(r.waitsUntil) })}
          </p>
        ) : null}
        {r.error ? (
          <p
            className={`mt-1 max-w-[260px] text-xs ${r.status === 'published' ? 'text-muted' : 'text-danger'}`}
          >
            {r.error}
          </p>
        ) : null}
        <ProblemNote error={retry.error} />
      </td>
      <td className="p-2">
        <div className="flex flex-wrap gap-1">
          {r.url ? (
            <a
              href={r.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-primary hover:bg-surface2"
            >
              <ExternalLink className="size-4" aria-hidden />
              {t('history.view')}
            </a>
          ) : null}
          {r.canRetry ? (
            <Button
              size="sm"
              variant="secondary"
              busy={retry.isPending}
              onClick={() => {
                retry.mutate();
              }}
            >
              <RotateCcw className="size-4" aria-hidden />
              {t('history.retry')}
            </Button>
          ) : null}
          {r.kind === 'manual' && r.status === 'manual_action' ? (
            <>
              {r.caption ? (
                <Button size="sm" variant="secondary" onClick={copy}>
                  <Copy className="size-4" aria-hidden />
                  {t('history.copy')}
                </Button>
              ) : null}
              {r.media.map((m, i) => (
                <a
                  key={m.id}
                  href={mediaUrl(m.id, true)}
                  className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-primary hover:bg-surface2"
                >
                  <Download className="size-4" aria-hidden />
                  {m.kind === 'video'
                    ? t('history.downloadVideo', {
                        n: r.media.slice(0, i + 1).filter((x) => x.kind === 'video').length,
                      })
                    : t('history.download', {
                        n: r.media.slice(0, i + 1).filter((x) => x.kind !== 'video').length,
                      })}
                </a>
              ))}
            </>
          ) : null}
        </div>
      </td>
    </tr>
  );
}
