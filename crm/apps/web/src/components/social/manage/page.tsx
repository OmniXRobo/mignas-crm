'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Page } from '../../staff-shell';
import { Card } from '../../ui/card';
import { QueryState } from '../../ui/query-state';
import { TabBar } from '../../ui/tabs';
import { AccountsTab } from './accounts';
import { CalendarTab } from './calendar';
import { useLibraryOptions } from './common';
import { CreateTab } from './create';
import { DashboardTab } from './dashboard';
import { GroupLibraryTab } from './group-library';
import { GroupsTab } from './groups';
import { HistoryTab } from './history';
import { LibraryTab } from './library';
import { SchedulesTab } from './schedules';

const TABS = [
  'dashboard',
  'library',
  'create',
  'calendar',
  'recurring',
  'groups',
  'grouplib',
  'history',
  'accounts',
] as const;
export type SocialTab = (typeof TABS)[number];

/**
 * Social media management (ADR 0051): the content library, scheduling (once, recurring, manual),
 * the publishing calendar, groups of destinations, history and the connected accounts.
 */
export function SocialManagePage() {
  const t = useTranslations('socialManage');
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const raw = params.get('tab');
  const tab: SocialTab = (TABS as readonly string[]).includes(raw ?? '')
    ? (raw as SocialTab)
    : 'dashboard';
  /** Content picked in the library for "Create post". */
  const [contentId, setContentId] = useState<string | null>(params.get('content'));
  const options = useLibraryOptions();
  const go = (next: SocialTab, content?: string) => {
    if (content !== undefined) setContentId(content);
    const q = new URLSearchParams({ tab: next });
    if (next === 'create' && (content ?? contentId)) q.set('content', content ?? contentId ?? '');
    router.replace(`${pathname}?${q.toString()}`, { scroll: false });
  };

  return (
    <Page
      title={t('title')}
      permission={['social_post.create', 'social_post.approve', 'social_account.manage']}
    >
      <p className="-mt-3 text-sm text-muted">{t('help')}</p>
      <TabBar
        label={t('title')}
        tabs={TABS.map((k) => ({ key: k, label: t(`tab.${k}`) }))}
        value={tab}
        onChange={(k) => {
          go(k);
        }}
      />
      <QueryState query={options}>
        {options.data ? (
          <>
            {options.data.accounts.length === 0 && options.data.destinations.length === 0 ? (
              <Card className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm">{t('noAccounts')}</p>
                <Link href="/settings/social" className="text-sm font-medium text-link">
                  {t('connectAccounts')}
                </Link>
              </Card>
            ) : null}
            {tab === 'dashboard' ? <DashboardTab go={go} /> : null}
            {tab === 'library' ? (
              <LibraryTab
                options={options.data}
                onSchedule={(id) => {
                  go('create', id);
                }}
              />
            ) : null}
            {tab === 'create' ? (
              <CreateTab
                options={options.data}
                contentId={contentId}
                onContent={setContentId}
                onDone={() => {
                  go('recurring');
                }}
              />
            ) : null}
            {tab === 'calendar' ? <CalendarTab options={options.data} /> : null}
            {tab === 'recurring' ? <SchedulesTab options={options.data} /> : null}
            {tab === 'groups' ? <GroupsTab options={options.data} /> : null}
            {tab === 'grouplib' ? <GroupLibraryTab options={options.data} /> : null}
            {tab === 'history' ? <HistoryTab /> : null}
            {tab === 'accounts' ? <AccountsTab options={options.data} /> : null}
          </>
        ) : null}
      </QueryState>
    </Page>
  );
}
