'use client';

import { type DashboardView, PIPELINE_STAGES } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowUpRight,
  Clock3,
  Handshake,
  Inbox,
  MailWarning,
  MessageCircleMore,
  Sparkles,
  TrendingUp,
  Trophy,
  UserRoundX,
  Users,
} from 'lucide-react';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import Link from 'next/link';
import type { ComponentType, SVGProps } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { STAGE_ICON, STAGE_SWATCH, StageBar, useMoney } from '../pipeline/pipeline';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { StatusChip } from './client-status';
import { initials } from './hooks';
import { LABEL_SWATCH } from './labels';

const SWATCH = LABEL_SWATCH;

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

/**
 * The dashboard (ADR 0038, ADR 0064): the brokerage pipeline and this month's sales, chats that
 * need an answer, clients by status and the team, over what the viewer may see.
 */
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
  const tiles: {
    key: string;
    value: number;
    icon: Icon;
    tint: string;
    note?: string;
    href?: string;
    alert?: boolean;
  }[] = [
    { key: 'open', value: d.totals.open, icon: Inbox, tint: '#2F80ED', href: '/inbox' },
    {
      key: 'unassigned',
      value: d.totals.unassigned,
      icon: UserRoundX,
      tint: '#F2711C',
      href: '/inbox',
    },
    {
      key: 'unread',
      value: d.totals.unread,
      icon: MessageCircleMore,
      tint: '#8E4EC6',
      href: '/inbox',
    },
    {
      key: 'waiting',
      value: d.totals.waiting,
      icon: MailWarning,
      tint: '#E5484D',
      note: t('overHour', { count: d.totals.waitingOverHour }),
      href: '/inbox',
      alert: d.totals.waitingOverHour > 0,
    },
    {
      key: 'newToday',
      value: d.totals.newToday,
      icon: Sparkles,
      tint: '#0FA3A3',
      note: t('thisWeek', { count: d.totals.newThisWeek }),
    },
    {
      key: 'inProgress',
      value: d.totals.inProgress,
      icon: Users,
      tint: '#25A244',
      note: t('changedThisWeek', { count: d.totals.statusChangesThisWeek }),
      href: '/board',
    },
  ];
  return (
    <section aria-labelledby="dash-h" className="flex flex-col gap-5">
      <h2 id="dash-h" className="sr-only">
        {t('title')}
      </h2>
      <PipelineHero p={d.pipeline} />
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {tiles.map((tile) => {
          const body = (
            <div
              className={cn(
                'relative flex h-full flex-col gap-2 overflow-hidden rounded-2xl border bg-surface p-4 shadow-sm transition',
                tile.alert ? 'border-danger' : 'border-line',
                tile.href &&
                  'group-hover:-translate-y-0.5 group-hover:shadow-md motion-reduce:transform-none',
              )}
            >
              <span
                aria-hidden
                className="flex size-9 items-center justify-center rounded-xl"
                style={{ backgroundColor: `${tile.tint}1F`, color: tile.tint }}
              >
                <tile.icon className="size-5" />
              </span>
              <span className="text-sm text-muted">{t(tile.key)}</span>
              <span className="text-3xl leading-none font-semibold tabular-nums">{tile.value}</span>
              {tile.note ? (
                <span className={cn('text-xs', tile.alert ? 'text-danger' : 'text-muted')}>
                  {tile.note}
                </span>
              ) : null}
            </div>
          );
          return (
            <li key={tile.key}>
              {tile.href ? (
                <Link href={tile.href} className="group block h-full rounded-2xl">
                  {body}
                </Link>
              ) : (
                body
              )}
            </li>
          );
        })}
      </ul>
      <div className="grid gap-4 lg:grid-cols-5">
        <ByStatus rows={d.byStatus} className="lg:col-span-2" />
        <ByConsultant rows={d.byConsultant} className="lg:col-span-3" />
      </div>
      <LongestWaiting rows={d.longestWaiting} />
    </section>
  );
}

/** This month's sales, signed clients and the pipeline, on the brand colour. */
function PipelineHero({ p }: { p: DashboardView['pipeline'] }) {
  const t = useTranslations('pipeline');
  const money = useMoney();
  const total = p.stages.open + p.stages.signed + p.stages.won + p.stages.lost;
  return (
    <div className="relative overflow-hidden rounded-3xl bg-primary p-5 text-primary-fg shadow-md sm:p-6">
      <span
        aria-hidden
        className="pointer-events-none absolute -end-16 -top-20 size-64 rounded-full bg-accent opacity-25 blur-2xl"
      />
      <span
        aria-hidden
        className="pointer-events-none absolute -bottom-24 start-1/3 size-56 rounded-full bg-white opacity-10 blur-2xl"
      />
      <div className="relative grid gap-5 lg:grid-cols-[1.2fr_2fr]">
        <div className="flex flex-col gap-1">
          <span className="flex items-center gap-2 text-sm opacity-85">
            <TrendingUp className="size-4" aria-hidden />
            {t('salesThisMonth')}
          </span>
          <span className="text-3xl font-semibold tracking-tight sm:text-4xl">
            {money.totals(p.salesThisMonth)}
          </span>
          <span className="text-sm opacity-85">
            {t('dealsClosedThisMonth', { count: p.wonThisMonth })}
          </span>
          <Link
            href="/reports"
            className="mt-3 inline-flex w-fit items-center gap-1 rounded-full bg-white/15 px-3 py-1.5 text-sm font-medium hover:bg-white/25"
          >
            {t('openReport')}
            <ArrowUpRight className="size-4 rtl:-scale-x-100" aria-hidden />
          </Link>
        </div>
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <HeroStat
              icon={Handshake}
              label={t('signedThisMonth')}
              value={String(p.signedThisMonth)}
            />
            <HeroStat icon={Trophy} label={t('wonThisMonth')} value={String(p.wonThisMonth)} />
            <HeroStat
              icon={Clock3}
              label={t('pipelineValue')}
              value={p.pipelineValue.length ? money.totals(p.pipelineValue, true) : '—'}
              className="col-span-2 sm:col-span-1"
            />
          </div>
          <div className="rounded-2xl bg-white/10 p-3">
            <div className="mb-2 flex items-center justify-between text-xs opacity-85">
              <span>{t('clientsByStage')}</span>
              <span>{t('clients', { count: total })}</span>
            </div>
            <StageBar stages={p.stages} className="h-3 bg-white/20" />
            <ul className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
              {PIPELINE_STAGES.map((s) => {
                const I = STAGE_ICON[s];
                return (
                  <li key={s} className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className="flex size-6 items-center justify-center rounded-full"
                      style={{ backgroundColor: STAGE_SWATCH[s] }}
                    >
                      <I className="size-3.5 text-white" />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-xs opacity-85">{t(`stage_${s}`)}</span>
                      <span className="block font-semibold tabular-nums">{p.stages[s]}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}

function HeroStat({
  icon: I,
  label,
  value,
  className,
}: {
  icon: Icon;
  label: string;
  value: string;
  className?: string;
}) {
  return (
    <div className={cn('rounded-2xl bg-white/10 p-3', className)}>
      <span className="flex items-center gap-1.5 text-xs opacity-85">
        <I className="size-3.5" aria-hidden />
        {label}
      </span>
      <span className="mt-1 block truncate text-xl font-semibold tabular-nums">{value}</span>
    </div>
  );
}

/** A ring split by status, with the list beside it. */
function ByStatus({ rows, className }: { rows: DashboardView['byStatus']; className?: string }) {
  const t = useTranslations('dashboard');
  const total = rows.reduce((n, r) => n + r.clients, 0);
  const R = 42;
  const C = 2 * Math.PI * R;
  let offset = 0;
  return (
    <Card className={cn('flex flex-col gap-4 rounded-2xl', className)}>
      <h3 className="font-semibold">{t('byStatus')}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">{t('noStatuses')}</p>
      ) : (
        <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-start">
          <div className="relative size-40 shrink-0">
            <svg viewBox="0 0 100 100" className="size-40 -rotate-90" aria-hidden>
              <circle
                cx="50"
                cy="50"
                r={R}
                fill="none"
                stroke="var(--fd-surface2)"
                strokeWidth="12"
              />
              {total
                ? rows.map((r) => {
                    if (!r.clients) return null;
                    const len = (r.clients / total) * C;
                    const el = (
                      <circle
                        key={r.id ?? 'none'}
                        cx="50"
                        cy="50"
                        r={R}
                        fill="none"
                        stroke={SWATCH[r.color]}
                        strokeWidth="12"
                        strokeDasharray={`${String(len)} ${String(C - len)}`}
                        strokeDashoffset={-offset}
                      />
                    );
                    offset += len;
                    return el;
                  })
                : null}
            </svg>
            <span className="absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-3xl font-semibold tabular-nums">{total}</span>
              <span className="text-xs text-muted">{t('clientsTotal')}</span>
            </span>
          </div>
          <ul className="flex w-full min-w-0 flex-col gap-1.5">
            {rows.map((r) => {
              const name = r.id === null ? t('noStatus') : r.name;
              const pct = total ? Math.round((r.clients / total) * 100) : 0;
              return (
                <li key={r.id ?? 'none'} className="flex items-center gap-2 text-sm">
                  <span
                    aria-hidden
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: SWATCH[r.color] }}
                  />
                  <span className="min-w-0 flex-1 truncate" dir="auto">
                    {name}
                    {r.closed ? (
                      <span className="ms-1.5 text-xs text-muted">{t('finished')}</span>
                    ) : null}
                  </span>
                  <span className="shrink-0 font-medium tabular-nums">{r.clients}</span>
                  <span className="w-9 shrink-0 text-end text-xs text-muted tabular-nums">
                    {pct}%
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Card>
  );
}

function ByConsultant({
  rows,
  className,
}: {
  rows: DashboardView['byConsultant'];
  className?: string;
}) {
  const t = useTranslations('dashboard');
  const f = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const max = Math.max(1, ...rows.map((r) => r.open));
  return (
    <Card className={cn('flex flex-col gap-3 overflow-x-auto rounded-2xl', className)}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">{t('byConsultant')}</h3>
        <Link href="/reports" className="text-sm text-link hover:underline">
          {t('teamReport')}
        </Link>
      </div>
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
            {rows.map((r, i) => {
              const name = r.name ?? t('management');
              return (
                <tr key={r.id ?? `m${String(i)}`}>
                  <td className="py-2 pe-2">
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        aria-hidden
                        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-fg"
                      >
                        {initials(name)}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="truncate font-medium" dir="auto">
                          {name}
                        </span>
                        <span
                          className="h-1.5 w-full max-w-40 rounded-full bg-surface2"
                          aria-hidden
                        >
                          <span
                            className="block h-1.5 rounded-full bg-accent"
                            style={{ width: `${String((r.open / max) * 100)}%` }}
                          />
                        </span>
                      </span>
                    </span>
                  </td>
                  <td className="px-2 py-2 text-end font-medium tabular-nums">{r.open}</td>
                  <td className="px-2 py-2 text-end tabular-nums">{r.unread}</td>
                  <td
                    className={cn(
                      'px-2 py-2 text-end tabular-nums',
                      r.waiting > 0 && 'font-medium text-danger',
                    )}
                  >
                    {r.waiting}
                  </td>
                  <td className="py-2 ps-2 text-end whitespace-nowrap text-muted">
                    {r.oldestWaitingAt ? f.relativeTime(new Date(r.oldestWaitingAt), now) : '—'}
                  </td>
                </tr>
              );
            })}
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
    <Card className="flex flex-col gap-3 rounded-2xl">
      <h3 className="font-semibold">{t('longestWaiting')}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">{t('nobodyWaiting')}</p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {rows.map((r) => (
            <li key={r.conversationId}>
              <Link
                href={`/inbox?c=${r.conversationId}`}
                className="flex items-center gap-3 rounded-xl border border-line p-2.5 hover:bg-surface2"
              >
                <span
                  aria-hidden
                  className="flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white"
                  style={{ backgroundColor: r.status ? SWATCH[r.status.color] : SWATCH.gray }}
                >
                  {initials(r.contactName)}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate font-medium" dir="auto">
                    {r.contactName}
                  </span>
                  <span className="flex min-w-0 items-center gap-2 text-xs text-muted">
                    {r.status ? <StatusChip status={r.status} small /> : null}
                    <span className="truncate">{r.assignee ?? t('unassignedChat')}</span>
                  </span>
                </span>
                <span className="shrink-0 text-xs whitespace-nowrap text-danger">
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
