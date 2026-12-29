'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Page } from '../../staff-shell';
import { QueryState } from '../../ui/query-state';
import { TabBar } from '../../ui/tabs';
import { ConnectedAccountsTab } from './connected';
import { useLibraryOptions } from './common';
import { CreatePostTab } from './create-post';
import { PublishingHistoryTab } from './results';
import { SocialReport } from '../report/page';
import { LibraryTab } from './library';
import { ScheduledPostsTab } from './scheduled';

/** The screens of Social media management (ADR 0061) and the report (ADR 0074). */
const TABS = ['accounts', 'library', 'create', 'scheduled', 'history', 'report'] as const;
export type SocialTab = (typeof TABS)[number];

/** Addresses saved from the earlier, longer menu still open the right screen. */
const OLD_TABS: Record<string, SocialTab> = {
  dashboard: 'create',
  calendar: 'scheduled',
  recurring: 'scheduled',
  groups: 'accounts',
  grouplib: 'accounts',
};

/**
 * Social media management, simplified (ADR 0061): connect accounts and import groups, keep posts
 * in the library, create a post by hand or with AI, schedule it once or every day, and see each
 * result. Platform rules and account protection keep running in the background.
 */
export function SocialManagePage() {
  const t = useTranslations('socialSimple');
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const raw = params.get('tab') ?? '';
  const tab: SocialTab = (TABS as readonly string[]).includes(raw)
    ? (raw as SocialTab)
    : (OLD_TABS[raw] ?? 'create');
  const options = useLibraryOptions();
  const go = (next: SocialTab, content?: string) => {
    const q = new URLSearchParams({ tab: next });
    if (content) q.set('content', content);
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
            {tab === 'accounts' ? <ConnectedAccountsTab options={options.data} /> : null}
            {tab === 'library' ? (
              <LibraryTab
                options={options.data}
                onSchedule={(id) => {
                  go('create', id);
                }}
              />
            ) : null}
            {tab === 'create' ? (
              <CreatePostTab
                options={options.data}
                contentId={params.get('content')}
                onDone={() => {
                  go('scheduled');
                }}
                onAccounts={() => {
                  go('accounts');
                }}
              />
            ) : null}
            {tab === 'scheduled' ? <ScheduledPostsTab options={options.data} /> : null}
            {tab === 'history' ? <PublishingHistoryTab /> : null}
            {tab === 'report' ? <SocialReport /> : null}
          </>
        ) : null}
      </QueryState>
    </Page>
  );
}
