'use client';

import {
  type SocialSchedulePreview,
  X_MAX_WEIGHT,
  X_THREAD_MAX,
  xThread,
  xWeightedLength,
} from '@flydesk/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, CopyCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { cn } from '../../ui/cn';
import { Check } from '../../ui/tabs';
import { PLATFORM_LABEL } from '../platform';

/** The checks the server makes before saving a schedule (ADR 0074), asked again as it changes. */
export function useSchedulePreview(body: unknown, enabled: boolean) {
  const key = JSON.stringify(body);
  const [settled, setSettled] = useState(key);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(key);
    }, 400);
    return () => {
      clearTimeout(timer);
    };
  }, [key]);
  return useQuery({
    queryKey: ['social', 'library', 'preview', settled],
    queryFn: () =>
      api<SocialSchedulePreview>('/social/library/schedules/preview', {
        body: JSON.parse(settled) as unknown,
      }),
    enabled,
    retry: false,
    placeholderData: keepPreviousData,
  });
}

/** A repeated post and a time that is taken, said before the post is saved. */
export function ScheduleChecks({
  preview,
  again,
  onAgain,
}: {
  preview: SocialSchedulePreview | undefined;
  /** The person wants to post it again although it is a repeat. */
  again: boolean;
  onAgain: (v: boolean) => void;
}) {
  const t = useTranslations('socialSimple.checks');
  const d = useDates();
  if (!preview) return null;
  const { duplicates, shift } = preview;
  if (!duplicates.length && !shift) return null;
  return (
    <div className="flex flex-col gap-3">
      {shift ? (
        <p
          role="status"
          className="flex gap-2 rounded-lg border border-line bg-surface2 p-3 text-sm"
        >
          <CalendarClock className="size-5 shrink-0 text-primary" aria-hidden />
          <span>
            {t('shift', {
              from: d.dateTime(shift.from),
              to: d.dateTime(shift.to),
              account: shift.accountName,
              n: shift.gapMinutes,
            })}
          </span>
        </p>
      ) : null}
      {duplicates.length ? (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-lg border border-warning p-3 text-sm"
        >
          <p className="flex gap-2 font-medium">
            <CopyCheck className="size-5 shrink-0 text-warning" aria-hidden />
            {t('duplicate')}
          </p>
          <ul className="ms-7 list-disc text-muted">
            {duplicates.map((x) => (
              <li key={x.accountId} dir="auto">
                {t(x.state === 'published' ? 'duplicateSent' : 'duplicateWaiting', {
                  title: x.title,
                  account: x.accountName,
                  platform: PLATFORM_LABEL[x.platform],
                  at: d.dateTime(x.at),
                })}
              </li>
            ))}
          </ul>
          <Check checked={again} onChange={onAgain} label={t('again')} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * The text X gets, counted as X counts (ADR 0074): links count 23, emoji 2. Over 280 the post
 * cannot be saved, unless it goes through Buffer and the person chooses a thread.
 */
export function XCounter({
  text,
  canThread,
  asThread,
  onThread,
}: {
  text: string;
  canThread: boolean;
  asThread: boolean;
  onThread: (v: boolean) => void;
}) {
  const t = useTranslations('socialSimple.checks');
  const n = xWeightedLength(text.trim());
  const over = n - X_MAX_WEIGHT;
  const parts = over > 0 ? xThread(text).length : 1;
  const blocked = over > 0 && !(canThread && asThread && parts <= X_THREAD_MAX);
  return (
    <section
      className={cn(
        'flex flex-col gap-2 rounded-lg border p-3 text-sm',
        blocked ? 'border-danger' : 'border-line bg-surface2',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{t('xTitle')}</h3>
        <span
          className={cn('font-medium tabular-nums', over > 0 ? 'text-danger' : 'text-muted')}
          dir="ltr"
          aria-live="polite"
        >
          {n} / {X_MAX_WEIGHT}
        </span>
      </div>
      {/* The count above says the same in numbers. */}
      <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-line">
        <div
          className={cn('h-full rounded-full', blocked ? 'bg-danger' : 'bg-primary')}
          style={{ width: `${String(Math.min(100, (n / X_MAX_WEIGHT) * 100))}%` }}
        />
      </div>
      {blocked ? (
        <p role="alert" className="flex gap-2 text-danger">
          <AlertTriangle className="size-4 shrink-0" aria-hidden />
          {t('xOver', { n: over })}
        </p>
      ) : (
        <p className="text-xs text-muted">{over > 0 ? t('xAsThread', { n: parts }) : t('xHelp')}</p>
      )}
      {over > 0 && canThread ? (
        <Check checked={asThread} onChange={onThread} label={t('xThread', { n: parts })} />
      ) : null}
    </section>
  );
}
