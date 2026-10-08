'use client';

import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { ProblemNote } from './problem';
import { Spinner } from './spinner';

/** Loading, error and empty states shared by pages. */
export function QueryState({
  query,
  empty,
  children,
}: {
  query: { isPending: boolean; error: unknown; refetch: () => unknown };
  empty?: ReactNode;
  children: ReactNode;
}) {
  const tc = useTranslations('common');
  if (query.isPending)
    return (
      <div className="flex justify-center py-10 text-muted">
        <Spinner label={tc('loading')} />
      </div>
    );
  if (query.error)
    return (
      <div className="flex flex-col items-start gap-2">
        <ProblemNote error={query.error} />
        <button className="text-sm text-link" onClick={() => void query.refetch()}>
          {tc('retry')}
        </button>
      </div>
    );
  return <>{empty ?? children}</>;
}
