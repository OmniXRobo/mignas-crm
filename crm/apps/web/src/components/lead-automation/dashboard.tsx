'use client';

import type { CountRow, LeadDashboardView } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { Badge } from '../ui/badge';
import { Card } from '../ui/card';
import { Field, Select } from '../ui/field';
import { QueryState } from '../ui/query-state';
import { Stat } from '../ui/tabs';
import { useMethodLabel } from './common';

function Breakdown({ title, rows }: { title: string; rows: CountRow[] }) {
  const t = useTranslations('leadAuto');
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <Card className="flex flex-col gap-2">
      <h2 className="font-semibold">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">{t('noData')}</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {rows.slice(0, 10).map((r) => (
            <li key={r.key} className="flex flex-col gap-0.5">
              <div className="flex justify-between gap-2 text-sm">
                <span className="truncate">{r.label}</span>
                <span className="tabular-nums">
                  {r.count}
                  <span className="text-muted"> · {t('converted', { n: r.converted })}</span>
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-surface2">
                <div
                  className="h-1.5 rounded-full bg-primary"
                  style={{ width: `${String((r.count / max) * 100)}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function LeadDashboardTab() {
  const t = useTranslations('leadAuto');
  const d = useDates();
  const method = useMethodLabel();
  const [days, setDays] = useState(30);
  const q = useQuery({
    queryKey: ['lead-automation', 'dashboard', days],
    queryFn: () => api<LeadDashboardView>(`/lead-automation/dashboard?days=${String(days)}`),
    refetchInterval: 60_000,
  });
  const v = q.data;
  const pct = (n: number | null) => (n === null ? '–' : `${String(n)}%`);
  const mins = (n: number | null) => (n === null ? '–' : t('minutes', { n }));
  return (
    <div className="flex flex-col gap-4">
      <div className="w-48">
        <Field label={t('period')}>
          {(p) => (
            <Select
              {...p}
              value={days}
              onChange={(e) => {
                setDays(Number(e.target.value));
              }}
            >
              {[1, 7, 30, 90, 365].map((n) => (
                <option key={n} value={n}>
                  {t('lastDays', { n })}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <QueryState query={q}>
        {v ? (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label={t('stat.total')} value={String(v.total)} />
              <Stat label={t('stat.auto')} value={String(v.autoAssigned)} />
              <Stat label={t('stat.manual')} value={String(v.manuallyAssigned)} />
              <Stat label={t('stat.unassigned')} value={String(v.unassigned)} />
              <Stat label={t('stat.duplicates')} value={String(v.duplicates)} />
              <Stat label={t('stat.response')} value={mins(v.avgResponseMinutes)} />
              <Stat label={t('stat.conversion')} value={pct(v.conversionRate)} />
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <Breakdown title={t('by.source')} rows={v.bySource} />
              <Breakdown title={t('by.campaign')} rows={v.byCampaign} />
              <Breakdown title={t('by.ad')} rows={v.byAd} />
              <Breakdown title={t('by.department')} rows={v.byDepartment} />
              <Breakdown title={t('by.rule')} rows={v.byRule} />
              <Card className="flex flex-col gap-2">
                <h2 className="font-semibold">{t('by.consultant')}</h2>
                {v.byConsultant.length === 0 ? (
                  <p className="text-sm text-muted">{t('noData')}</p>
                ) : (
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-muted">
                        <th className="py-1 text-start font-normal">{t('consultant')}</th>
                        <th className="py-1 text-end font-normal">{t('leads')}</th>
                        <th className="py-1 text-end font-normal">{t('convertedShort')}</th>
                        <th className="py-1 text-end font-normal">{t('response')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {v.byConsultant.map((r) => (
                        <tr key={r.key} className="border-t border-line">
                          <td className="py-1.5">{r.label}</td>
                          <td className="py-1.5 text-end tabular-nums">{r.count}</td>
                          <td className="py-1.5 text-end tabular-nums">{r.converted}</td>
                          <td className="py-1.5 text-end tabular-nums">
                            {mins(r.avgResponseMinutes)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Card>
              <Card className="flex flex-col gap-2">
                <h2 className="font-semibold">{t('workload')}</h2>
                <ul className="flex flex-col gap-1 text-sm">
                  {v.workload.map((w) => (
                    <li key={w.userId} className="flex items-center justify-between gap-2">
                      <span>{w.name}</span>
                      <span className="flex items-center gap-2">
                        {w.onLeave ? <Badge tone="warning">{t('onLeave')}</Badge> : null}
                        <span className="tabular-nums">{t('openLeads', { n: w.openLeads })}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
              <Card className="flex flex-col gap-2">
                <h2 className="font-semibold">{t('recent')}</h2>
                {v.recent.length === 0 ? (
                  <p className="text-sm text-muted">{t('noData')}</p>
                ) : (
                  <ul className="flex flex-col divide-y divide-line text-sm">
                    {v.recent.map((e) => (
                      <li key={e.id} className="py-1.5">
                        <p>
                          {e.to ?? t('queue')} ·{' '}
                          <span className="text-muted">{method(e.method)}</span>
                        </p>
                        <p className="text-xs text-muted">
                          {d.relative(e.at)}
                          {e.rule ? ` · ${e.rule}` : ''}
                          {e.reason ? ` · ${e.reason}` : ''}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </div>
        ) : null}
      </QueryState>
    </div>
  );
}
