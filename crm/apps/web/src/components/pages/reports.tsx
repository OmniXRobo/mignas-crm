'use client';

import {
  type ConsultantReport,
  type ConsultantRow,
  REPORT_PERIODS,
  type ReportPeriod,
} from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import {
  Award,
  BadgePercent,
  CalendarRange,
  Coins,
  Handshake,
  Inbox,
  LayoutGrid,
  MessageSquareReply,
  Printer,
  Trophy,
  XCircle,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { type ComponentType, type SVGProps, useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { initials } from '../inbox/hooks';
import { LABEL_SWATCH } from '../inbox/labels';
import { StageBar, STAGE_SWATCH, useMoney } from '../pipeline/pipeline';
import { Page } from '../staff-shell';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { Input } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { TabBar } from '../ui/tabs';

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

/**
 * The consultant report (ADR 0064): for each consultant the leads they received and answered,
 * where their clients stand, clients signed and deals closed in the period, sales and commission.
 * A consultant sees their own performance; managers their departments; Owners the whole team.
 */
export function ReportsPage() {
  const t = useTranslations('reports');
  const { timeZone } = useDates();
  const [period, setPeriod] = useState<ReportPeriod>('this_month');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const ready = period !== 'custom' || (from && to && from <= to);
  const q = useQuery({
    queryKey: ['inbox', 'consultant-report', period, from, to, timeZone],
    queryFn: () =>
      api<ConsultantReport>(
        `/inbox/consultant-report?${new URLSearchParams({
          period,
          tz: timeZone,
          ...(period === 'custom' ? { from, to } : {}),
        }).toString()}`,
      ),
    enabled: Boolean(ready),
    placeholderData: (prev) => prev,
  });
  const own = q.data?.ownOnly ?? false;
  return (
    <Page
      title={own ? t('myTitle') : t('title')}
      permission="conversation.read"
      actions={
        <Button
          variant="secondary"
          onClick={() => {
            window.print();
          }}
        >
          <Printer className="size-4" aria-hidden />
          {t('print')}
        </Button>
      }
    >
      <p className="-mt-3 text-sm text-muted">{own ? t('myHelp') : t('help')}</p>
      <div className="flex flex-wrap items-end gap-3 print:hidden">
        <TabBar
          label={t('period')}
          value={period}
          onChange={setPeriod}
          tabs={REPORT_PERIODS.map((p) => ({ key: p, label: t(`period_${p}`) }))}
        />
        {period === 'custom' ? (
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-sm">
              <span className="text-muted">{t('from')}</span>
              <Input
                type="date"
                value={from}
                className="w-auto"
                onChange={(e) => {
                  setFrom(e.target.value);
                }}
              />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <span className="text-muted">{t('to')}</span>
              <Input
                type="date"
                value={to}
                className="w-auto"
                onChange={(e) => {
                  setTo(e.target.value);
                }}
              />
            </label>
          </div>
        ) : null}
      </div>
      {!ready ? (
        <p className="text-sm text-muted">{t('pickDays')}</p>
      ) : q.isPending ? (
        <Spinner label={t('loading')} />
      ) : q.error ? (
        <ProblemNote error={q.error} />
      ) : (
        <Report r={q.data} />
      )}
    </Page>
  );
}

function Report({ r }: { r: ConsultantReport }) {
  const t = useTranslations('reports');
  const money = useMoney();
  const tot = r.totals;
  const answeredPct = tot.leadsReceived
    ? Math.round((tot.leadsAnswered / tot.leadsReceived) * 100)
    : null;
  const kpis: { key: string; icon: Icon; tint: string; value: string; note?: string }[] = [
    {
      key: 'leadsReceived',
      icon: Inbox,
      tint: '#2F80ED',
      value: String(tot.leadsReceived),
      note: answeredPct === null ? undefined : t('answeredPct', { pct: answeredPct }),
    },
    {
      key: 'medianReply',
      icon: MessageSquareReply,
      tint: '#0FA3A3',
      value: tot.medianFirstReplyMin === null ? '—' : t('minutes', { n: tot.medianFirstReplyMin }),
    },
    {
      key: 'signed',
      icon: Handshake,
      tint: STAGE_SWATCH.signed,
      value: String(tot.signedInPeriod),
      note: t('signedNow', { count: tot.clients.signed }),
    },
    {
      key: 'won',
      icon: Trophy,
      tint: STAGE_SWATCH.won,
      value: String(tot.wonInPeriod),
      note: t('lostCount', { count: tot.lostInPeriod }),
    },
    { key: 'sales', icon: Coins, tint: '#E2A400', value: money.totals(tot.sales, true) },
    {
      key: 'commission',
      icon: BadgePercent,
      tint: '#F2711C',
      value: money.totals(tot.commission, true),
      note: tot.conversionPct === null ? undefined : t('conversion', { pct: tot.conversionPct }),
    },
  ];
  const ranked = [...r.consultants].sort(
    (a, b) =>
      b.wonInPeriod - a.wonInPeriod ||
      sumMinor(b.sales) - sumMinor(a.sales) ||
      b.signedInPeriod - a.signedInPeriod ||
      b.leadsReceived - a.leadsReceived,
  );
  return (
    <div className="flex flex-col gap-5">
      <p className="flex items-center gap-2 text-sm text-muted">
        <CalendarRange className="size-4" aria-hidden />
        {t('range', { from: r.period.from, to: r.period.to })}
      </p>
      <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {kpis.map((k) => (
          <li
            key={k.key}
            className="flex flex-col gap-2 rounded-2xl border border-line bg-surface p-4 shadow-sm"
          >
            <span
              aria-hidden
              className="flex size-9 items-center justify-center rounded-xl"
              style={{ backgroundColor: `${k.tint}1F`, color: k.tint }}
            >
              <k.icon className="size-5" />
            </span>
            <span className="text-sm text-muted">{t(`kpi_${k.key}`)}</span>
            <span className="truncate text-2xl leading-none font-semibold tabular-nums">
              {k.value}
            </span>
            {k.note ? <span className="text-xs text-muted">{k.note}</span> : null}
          </li>
        ))}
      </ul>

      {r.consultants.length === 0 ? (
        <Card className="rounded-2xl">
          <p className="text-sm text-muted">{t('noConsultants')}</p>
        </Card>
      ) : (
        <>
          <section aria-labelledby="rep-cards" className="flex flex-col gap-3">
            <h2 id="rep-cards" className="text-lg font-semibold">
              {r.ownOnly ? t('myNumbers') : t('leaderboard')}
            </h2>
            <ul className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
              {ranked.map((c, i) => (
                <li key={c.id}>
                  <ConsultantCard c={c} rank={r.ownOnly ? null : i + 1} />
                </li>
              ))}
            </ul>
          </section>
          {r.ownOnly ? null : <TeamTable rows={ranked} totals={r.totals} />}
          <StatusMatrix r={r} />
        </>
      )}
      <RecentDeals deals={r.recentDeals} />
    </div>
  );
}

function sumMinor(list: { minor: number }[]): number {
  return list.reduce((n, m) => n + m.minor, 0);
}

function ConsultantCard({ c, rank }: { c: ConsultantRow; rank: number | null }) {
  const t = useTranslations('reports');
  const tp = useTranslations('pipeline');
  const money = useMoney();
  const held = c.clients.open + c.clients.signed + c.clients.won + c.clients.lost;
  const medal = rank === 1 ? '#E2A400' : rank === 2 ? '#8696A0' : rank === 3 ? '#C0703A' : null;
  return (
    <article className="relative flex h-full flex-col gap-4 overflow-hidden rounded-2xl border border-line bg-surface p-5 shadow-sm">
      <span
        aria-hidden
        className="absolute inset-x-0 top-0 h-1.5"
        style={{
          backgroundImage: `linear-gradient(90deg, ${STAGE_SWATCH.open}, ${STAGE_SWATCH.signed}, ${STAGE_SWATCH.won})`,
        }}
      />
      <header className="flex items-center gap-3">
        <span className="relative">
          <span
            aria-hidden
            className="flex size-12 items-center justify-center rounded-full bg-primary text-base font-semibold text-primary-fg"
          >
            {initials(c.name)}
          </span>
          {medal ? (
            <span
              className="absolute -end-1 -bottom-1 flex size-5 items-center justify-center rounded-full text-white ring-2 ring-surface"
              style={{ backgroundColor: medal }}
              title={t('rank', { n: rank ?? 0 })}
            >
              <Award className="size-3" aria-hidden />
            </span>
          ) : null}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-semibold" dir="auto">
            {c.name}
          </span>
          <span className="truncate text-xs text-muted">
            {rank ? `#${String(rank)}` : null}
            {rank && c.department ? ' · ' : null}
            {c.department}
          </span>
        </span>
        <span className="text-end">
          <span className="block text-xs text-muted">{t('kpi_sales')}</span>
          <span className="block font-semibold tabular-nums">{money.totals(c.sales, true)}</span>
        </span>
      </header>
      <dl className="grid grid-cols-4 gap-2 text-center">
        <Stat label={t('col_leads')} value={c.leadsReceived} />
        <Stat label={t('col_answered')} value={c.leadsAnswered} />
        <Stat label={t('col_signed')} value={c.signedInPeriod} tint={STAGE_SWATCH.signed} />
        <Stat label={t('col_won')} value={c.wonInPeriod} tint={STAGE_SWATCH.won} />
      </dl>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between text-xs text-muted">
          <span>{t('clientsHeld', { count: held })}</span>
          <span>{c.conversionPct === null ? '—' : t('conversion', { pct: c.conversionPct })}</span>
        </div>
        <StageBar stages={c.clients} />
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
          {(['open', 'signed', 'won', 'lost'] as const).map((s) => (
            <span key={s} className="inline-flex items-center gap-1">
              <span
                aria-hidden
                className="size-2 rounded-full"
                style={{ backgroundColor: STAGE_SWATCH[s] }}
              />
              {tp(`stage_${s}`)} {c.clients[s]}
            </span>
          ))}
        </div>
      </div>
      <footer className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-sm">
        <span className="text-muted">
          {t('pipeline')}:{' '}
          <span className="font-medium text-text">{money.totals(c.pipelineValue, true)}</span>
        </span>
        <Link
          href={`/board?consultant=${c.id}`}
          className="inline-flex items-center gap-1 text-link hover:underline print:hidden"
        >
          <LayoutGrid className="size-4" aria-hidden />
          {t('viewClients')}
        </Link>
      </footer>
    </article>
  );
}

function Stat({ label, value, tint }: { label: string; value: number; tint?: string }) {
  return (
    <div className="rounded-xl bg-surface2 px-1 py-2">
      <dt className="truncate text-[0.6875rem] text-muted">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums" style={tint ? { color: tint } : undefined}>
        {value}
      </dd>
    </div>
  );
}

function TeamTable({
  rows,
  totals,
}: {
  rows: ConsultantRow[];
  totals: ConsultantReport['totals'];
}) {
  const t = useTranslations('reports');
  const money = useMoney();
  const cells = (c: Omit<ConsultantRow, 'id' | 'name' | 'department'>) => [
    c.leadsReceived,
    c.leadsAnswered,
    c.medianFirstReplyMin === null ? '—' : t('minutes', { n: c.medianFirstReplyMin }),
    c.clients.open,
    c.clients.signed,
    c.signedInPeriod,
    c.wonInPeriod,
    c.lostInPeriod,
    money.totals(c.sales),
    money.totals(c.commission),
    money.totals(c.pipelineValue),
    c.conversionPct === null ? '—' : `${String(c.conversionPct)}%`,
  ];
  const heads = [
    'col_leads',
    'col_answered',
    'col_reply',
    'col_working',
    'col_signedNow',
    'col_signed',
    'col_won',
    'col_lost',
    'col_sales',
    'col_commission',
    'col_pipeline',
    'col_conversion',
  ];
  return (
    <Card className="flex flex-col gap-3 overflow-x-auto rounded-2xl">
      <h2 className="text-lg font-semibold">{t('teamTable')}</h2>
      <table className="w-full min-w-[56rem] text-sm">
        <thead className="text-xs text-muted">
          <tr>
            <th className="py-2 pe-3 text-start font-medium">{t('col_consultant')}</th>
            {heads.map((h) => (
              <th key={h} className="px-2 py-2 text-end font-medium">
                {t(h)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((c) => (
            <tr key={c.id}>
              <td className="py-2 pe-3 font-medium whitespace-nowrap" dir="auto">
                {c.name}
              </td>
              {cells(c).map((v, i) => (
                <td key={heads[i]} className="px-2 py-2 text-end whitespace-nowrap tabular-nums">
                  {v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot className="border-t-2 border-line font-semibold">
          <tr>
            <td className="py-2 pe-3">{t('total')}</td>
            {cells(totals).map((v, i) => (
              <td key={heads[i]} className="px-2 py-2 text-end whitespace-nowrap tabular-nums">
                {v}
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
    </Card>
  );
}

/** Clients each consultant holds now, per status: the lead statuses at a glance. */
function StatusMatrix({ r }: { r: ConsultantReport }) {
  const t = useTranslations('reports');
  const ti = useTranslations('inbox');
  const cols = [
    ...r.statuses.map((s) => ({ id: s.id, name: s.name, color: LABEL_SWATCH[s.color] })),
    { id: 'none', name: ti('noStatus'), color: LABEL_SWATCH.gray },
  ].filter((c) => c.id !== 'none' || (r.totals.byStatus.none ?? 0) > 0);
  const max = Math.max(1, ...r.consultants.flatMap((c) => Object.values(c.byStatus)));
  if (!cols.length) return null;
  return (
    <Card className="flex flex-col gap-3 overflow-x-auto rounded-2xl">
      <div>
        <h2 className="text-lg font-semibold">{t('statusMatrix')}</h2>
        <p className="text-sm text-muted">{t('statusMatrixHelp')}</p>
      </div>
      <table className="w-full text-sm">
        <thead className="text-xs text-muted">
          <tr>
            <th className="py-2 pe-3 text-start font-medium">{t('col_consultant')}</th>
            {cols.map((c) => (
              <th key={c.id} className="px-1 py-2 text-center font-medium">
                <span className="inline-flex max-w-28 items-center gap-1">
                  <span
                    aria-hidden
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: c.color }}
                  />
                  <span className="truncate" dir="auto" title={c.name}>
                    {c.name}
                  </span>
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {r.consultants.map((p) => (
            <tr key={p.id}>
              <td className="py-1.5 pe-3 font-medium whitespace-nowrap" dir="auto">
                {p.name}
              </td>
              {cols.map((c) => {
                const n = p.byStatus[c.id] ?? 0;
                return (
                  <td key={c.id} className="px-1 py-1.5 text-center">
                    <span
                      className={cn(
                        'inline-flex min-w-9 justify-center rounded-md px-1.5 py-1 tabular-nums',
                        n ? 'font-medium' : 'text-muted',
                      )}
                      style={
                        n
                          ? {
                              backgroundColor: `${c.color}${Math.round(20 + (n / max) * 60)
                                .toString(16)
                                .padStart(2, '0')}`,
                            }
                          : undefined
                      }
                    >
                      {n}
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function RecentDeals({ deals }: { deals: ConsultantReport['recentDeals'] }) {
  const t = useTranslations('reports');
  const tp = useTranslations('pipeline');
  const money = useMoney();
  const dates = useDates();
  return (
    <Card className="flex flex-col gap-3 rounded-2xl">
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <Trophy className="size-5" style={{ color: STAGE_SWATCH.won }} aria-hidden />
        {t('recentDeals')}
      </h2>
      {deals.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-muted">
          <XCircle className="size-4" aria-hidden />
          {t('noDeals')}
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {deals.map((d) => {
            const row = (
              <>
                <span
                  aria-hidden
                  className="flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white"
                  style={{ backgroundColor: STAGE_SWATCH.won }}
                >
                  {initials(d.name)}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium" dir="auto">
                    {d.name}
                  </span>
                  <span className="truncate text-xs text-muted">
                    {[
                      d.side ? tp(`side_${d.side}`) : null,
                      d.consultant,
                      dates.dateTime(d.closedAt),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <span className="shrink-0 font-semibold tabular-nums">
                  {d.value ? money.format(d.value.minor, d.value.currency) : '—'}
                </span>
              </>
            );
            return (
              <li key={d.contactId}>
                {d.conversationId ? (
                  <Link
                    href={`/inbox?c=${d.conversationId}`}
                    className="flex items-center gap-3 py-2.5 hover:bg-surface2"
                  >
                    {row}
                  </Link>
                ) : (
                  <div className="flex items-center gap-3 py-2.5">{row}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
