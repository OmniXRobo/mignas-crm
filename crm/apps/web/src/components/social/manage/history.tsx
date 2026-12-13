'use client';

import { SOCIAL_PLATFORMS, type SocialHistoryRow } from '@flydesk/shared';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useToast } from '../../toast';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Card } from '../../ui/card';
import { Field, Select } from '../../ui/field';
import { ProblemNote } from '../../ui/problem';
import { QueryState } from '../../ui/query-state';
import { PlatformIcon } from '../platform';

const TONE = {
  pending: 'primary',
  published: 'success',
  failed: 'danger',
  skipped: 'neutral',
} as const;

/** Every attempt to publish, per account, with the platform's link or the error. */
export function HistoryTab() {
  const t = useTranslations('socialManage');
  const d = useDates();
  const qc = useQueryClient();
  const toast = useToast();
  const [status, setStatus] = useState<'all' | 'published' | 'failed'>('all');
  const [platform, setPlatform] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['social', 'library', 'history', status, platform],
    initialPageParam: 1,
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams({ status, page: String(pageParam) });
      if (platform) q.set('platform', platform);
      return api<{ rows: SocialHistoryRow[]; more: boolean }>(
        `/social/library/history?${q.toString()}`,
      );
    },
    getNextPageParam: (last, all) => (last.more ? all.length + 1 : undefined),
  });
  const retry = useMutation({
    mutationFn: (targetId: string) =>
      api(`/social/library/history/${targetId}/retry`, { method: 'POST' }),
    onSuccess: () => {
      toast(t('retryQueued'));
      void qc.invalidateQueries({ queryKey: ['social'] });
    },
  });
  const rows = list.data?.pages.flatMap((p) => p.rows) ?? [];
  return (
    <div className="flex flex-col gap-4">
      <Card className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label={t('status')}>
          {(p) => (
            <Select
              {...p}
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as typeof status);
              }}
            >
              {(['all', 'published', 'failed'] as const).map((s) => (
                <option key={s} value={s}>
                  {t(`historyStatus.${s}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('platform')}>
          {(p) => (
            <Select
              {...p}
              value={platform}
              onChange={(e) => {
                setPlatform(e.target.value);
              }}
            >
              <option value="">{t('any')}</option>
              {SOCIAL_PLATFORMS.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </Card>
      <ProblemNote error={retry.error} />
      <QueryState
        query={list}
        empty={
          list.data && rows.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted">{t('noHistory')}</p>
          ) : undefined
        }
      >
        <ul className="flex flex-col divide-y divide-line rounded-xl border border-line bg-surface">
          {rows.map((r) => (
            <li key={r.targetId} className="flex flex-wrap items-center gap-3 p-3">
              <PlatformIcon platform={r.platform} className="size-7" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {r.contentTitle ?? t('untitled')} · {r.accountName}
                </p>
                <p className="text-xs text-muted">
                  {d.dateTime(r.publishedAt ?? r.scheduledFor)} · {t('attempts', { n: r.attempts })}
                </p>
                {r.error ? <p className="text-xs text-danger">{r.error}</p> : null}
              </div>
              <Badge tone={TONE[r.status]}>{t(`targetStatus.${r.status}`)}</Badge>
              {r.url ? (
                <a href={r.url} target="_blank" rel="noreferrer" className="text-sm text-link">
                  <ExternalLink className="inline size-4" aria-hidden /> {t('open')}
                </a>
              ) : null}
              {r.status === 'failed' ? (
                <Button
                  size="sm"
                  variant="secondary"
                  busy={retry.isPending && retry.variables === r.targetId}
                  onClick={() => {
                    retry.mutate(r.targetId);
                  }}
                >
                  <RefreshCw className="size-4" aria-hidden />
                  {t('retry')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {list.hasNextPage ? (
          <Button
            variant="secondary"
            className="self-center"
            busy={list.isFetchingNextPage}
            onClick={() => {
              void list.fetchNextPage();
            }}
          >
            {t('loadMore')}
          </Button>
        ) : null}
      </QueryState>
    </div>
  );
}
