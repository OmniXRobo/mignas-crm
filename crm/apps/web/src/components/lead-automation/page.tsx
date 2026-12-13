'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Page } from '../staff-shell';
import { Card } from '../ui/card';
import { QueryState } from '../ui/query-state';
import { TabBar } from '../ui/tabs';
import { CampaignTab } from './campaigns';
import { useLeadOptions } from './common';
import { LeadDashboardTab } from './dashboard';
import { DistributionTab } from './distribution';
import { EscalationTab } from './escalation';
import { LeadsTab, LogsTab } from './leads';
import { RulesTab } from './rules';

const TABS = [
  'dashboard',
  'campaigns',
  'whatsapp',
  'rules',
  'distribution',
  'escalation',
  'unassigned',
  'logs',
] as const;
type Tab = (typeof TABS)[number];

/**
 * Lead automation (ADR 0052): every new lead, from Meta ads, lead forms, WhatsApp or the intake
 * API, goes to the right consultant by rules, teams and fallbacks, with a full record of why.
 */
export function LeadAutomationPage() {
  const t = useTranslations('leadAuto');
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const raw = params.get('tab');
  const tab: Tab = (TABS as readonly string[]).includes(raw ?? '') ? (raw as Tab) : 'dashboard';
  const options = useLeadOptions();
  return (
    <Page title={t('title')} permission="lead_routing.read">
      <p className="-mt-3 text-sm text-muted">{t('help')}</p>
      <TabBar
        label={t('title')}
        tabs={TABS.map((k) => ({ key: k, label: t(`tab.${k}`) }))}
        value={tab}
        onChange={(k) => {
          router.replace(`${pathname}?tab=${k}`, { scroll: false });
        }}
      />
      <QueryState query={options}>
        {options.data ? (
          <>
            {!options.data.settings.enabled ? (
              <Card className="border-warning text-sm">{t('offNotice')}</Card>
            ) : null}
            {tab === 'dashboard' ? <LeadDashboardTab /> : null}
            {tab === 'campaigns' ? <CampaignTab options={options.data} /> : null}
            {tab === 'whatsapp' ? <RulesTab kind="whatsapp" options={options.data} /> : null}
            {tab === 'rules' ? <RulesTab kind="rule" options={options.data} /> : null}
            {tab === 'distribution' ? <DistributionTab options={options.data} /> : null}
            {tab === 'escalation' ? <EscalationTab options={options.data} /> : null}
            {tab === 'unassigned' ? <LeadsTab options={options.data} initial="unassigned" /> : null}
            {tab === 'logs' ? <LogsTab options={options.data} /> : null}
          </>
        ) : null}
      </QueryState>
    </Page>
  );
}
