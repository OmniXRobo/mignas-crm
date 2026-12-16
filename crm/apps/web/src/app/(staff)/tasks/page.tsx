import { Suspense } from 'react';
import { TasksPage } from '@/components/pages/tasks';

export default function Route() {
  return (
    <Suspense>
      <TasksPage kind="task" />
    </Suspense>
  );
}
