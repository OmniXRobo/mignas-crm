'use client';

import { useFormatter, useNow } from 'next-intl';
import { useContext } from 'react';
import { MeContext } from './me';

/** Dates in the user's language and chosen time zone (Asia/Dubai by default). */
export function useDates() {
  const f = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const timeZone = useContext(MeContext)?.preferences.timezone ?? 'Asia/Dubai';
  return {
    timeZone,
    dateTime: (iso: string) =>
      f.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short', timeZone }),
    day: (iso: string) =>
      f.dateTime(new Date(iso), { weekday: 'long', day: 'numeric', month: 'long', timeZone }),
    time: (iso: string) => f.dateTime(new Date(iso), { timeStyle: 'short', timeZone }),
    relative: (iso: string) => f.relativeTime(new Date(iso), now),
    /** Calendar day key (YYYY-MM-DD) in the user's time zone, for grouping. */
    dayKey: (iso: string) => isoToZonedInput(iso, timeZone).slice(0, 10),
  };
}

function offsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return (
    Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - instant
  );
}

/** A `datetime-local` value ("2026-09-30T14:00") read as wall time in `timeZone` → ISO instant. */
export function zonedInputToIso(local: string, timeZone: string): string {
  const [date = '', time = '00:00'] = local.split('T');
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  const [h = 0, min = 0] = time.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, h, min);
  let instant = wall - offsetMs(wall, timeZone);
  // One more pass settles daylight-saving edges (Dubai has none, other zones may).
  instant = wall - offsetMs(instant, timeZone);
  return new Date(instant).toISOString();
}

/** ISO instant → `datetime-local` value in `timeZone`. */
export function isoToZonedInput(iso: string, timeZone: string): string {
  const t = new Date(iso).getTime();
  return new Date(t + offsetMs(t, timeZone)).toISOString().slice(0, 16);
}
