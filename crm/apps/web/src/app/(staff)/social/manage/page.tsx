import { Suspense } from 'react';
import { SocialManagePage } from '@/components/social/manage/page';

export default function Route() {
  return (
    <Suspense>
      <SocialManagePage />
    </Suspense>
  );
}
