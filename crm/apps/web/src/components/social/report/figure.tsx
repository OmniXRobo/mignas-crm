'use client';

import type { SocialReportFigure } from '@flydesk/shared';
import { useFormatter, useTranslations } from 'next-intl';
import { cn } from '../../ui/cn';

/** The change against the period before, in words a screen reader can say too. */
export function Change({ figure: x }: { figure: SocialReportFigure }) {
  const t = useTranslations('socialReport');
  const f = useFormatter();
  if (x.value === null || x.previous === null) return null;
  if (x.value === x.previous)
    return <span className="text-xs whitespace-nowrap text-muted">{t('same')}</span>;
  if (x.change === null)
    return <span className="text-xs text-muted">{t('before', { n: f.number(x.previous) })}</span>;
  return (
    <span className="text-xs text-muted" title={t('before', { n: f.number(x.previous) })}>
      <span dir="ltr" className="tabular-nums">
        {x.change > 0 ? '▲' : '▼'} {f.number(Math.abs(x.change), { maximumFractionDigits: 1 })}%
      </span>
    </span>
  );
}

/** A figure, or in plain words why there is none. Never a zero in place of a missing one. */
export function Figure({
  figure: x,
  big,
}: {
  figure: Pick<SocialReportFigure, 'value' | 'reason'> & { partial?: boolean };
  big?: boolean;
}) {
  const t = useTranslations('socialReport');
  const f = useFormatter();
  if (x.value === null)
    return x.reason ? (
      <span
        className={cn('whitespace-nowrap text-muted', big ? 'text-sm' : 'text-xs')}
        title={t(`reason.${x.reason}`)}
      >
        {t('unavailable')}
        <span className="sr-only">: {t(`reason.${x.reason}`)}</span>
      </span>
    ) : (
      <span className="text-muted">–</span>
    );
  return (
    <span className={cn('tabular-nums', big && 'text-2xl font-semibold')}>
      {f.number(x.value)}
      {x.partial ? (
        <span title={t('partial')} className="text-muted">
          *<span className="sr-only"> {t('partial')}</span>
        </span>
      ) : null}
    </span>
  );
}
