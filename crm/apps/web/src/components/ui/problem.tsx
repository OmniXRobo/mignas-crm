'use client';

import { useTranslations } from 'next-intl';
import { ApiError } from '@/lib/api';

/** Shows an API error in plain words, with the request id to quote to support. */
export function ProblemNote({ error }: { error: unknown }) {
  const t = useTranslations('common');
  if (!error) return null;
  const message = error instanceof ApiError ? error.message : t('error');
  const ref = error instanceof ApiError ? error.problem.requestId : null;
  return (
    <div role="alert" className="rounded-lg border border-line bg-surface2 p-3 text-sm text-danger">
      <p>{message}</p>
      {ref && ref !== 'unknown' ? (
        <p className="mt-1 text-xs text-muted">{t('reference', { id: ref })}</p>
      ) : null}
    </div>
  );
}
