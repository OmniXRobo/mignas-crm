'use client';

import type { SocialDashboardView } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Card } from '../../ui/card';
import { QueryState } from '../../ui/query-state';
import { Stat } from '../../ui/tabs';
import type { SocialTab } from './page';

export function DashboardTab({ go }: { go: (tab: SocialTab) => void }) {
  const t = useTranslations('socialManage');
  const d = useDates();
  const q = useQuery({
    queryKey: ['social', 'library', 'dashboard'],
    queryFn: () => api<SocialDashboardView>('/social/library/dashboard'),
    refetchInterval: 60_000,
  });
  const v = q.data;
  return (
    <QueryState query={q}>
      {v ? (
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label={t('dash.scheduled')} value={String(v.posts.scheduled)} />
            <Stat label={t('dash.awaiting')} value={String(v.posts.awaitingApproval)} />
            <Stat label={t('dash.published')} value={String(v.posts.published)} />
            <Stat label={t('dash.failed')} value={String(v.posts.failed)} />
            <Stat
              label={t('dash.successRate')}
              value={v.posts.successRate === null ? '–' : `${String(v.posts.successRate)}%`}
              hint={t('dash.last30')}
            />
            <Stat
              label={t('dash.recurring')}
              value={String(v.activeRecurring)}
              hint={t('dash.paused', { n: v.pausedRecurring })}
            />
            <Stat label={t('dash.manualPending')} value={String(v.manualPending)} />
            <Stat
              label={t('dash.library')}
              value={String(v.library.total)}
              hint={t('dash.templates', { n: v.library.templates })}
            />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-semibold">{t('dash.upcoming')}</h2>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    go('calendar');
                  }}
                >
                  {t('tab.calendar')}
                </Button>
              </div>
              {v.upcoming.length === 0 ? (
                <p className="text-sm text-muted">{t('dash.noUpcoming')}</p>
              ) : (
                <ul className="flex flex-col divide-y divide-line">
                  {v.upcoming.map((e) => (
                    <li key={e.key} className="flex items-center justify-between gap-3 py-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{e.title}</p>
                        <p className="text-xs text-muted">
                          {d.dateTime(e.at)} · {e.platforms.join(', ')}
                        </p>
                      </div>
                      <Badge tone={e.kind === 'awaiting_approval' ? 'warning' : 'primary'}>
                        {t(`event.${e.kind}`)}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-semibold">{t('dash.failures')}</h2>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    go('history');
                  }}
                >
                  {t('tab.history')}
                </Button>
              </div>
              {v.recentFailures.length === 0 ? (
                <p className="text-sm text-muted">{t('dash.noFailures')}</p>
              ) : (
                <ul className="flex flex-col divide-y divide-line">
                  {v.recentFailures.map((r) => (
                    <li key={r.targetId} className="py-2">
                      <p className="text-sm font-medium">
                        {r.contentTitle ?? t('untitled')} · {r.accountName}
                      </p>
                      <p className="text-xs text-danger">{r.error}</p>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card className="flex flex-col gap-3">
              <h2 className="font-semibold">{t('dash.byPlatform')}</h2>
              {v.byPlatform.length === 0 ? (
                <p className="text-sm text-muted">{t('dash.nothingYet')}</p>
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-start text-muted">
                      <th className="py-1 text-start font-normal">{t('platform')}</th>
                      <th className="py-1 text-end font-normal">{t('dash.published')}</th>
                      <th className="py-1 text-end font-normal">{t('dash.failed')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {v.byPlatform.map((p) => (
                      <tr key={p.platform} className="border-t border-line">
                        <td className="py-1.5 capitalize">{p.platform}</td>
                        <td className="py-1.5 text-end tabular-nums">{p.published}</td>
                        <td className="py-1.5 text-end tabular-nums">{p.failed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
            <Card className="flex flex-col gap-3">
              <h2 className="font-semibold">{t('dash.accounts')}</h2>
              <ul className="grid grid-cols-2 gap-2 text-sm">
                <li>{t('dash.connected', { n: v.accounts.connected })}</li>
                <li>{t('dash.manualDestinations', { n: v.accounts.manual })}</li>
                <li className={v.accounts.expiringSoon ? 'text-warning' : ''}>
                  {t('dash.expiring', { n: v.accounts.expiringSoon })}
                </li>
                <li className={v.accounts.withErrors ? 'text-danger' : ''}>
                  {t('dash.withErrors', { n: v.accounts.withErrors })}
                </li>
              </ul>
              <p className="text-xs text-muted">{t('dash.engagementNote')}</p>
            </Card>
          </div>
        </div>
      ) : null}
    </QueryState>
  );
}
