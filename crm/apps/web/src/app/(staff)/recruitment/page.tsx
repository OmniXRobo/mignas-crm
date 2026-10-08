import { Suspense } from 'react';
import { RecruitmentPage } from '@/components/pages/recruitment';

export default function Route() {
  return (
    <Suspense>
      <RecruitmentPage />
    </Suspense>
  );
}
