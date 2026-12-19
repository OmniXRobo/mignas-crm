import { Suspense } from 'react';
import { MyLeadsPage } from '@/components/pages/my-leads';

export default function Route() {
  return (
    <Suspense>
      <MyLeadsPage />
    </Suspense>
  );
}
