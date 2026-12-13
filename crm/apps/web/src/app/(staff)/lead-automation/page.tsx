import { Suspense } from 'react';
import { LeadAutomationPage } from '@/components/lead-automation/page';

export default function Route() {
  return (
    <Suspense>
      <LeadAutomationPage />
    </Suspense>
  );
}
