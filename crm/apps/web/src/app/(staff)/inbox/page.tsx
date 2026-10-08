import { Suspense } from 'react';
import { InboxPage } from '@/components/pages/inbox';

export default function Route() {
  return (
    <Suspense>
      <InboxPage />
    </Suspense>
  );
}
