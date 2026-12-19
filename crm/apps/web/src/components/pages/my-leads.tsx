'use client';

import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { LeadRegisterList } from '../lead-register/lead-list';
import { Page } from '../staff-shell';

/**
 * The leads given to me (ADR 0062, 0067): imported and other leads together, with their status,
 * budget and interest; open the details to change them, plan a follow-up, or hand one over.
 */
export function MyLeadsPage() {
  const t = useTranslations('workspace');
  const params = useSearchParams();
  return (
    <Page title={t('myLeads')} permission="conversation.read">
      <p className="-mt-3 text-sm text-muted">{t('myLeadsHelp')}</p>
      <LeadRegisterList mine importId={params.get('import') ?? undefined} />
    </Page>
  );
}
