'use client';

import {
  SOCIAL_PLATFORMS,
  type CalendarEventKind,
  type SocialCalendarEvent,
  type SocialLibraryOptions,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type DragEvent, type ReactNode, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { isoToZonedInput, useDates, zonedInputToIso } from '@/lib/format';
import { useToast } from '../../toast';
import { Button } from '../../ui/button';
import { Card } from '../../ui/card';
import { cn } from '../../ui/cn';
import { Field, Select } from '../../ui/field';
import { ProblemNote } from '../../ui/problem';
import { QueryState } from '../../ui/query-state';
import { TabBar } from '../../ui/tabs';
import { todayIn } from './create';

type View = 'month' | 'week' | 'day';

const KIND_STYLE: Record<CalendarEventKind, string> = {
  scheduled: 'border-s-primary',
  awaiting_approval: 'border-s-warning',
  recurring: 'border-s-link',
  published: 'border-s-success',
  partly_published: 'border-s-warning',
  failed: 'border-s-danger',
  manual: 'border-s-muted',
};

/** Calendar days as YYYY-MM-DD, worked out without time zones (pure date arithmetic). */
function addDays(day: string, n: number): string {
  const [y = 1970, m = 1, d = 1] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function weekday(day: string): number {
  const [y = 1970, m = 1, d = 1] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
function addMonths(day: string, n: number): string {
  const [y = 1970, m = 1] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
}

function range(view: View, anchor: string): string[] {
  if (view === 'day') return [anchor];
  if (view === 'week') {
    const start = addDays(anchor, -weekday(anchor));
    return Array.from({ length: 7 }, (_, i) => addDays(start, i));
  }
  const first = `${anchor.slice(0, 7)}-01`;
  const start = addDays(first, -weekday(first));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);

export function CalendarTab({ options }: { options: SocialLibraryOptions }) {
  const t = useTranslations('socialManage');
  const d = useDates();
  const zone = d.timeZone;
  const qc = useQueryClient();
  const toast = useToast();
  const [view, setView] = useState<View>('month');
  const [anchor, setAnchor] = useState(() => todayIn(zone));
  const [platform, setPlatform] = useState('');
  const [brand, setBrand] = useState('');
  const [campaign, setCampaign] = useState('');
  const [selected, setSelected] = useState<SocialCalendarEvent | null>(null);
  const days = useMemo(() => range(view, anchor), [view, anchor]);
  const first = days[0] ?? anchor;
  const last = days[days.length - 1] ?? anchor;
  const from = zonedInputToIso(`${first}T00:00`, zone);
  const to = zonedInputToIso(`${addDays(last, 1)}T00:00`, zone);
  const params = new URLSearchParams({ from, to });
  if (platform) params.set('platform', platform);
  if (brand) params.set('brand', brand);
  if (campaign) params.set('campaign', campaign);
  const events = useQuery({
    queryKey: ['social', 'library', 'calendar', params.toString()],
    queryFn: () => api<SocialCalendarEvent[]>(`/social/library/calendar?${params.toString()}`),
  });
  const move = useMutation({
    mutationFn: (v: { e: SocialCalendarEvent; at: string }) =>
      api('/social/library/calendar/move', {
        body: { postId: v.e.postId, version: v.e.version, scheduledFor: v.at },
      }),
    onSuccess: () => {
      toast(t('moved'));
      void qc.invalidateQueries({ queryKey: ['social'] });
    },
  });
  const byDay = useMemo(() => {
    const m = new Map<string, SocialCalendarEvent[]>();
    for (const e of events.data ?? []) {
      const k = d.dayKey(e.at);
      m.set(k, [...(m.get(k) ?? []), e]);
    }
    return m;
  }, [events.data, d]);

  const step = (n: number) => {
    setAnchor((a) =>
      view === 'month' ? addMonths(a, n) : addDays(a, view === 'week' ? 7 * n : n),
    );
  };
  /** Drop: a day cell keeps the post's time of day; an hour cell sets the hour. */
  const drop = (ev: DragEvent, day: string, hour?: number) => {
    ev.preventDefault();
    const key = ev.dataTransfer.getData('text/plain');
    const e = events.data?.find((x) => x.key === key);
    if (!e?.movable) return;
    const local = isoToZonedInput(e.at, zone);
    const minutes = local.slice(14, 16);
    const time =
      hour === undefined ? local.slice(11, 16) : `${String(hour).padStart(2, '0')}:${minutes}`;
    const at = zonedInputToIso(`${day}T${time}`, zone);
    if (at !== e.at) move.mutate({ e, at });
  };
  const today = todayIn(zone);
  const monthTitle = d.day(zonedInputToIso(`${anchor}T12:00`, zone));

  const chip = (e: SocialCalendarEvent) => (
    <button
      key={e.key}
      type="button"
      draggable={e.movable}
      onDragStart={(ev) => {
        ev.dataTransfer.setData('text/plain', e.key);
      }}
      onClick={() => {
        setSelected(e);
      }}
      title={`${d.time(e.at)} ${e.title}`}
      className={cn(
        'w-full truncate rounded border border-s-4 border-line bg-surface2 px-1.5 py-0.5 text-start text-xs',
        KIND_STYLE[e.kind],
        e.movable && 'cursor-grab',
      )}
    >
      <span className="tabular-nums">{d.time(e.at)}</span> {e.title}
    </button>
  );

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-wrap items-end gap-3">
        <TabBar
          label={t('calendarView')}
          tabs={(['month', 'week', 'day'] as const).map((k) => ({ key: k, label: t(`view.${k}`) }))}
          value={view}
          onChange={setView}
        />
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="secondary"
            aria-label={t('previous')}
            onClick={() => {
              step(-1);
            }}
          >
            <ChevronLeft className="size-4 rtl:rotate-180" aria-hidden />
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setAnchor(today);
            }}
          >
            {t('today')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            aria-label={t('next')}
            onClick={() => {
              step(1);
            }}
          >
            <ChevronRight className="size-4 rtl:rotate-180" aria-hidden />
          </Button>
        </div>
        <p className="text-sm font-medium">{monthTitle}</p>
        <div className="ms-auto grid grid-cols-1 gap-2 sm:grid-cols-3">
          <Field label={t('platform')}>
            {(p) => (
              <Select
                {...p}
                value={platform}
                onChange={(e) => {
                  setPlatform(e.target.value);
                }}
              >
                <option value="">{t('any')}</option>
                {SOCIAL_PLATFORMS.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('brand')}>
            {(p) => (
              <Select
                {...p}
                value={brand}
                onChange={(e) => {
                  setBrand(e.target.value);
                }}
              >
                <option value="">{t('any')}</option>
                {options.brands.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('campaign')}>
            {(p) => (
              <Select
                {...p}
                value={campaign}
                onChange={(e) => {
                  setCampaign(e.target.value);
                }}
              >
                <option value="">{t('any')}</option>
                {options.campaigns.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      </Card>
      <p className="text-xs text-muted">{t('dragHint')}</p>
      <ProblemNote error={move.error} />
      <QueryState query={events}>
        {view === 'month' ? (
          <div className="overflow-x-auto">
            <div className="grid min-w-[44rem] grid-cols-7 gap-px rounded-lg border border-line bg-line">
              {[0, 1, 2, 3, 4, 5, 6].map((wd) => (
                <div key={wd} className="bg-surface2 px-2 py-1 text-xs font-medium text-muted">
                  {t(`weekday.${String(wd)}`)}
                </div>
              ))}
              {days.map((day) => (
                <div
                  key={day}
                  onDragOver={(ev) => {
                    ev.preventDefault();
                  }}
                  onDrop={(ev) => {
                    drop(ev, day);
                  }}
                  className={cn(
                    'flex min-h-24 flex-col gap-1 bg-surface p-1',
                    day.slice(0, 7) !== anchor.slice(0, 7) && 'opacity-50',
                  )}
                >
                  <span
                    className={cn('text-xs tabular-nums', day === today && 'font-bold text-link')}
                  >
                    {Number(day.slice(8))}
                  </span>
                  {(byDay.get(day) ?? []).slice(0, 4).map(chip)}
                  {(byDay.get(day)?.length ?? 0) > 4 ? (
                    <button
                      type="button"
                      className="text-start text-xs text-link"
                      onClick={() => {
                        setView('day');
                        setAnchor(day);
                      }}
                    >
                      {t('more', { n: (byDay.get(day)?.length ?? 0) - 4 })}
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <div
              className="grid min-w-[44rem] gap-px rounded-lg border border-line bg-line"
              style={{ gridTemplateColumns: `4rem repeat(${String(days.length)}, minmax(0, 1fr))` }}
            >
              <div className="bg-surface2" />
              {days.map((day) => (
                <div
                  key={day}
                  className={cn(
                    'bg-surface2 px-2 py-1 text-xs font-medium',
                    day === today && 'text-link',
                  )}
                >
                  {t(`weekday.${String(weekday(day))}`)} {Number(day.slice(8))}
                </div>
              ))}
              {HOURS.map((h) => (
                <HourRow
                  key={h}
                  hour={h}
                  days={days}
                  byDay={byDay}
                  zone={zone}
                  drop={drop}
                  chip={chip}
                />
              ))}
            </div>
          </div>
        )}
      </QueryState>
      {selected ? (
        <Card className="flex flex-col gap-1">
          <div className="flex items-start justify-between gap-2">
            <h3 className="font-semibold">{selected.title}</h3>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setSelected(null);
              }}
            >
              {t('close')}
            </Button>
          </div>
          <p className="text-sm">
            {d.dateTime(selected.at)} · {t(`event.${selected.kind}`)}
          </p>
          <p className="text-sm text-muted">{selected.platforms.join(', ')}</p>
          {selected.brand || selected.campaign ? (
            <p className="text-sm text-muted">
              {[selected.brand, selected.campaign].filter(Boolean).join(' · ')}
            </p>
          ) : null}
          {selected.movable ? (
            <MoveForm
              event={selected}
              zone={zone}
              busy={move.isPending}
              onMove={(at) => {
                move.mutate({ e: selected, at });
                setSelected(null);
              }}
            />
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}

function HourRow({
  hour,
  days,
  byDay,
  zone,
  drop,
  chip,
}: {
  hour: number;
  days: string[];
  byDay: Map<string, SocialCalendarEvent[]>;
  zone: string;
  drop: (ev: DragEvent, day: string, hour?: number) => void;
  chip: (e: SocialCalendarEvent) => ReactNode;
}) {
  return (
    <>
      <div className="bg-surface px-1 py-1 text-end text-xs text-muted tabular-nums">
        {String(hour).padStart(2, '0')}:00
      </div>
      {days.map((day) => (
        <div
          key={day}
          onDragOver={(ev) => {
            ev.preventDefault();
          }}
          onDrop={(ev) => {
            drop(ev, day, hour);
          }}
          className="flex min-h-9 flex-col gap-0.5 bg-surface p-0.5"
        >
          {(byDay.get(day) ?? [])
            .filter((e) => Number(isoToZonedInput(e.at, zone).slice(11, 13)) === hour)
            .map(chip)}
        </div>
      ))}
    </>
  );
}

/** Keyboard and touch alternative to dragging. */
function MoveForm({
  event,
  zone,
  busy,
  onMove,
}: {
  event: SocialCalendarEvent;
  zone: string;
  busy: boolean;
  onMove: (at: string) => void;
}) {
  const t = useTranslations('socialManage');
  const [local, setLocal] = useState(() => isoToZonedInput(event.at, zone));
  return (
    <div className="mt-2 flex flex-wrap items-end gap-2">
      <Field label={t('moveTo')}>
        {(p) => (
          <input
            {...p}
            type="datetime-local"
            value={local}
            onChange={(e) => {
              setLocal(e.target.value);
            }}
            className="h-10 rounded-lg border border-line bg-surface px-3 text-sm"
          />
        )}
      </Field>
      <Button
        busy={busy}
        onClick={() => {
          onMove(zonedInputToIso(local, zone));
        }}
      >
        {t('move')}
      </Button>
    </div>
  );
}
