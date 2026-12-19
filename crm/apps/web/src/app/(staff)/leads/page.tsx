import { Suspense } from 'react';
import { LeadsPage } from '@/components/pages/leads';

export default function Route() {
  return (
    <Suspense>
      <LeadsPage />
    </Suspense>
  );
}
