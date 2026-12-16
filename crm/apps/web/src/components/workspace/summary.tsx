'use client';

import type { TaskCounts } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { api } from '@/lib/api';
import { Card } from '../ui/card';

/** Follow-ups and tasks at a glance on the dashboard. */
export function WorkSummary() {
  const t = useTranslations('workspace');
  const q = useQuery({
    queryKey: ['workspace', 'tasks', 'counts'],
    queryFn: () => api<TaskCounts>('/workspace/tasks/counts'),
    refetchInterval: 60_000,
  });
  if (!q.data) return null;
  const tiles = [
    { key: 'overdue', value: q.data.overdue, href: '/follow-ups?view=overdue', warn: true },
    { key: 'today', value: q.data.today, href: '/follow-ups?view=today', warn: false },
    { key: 'openWork', value: q.data.open, href: '/tasks', warn: false },
  ] as const;
  return (
    <ul className="grid grid-cols-3 gap-3">
      {tiles.map((tile) => (
        <li key={tile.key}>
          <Link href={tile.href} className="group block h-full">
            <Card className="flex h-full flex-col gap-1 p-4 transition group-hover:border-primary">
              <span className="text-sm text-muted">{t(`count_${tile.key}`)}</span>
              <span
                className={`text-2xl font-semibold tabular-nums ${tile.warn && tile.value ? 'text-danger' : ''}`}
              >
                {tile.value}
              </span>
            </Card>
          </Link>
        </li>
      ))}
    </ul>
  );
}
