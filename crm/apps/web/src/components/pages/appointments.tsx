'use client';

import type { AppointmentView } from '@flydesk/shared';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { AppointmentCard, AppointmentDialog } from '../appointments/appointments';
import { Page } from '../staff-shell';
import { cn } from '../ui/cn';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

/** Appointments the viewer can see, by day: upcoming or past, everyone's or only theirs. */
export function AppointmentsPage() {
  const t = useTranslations('appointments');
  const dates = useDates();
  const params = useSearchParams();
  const [when, setWhen] = useState<'upcoming' | 'past'>('upcoming');
  const [mine, setMine] = useState(false);
  const [editing, setEditing] = useState<AppointmentView | null>(null);
  const list = useQuery({
    queryKey: ['inbox', 'appointments', { when, mine }],
    queryFn: () => api<AppointmentView[]>(`/appointments?when=${when}&mine=${String(mine)}`),
  });
  const open = params.get('open');
  useEffect(() => {
    if (!open) return;
    void api<AppointmentView>(`/appointments/${open}`)
      .then((a) => {
        if (a.can.edit) setEditing(a);
      })
      .catch(() => undefined);
  }, [open]);

  const days = new Map<string, AppointmentView[]>();
  for (const a of list.data ?? []) {
    const k = dates.dayKey(a.startsAt);
    days.set(k, [...(days.get(k) ?? []), a]);
  }

  return (
    <Page title={t('title')} permission="conversation.read">
      <p className="-mt-3 text-sm text-muted">{t('pageHelp')}</p>
      <div className="flex flex-wrap items-center gap-3">
        <div role="tablist" className="flex rounded-lg border border-line p-0.5">
          {(['upcoming', 'past'] as const).map((w) => (
            <button
              key={w}
              type="button"
              role="tab"
              aria-selected={when === w}
              onClick={() => {
                setWhen(w);
              }}
              className={cn(
                'rounded-md px-3 py-1.5 text-sm',
                when === w ? 'bg-surface2 font-medium' : 'text-muted hover:text-text',
              )}
            >
              {t(`tab_${w}`)}
            </button>
          ))}
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={mine}
            onChange={(e) => {
              setMine(e.target.checked);
            }}
            className="size-4 accent-[var(--fd-primary)]"
          />
          {t('onlyMine')}
        </label>
      </div>
      {list.isPending ? (
        <Spinner label={t('loading')} />
      ) : list.error ? (
        <ProblemNote error={list.error} />
      ) : list.data.length === 0 ? (
        <p className="text-muted">{when === 'upcoming' ? t('emptyUpcoming') : t('emptyPast')}</p>
      ) : (
        [...days.entries()].map(([day, items]) => (
          <section
            key={day}
            aria-label={dates.day(items[0]?.startsAt ?? day)}
            className="flex flex-col gap-2"
          >
            <h2 className="font-semibold">{dates.day(items[0]?.startsAt ?? day)}</h2>
            <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {items.map((a) => (
                <li key={a.id}>
                  <AppointmentCard
                    a={a}
                    showClient
                    onEdit={() => {
                      setEditing(a);
                    }}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      {editing ? (
        <AppointmentDialog
          conversationId={editing.conversationId}
          phone={editing.contact.phone}
          existing={editing}
          onClose={() => {
            setEditing(null);
          }}
        />
      ) : null}
    </Page>
  );
}
