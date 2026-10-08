'use client';

import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { Page } from '../staff-shell';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Input } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

interface AuditRow {
  seq: string;
  createdAt: string;
  actorType: string;
  actorName: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  outcome: 'success' | 'failure' | 'denied';
  ip: string | null;
}

interface VerifyResult {
  ok: boolean;
  checked: number;
  brokenAt: string | null;
  reason: string | null;
}

export function AuditPage() {
  const t = useTranslations('audit');
  const tc = useTranslations('common');
  const dates = useDates();
  const me = useMe();
  const [action, setAction] = useState('');
  const [filter, setFilter] = useState('');
  const log = useInfiniteQuery({
    queryKey: ['audit', filter],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams({ limit: '50' });
      if (pageParam) q.set('before', pageParam);
      if (filter) q.set('action', filter);
      return api<{ items: AuditRow[]; nextBefore: string | null }>(`/audit-logs?${q.toString()}`);
    },
    getNextPageParam: (last) => last.nextBefore,
    enabled: me.can('audit_log.read'),
  });
  const verify = useMutation({ mutationFn: () => api<VerifyResult>('/audit-logs/verify') });
  const rows = log.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <Page
      title={t('title')}
      permission="audit_log.read"
      actions={
        <Button
          variant="secondary"
          onClick={() => {
            verify.mutate();
          }}
          busy={verify.isPending}
        >
          <ShieldCheck className="size-4" aria-hidden />
          {verify.isPending ? t('verifying') : t('verify')}
        </Button>
      }
    >
      {verify.data ? (
        <p
          role="status"
          className={`rounded-lg border border-line bg-surface p-3 text-sm ${
            verify.data.ok ? 'text-success' : 'text-danger'
          }`}
        >
          {verify.data.ok
            ? t('intact', { count: verify.data.checked })
            : t('broken', { seq: verify.data.brokenAt ?? '?', reason: verify.data.reason ?? '' })}
        </p>
      ) : null}
      <ProblemNote error={verify.error} />
      <form
        className="flex max-w-sm gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setFilter(action.trim());
        }}
      >
        <Input
          value={action}
          onChange={(e) => {
            setAction(e.target.value);
          }}
          placeholder="auth."
          aria-label={t('filter')}
          dir="ltr"
        />
        <Button type="submit" variant="secondary">
          {t('filter')}
        </Button>
      </form>
      {log.isPending ? (
        <Spinner />
      ) : log.error ? (
        <ProblemNote error={log.error} />
      ) : rows.length === 0 ? (
        <p className="text-muted">{t('empty')}</p>
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="bg-surface2 text-xs text-muted">
              <tr>
                <th className="px-4 py-2 text-start font-medium">#</th>
                <th className="px-4 py-2 text-start font-medium">{t('when')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('who')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('action')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('target')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('outcome')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.seq}>
                  <td className="px-4 py-2 text-muted tabular-nums">{r.seq}</td>
                  <td className="px-4 py-2 whitespace-nowrap">{dates.dateTime(r.createdAt)}</td>
                  <td className="px-4 py-2">
                    {r.actorName ??
                      (r.actorType === 'system'
                        ? t('system')
                        : r.actorType === 'anonymous'
                          ? t('anonymous')
                          : '—')}
                    {r.ip ? (
                      <span className="block text-xs text-muted" dir="ltr">
                        {r.ip}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-4 py-2">
                    <code dir="ltr" className="text-xs">
                      {r.action}
                    </code>
                  </td>
                  <td className="px-4 py-2 text-xs text-muted" dir="ltr">
                    {r.entityType ? `${r.entityType}:${r.entityId ?? ''}` : '—'}
                  </td>
                  <td className="px-4 py-2">
                    <Badge
                      tone={
                        r.outcome === 'success'
                          ? 'success'
                          : r.outcome === 'denied'
                            ? 'danger'
                            : 'warning'
                      }
                    >
                      {t(`outcome_${r.outcome}`)}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {log.hasNextPage ? (
        <Button
          variant="secondary"
          className="self-center"
          onClick={() => void log.fetchNextPage()}
          busy={log.isFetchingNextPage}
        >
          {tc('loadMore')}
        </Button>
      ) : null}
    </Page>
  );
}
