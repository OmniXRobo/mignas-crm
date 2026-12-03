'use client';

import type { DashboardView, LabelColor } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import Link from 'next/link';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { Card } from '../ui/card';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { StatusChip } from './client-status';

const SWATCH: Record<LabelColor, string> = {
  green: '#25A244',
  blue: '#2F80ED',
  amber: '#E2A400',
  red: '#E5484D',
  teal: '#0FA3A3',
  gray: '#8696A0',
};

/** Chats by status and by consultant, over what the viewer may see (ADR 0038). */
export function ChatDashboard() {
  const t = useTranslations('dashboard');
  const { timeZone } = useDates();
  const q = useQuery({
    queryKey: ['inbox', 'dashboard', timeZone],
    queryFn: () =>
      api<DashboardView>(`/inbox/dashboard?${new URLSearchParams({ tz: timeZone }).toString()}`),
    refetchInterval: 60_000,
  });
  if (q.isPending) return <Spinner label={t('loading')} />;
  if (q.error) return <ProblemNote error={q.error} />;
  const d = q.data;
  const tiles: { key: string; value: number; note?: string; href?: string }[] = [
    { key: 'open', value: d.totals.open, href: '/inbox' },
    { key: 'unassigned', value: d.totals.unassigned, href: '/inbox' },
    { key: 'unread', value: d.totals.unread, href: '/inbox' },
    {
      key: 'waiting',
      value: d.totals.waiting,
      note: t('overHour', { count: d.totals.waitingOverHour }),
      href: '/inbox',
    },
    {
      key: 'newToday',
      value: d.totals.newToday,
      note: t('thisWeek', { count: d.totals.newThisWeek }),
    },
    {
      key: 'inProgress',
      value: d.totals.inProgress,
      note: t('changedThisWeek', { count: d.totals.statusChangesThisWeek }),
      href: '/clients',
    },
  ];
  return (
    <section aria-labelledby="dash-h" className="flex flex-col gap-4">
      <h2 id="dash-h" className="text-lg font-semibold">
        {t('title')}
      </h2>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {tiles.map((tile) => {
          const body = (
            <Card className="flex h-full flex-col gap-1 p-4">
              <span className="text-sm text-muted">{t(tile.key)}</span>
              <span className="text-3xl font-semibold tabular-nums">{tile.value}</span>
              {tile.note ? <span className="text-xs text-muted">{tile.note}</span> : null}
            </Card>
          );
          return (
            <li key={tile.key}>
              {tile.href ? (
                <Link
                  href={tile.href}
                  className="block h-full rounded-xl hover:ring-2 hover:ring-primary"
                >
                  {body}
                </Link>
              ) : (
                body
              )}
            </li>
          );
        })}
      </ul>
      <div className="grid gap-4 lg:grid-cols-2">
        <ByStatus rows={d.byStatus} />
        <ByConsultant rows={d.byConsultant} />
      </div>
      <LongestWaiting rows={d.longestWaiting} />
    </section>
  );
}

function ByStatus({ rows }: { rows: DashboardView['byStatus'] }) {
  const t = useTranslations('dashboard');
  const max = Math.max(1, ...rows.map((r) => r.clients));
  return (
    <Card className="flex flex-col gap-3">
      <h3 className="font-semibold">{t('byStatus')}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">{t('noStatuses')}</p>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {rows.map((r) => {
            const name = r.id === null ? t('noStatus') : r.name;
            return (
              <li key={r.id ?? 'none'} className="flex flex-col gap-1">
                <div className="flex items-baseline justify-between gap-2 text-sm">
                  <span className="min-w-0 truncate" dir="auto">
                    {name}
                    {r.closed ? (
                      <span className="ms-1.5 text-xs text-muted">{t('finished')}</span>
                    ) : null}
                  </span>
                  <span className="shrink-0 font-medium tabular-nums">{r.clients}</span>
                </div>
                <div className="h-2 w-full rounded-full bg-surface2" aria-hidden>
                  <div
                    className="h-2 rounded-full"
                    title={`${name}: ${String(r.clients)}`}
                    style={{
                      width: `${String(r.clients ? Math.max(2, (r.clients / max) * 100) : 0)}%`,
                      backgroundColor: SWATCH[r.color],
                    }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function ByConsultant({ rows }: { rows: DashboardView['byConsultant'] }) {
  const t = useTranslations('dashboard');
  const f = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  return (
    <Card className="flex flex-col gap-3 overflow-x-auto">
      <h3 className="font-semibold">{t('byConsultant')}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">{t('noAssigned')}</p>
      ) : (
        <table className="w-full text-sm">
          <thead className="text-xs text-muted">
            <tr>
              <th className="py-1 pe-2 text-start font-medium">{t('person')}</th>
              <th className="px-2 py-1 text-end font-medium">{t('open')}</th>
              <th className="px-2 py-1 text-end font-medium">{t('unread')}</th>
              <th className="px-2 py-1 text-end font-medium">{t('waiting')}</th>
              <th className="py-1 ps-2 text-end font-medium">{t('oldestWaiting')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r, i) => (
              <tr key={r.id ?? `m${String(i)}`}>
                <td className="py-1.5 pe-2" dir="auto">
                  {r.name ?? t('management')}
                </td>
                <td className="px-2 py-1.5 text-end tabular-nums">{r.open}</td>
                <td className="px-2 py-1.5 text-end tabular-nums">{r.unread}</td>
                <td className="px-2 py-1.5 text-end tabular-nums">{r.waiting}</td>
                <td className="py-1.5 ps-2 text-end whitespace-nowrap text-muted">
                  {r.oldestWaitingAt ? f.relativeTime(new Date(r.oldestWaitingAt), now) : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

function LongestWaiting({ rows }: { rows: DashboardView['longestWaiting'] }) {
  const t = useTranslations('dashboard');
  const f = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  return (
    <Card className="flex flex-col gap-3">
      <h3 className="font-semibold">{t('longestWaiting')}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">{t('nobodyWaiting')}</p>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((r) => (
            <li key={r.conversationId}>
              <Link
                href={`/inbox?c=${r.conversationId}`}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 hover:bg-surface2"
              >
                <span
                  className="min-w-0 basis-full truncate font-medium sm:basis-auto sm:flex-1"
                  dir="auto"
                >
                  {r.contactName}
                </span>
                {r.status ? <StatusChip status={r.status} small /> : null}
                <span className="text-sm text-muted">{r.assignee ?? t('unassignedChat')}</span>
                <span className="text-sm whitespace-nowrap text-muted">
                  {f.relativeTime(new Date(r.since), now)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
