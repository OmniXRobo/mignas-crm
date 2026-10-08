'use client';

import type { AdSourceView, StaffOption } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Megaphone } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { Card } from '../ui/card';
import { ProblemNote } from '../ui/problem';
import { SharingEditor } from './auto-assign';

/**
 * New chats by ad (ADR 0028): each Facebook or Instagram ad customers came from, as Meta first
 * described it, and the people its new chats go to. An ad with nobody chosen follows the number's
 * own "Share new chats automatically" setting.
 */
export function AdsAssignCard({ staff }: { staff: StaffOption[] }) {
  const t = useTranslations('adsAssign');
  const f = useFormatter();
  const dates = useDates();
  const ads = useQuery({
    queryKey: ['inbox', 'ads'],
    queryFn: () => api<AdSourceView[]>('/inbox/ads'),
  });
  return (
    <Card className="flex flex-col gap-4">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Megaphone className="size-5" aria-hidden />
          {t('title')}
        </h2>
        <p className="mt-1 text-sm text-muted">{t('help')}</p>
      </div>
      {ads.error ? (
        <ProblemNote error={ads.error} />
      ) : !ads.data ? null : ads.data.length === 0 ? (
        <p className="text-sm text-muted">{t('empty')}</p>
      ) : (
        ads.data.map((a) => (
          <SharingEditor
            key={a.id}
            legend={a.headline ?? t(a.sourceType === 'post' ? 'untitledPost' : 'untitledAd')}
            path={`/inbox/ads/${a.id}`}
            queryKey={['inbox', 'ads']}
            userIds={a.userIds}
            canEdit={a.canEdit}
            staff={staff}
            offText={t('nowOff')}
            savedOffText={t('savedOff')}
          >
            <div className="flex flex-wrap items-start gap-3 text-sm">
              {a.thumbnailUrl ? (
                // Meta's own preview image of the ad; it is not stored by FlyDesk.
                <img
                  src={a.thumbnailUrl}
                  alt=""
                  className="size-14 shrink-0 rounded-lg object-cover"
                  referrerPolicy="no-referrer"
                  onError={(e) => {
                    // Meta's preview links expire; the ad's words are enough without it.
                    e.currentTarget.hidden = true;
                  }}
                />
              ) : null}
              <div className="min-w-0 flex-1 space-y-1">
                {a.body ? (
                  <p className="line-clamp-2" dir="auto">
                    {a.body}
                  </p>
                ) : null}
                <p className="text-xs text-muted">
                  {t('stats', {
                    count: a.chats,
                    number: a.numberName,
                    last: f.dateTime(new Date(a.lastSeenAt), {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                      timeZone: dates.timeZone,
                    }),
                  })}
                </p>
                {a.url ? (
                  <a
                    href={a.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-link hover:underline"
                  >
                    {t('open')}
                    <ExternalLink className="size-3" aria-hidden />
                  </a>
                ) : null}
              </div>
            </div>
          </SharingEditor>
        ))
      )}
    </Card>
  );
}
