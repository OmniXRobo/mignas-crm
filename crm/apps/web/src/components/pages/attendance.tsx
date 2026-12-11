'use client';

import {
  type AttendanceEventInput,
  type AttendancePerson,
  type AttendanceSettingsInput,
  type AttendanceSettingsView,
  GEOFENCE_RADIUS_MAX_M,
  GEOFENCE_RADIUS_MIN_M,
  geofenceCheck,
  type MyAttendanceView,
  type ShiftTrackView,
  type ShiftView,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Crosshair, LogIn, LogOut, MapPin, Route } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type ReactNode, useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { isoToZonedInput, useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { attendanceSource, currentPosition, GeoError, mapLink } from '../attendance/geo';
import { GeoMap, type MapMarker } from '../attendance/map';
import { LeavePanel, MonthlyReport, MyNotices } from '../attendance/monthly';
import { MY_ATTENDANCE_KEY, useMyAttendance } from '../attendance/tracker';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { Switch } from '../ui/switch';

type Tab = 'me' | 'team' | 'report' | 'monthly' | 'leave' | 'settings';

const SETTINGS_KEY = ['attendance', 'settings'] as const;

function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h)}h ${String(m).padStart(2, '0')}m`;
}

function useAttendanceSettings() {
  return useQuery({
    queryKey: SETTINGS_KEY,
    queryFn: () => api<AttendanceSettingsView>('/attendance/settings'),
  });
}

/** Attendance (ADR 0048): sign in and out with location, the team today, reports and settings. */
export function AttendancePage() {
  const t = useTranslations('attendance');
  const me = useMe();
  const canRead = me.can('attendance.read');
  const canManage = me.can('attendance.manage');
  const people = useQuery({
    queryKey: ['attendance', 'people'],
    queryFn: () => api<AttendancePerson[]>('/attendance/people'),
    enabled: canRead,
    refetchInterval: 60_000,
  });
  // Someone who sees only themselves has no team to look at.
  const hasTeam = canManage || (people.data?.length ?? 0) > 1;
  const tabs: Tab[] = [
    'me',
    ...(hasTeam ? (['team'] as const) : []),
    ...(canRead ? (['report', 'monthly'] as const) : []),
    ...(canManage ? (['leave', 'settings'] as const) : []),
  ];
  const [tab, setTab] = useState<Tab>('me');

  return (
    <Page title={t('title')} permission={['attendance.record', 'attendance.read']}>
      <p className="-mt-3 text-sm text-muted">{t('pageHelp')}</p>
      {tabs.length > 1 ? (
        <div role="tablist" className="flex w-fit flex-wrap rounded-lg border border-line p-0.5">
          {tabs.map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => {
                setTab(k);
              }}
              className={cn(
                'rounded-md px-3 py-1.5 text-sm',
                tab === k ? 'bg-surface2 font-medium' : 'text-muted hover:text-text',
              )}
            >
              {t(`tab_${k}`)}
            </button>
          ))}
        </div>
      ) : null}
      {tab === 'me' ? <MyAttendance /> : null}
      {tab === 'team' ? <TeamToday people={people} /> : null}
      {tab === 'report' ? <Report people={people.data ?? []} /> : null}
      {tab === 'monthly' ? <MonthlyReport people={people.data ?? []} /> : null}
      {tab === 'leave' ? <LeavePanel people={people.data ?? []} /> : null}
      {tab === 'settings' ? <SettingsForm /> : null}
    </Page>
  );
}

// ───────────── the person's own day ─────────────

function MyAttendance() {
  const t = useTranslations('attendance');
  const dates = useDates();
  const toast = useToast();
  const qc = useQueryClient();
  const me = useMyAttendance(true);
  const settings = useAttendanceSettings();
  const [geoError, setGeoError] = useState<string | null>(null);
  const [note, setNote] = useState('');

  const act = useMutation({
    mutationFn: async (kind: 'sign-in' | 'sign-out') => {
      setGeoError(null);
      let location: AttendanceEventInput['location'] = null;
      try {
        location = await currentPosition(20_000, me.data?.settings.geofence ? 0 : 30_000);
      } catch (e) {
        const reason = e instanceof GeoError ? e.reason : 'unavailable';
        setGeoError(t(`geo_${reason}`));
        if (me.data?.settings.requireLocation) throw e;
      }
      // The office range is checked on the server; this only explains it in the person's language.
      const fence = me.data?.settings.geofence;
      if (fence && location) {
        const r = geofenceCheck(fence.office, fence.radiusM, location);
        if (!r.inside) {
          const office = fence.officeName ?? t('theOffice');
          setGeoError(
            r.tooRough
              ? t('geoTooRough', { accuracy: location.accuracyM ?? 0 })
              : t(kind === 'sign-in' ? 'outsideRangeIn' : 'outsideRangeOut', {
                  distance:
                    r.distanceM >= 1000
                      ? t('distanceKm', { km: (r.distanceM / 1000).toFixed(1) })
                      : t('distanceM', { m: r.distanceM }),
                  radius: fence.radiusM,
                  office,
                }),
          );
          throw new GeoError('unavailable');
        }
      }
      return api<MyAttendanceView>(`/attendance/${kind}`, {
        method: 'POST',
        body: {
          location,
          note: note.trim() || null,
          source: attendanceSource(),
        } satisfies AttendanceEventInput,
      });
    },
    onSuccess: (data, kind) => {
      qc.setQueryData(MY_ATTENDANCE_KEY, data);
      void qc.invalidateQueries({ queryKey: ['attendance'] });
      setNote('');
      toast(kind === 'sign-in' ? t('signedInToast') : t('signedOutToast'), 'success');
    },
  });

  const consent = useMutation({
    mutationFn: (value: boolean) =>
      api<MyAttendanceView>('/attendance/tracking-consent', {
        method: 'PUT',
        body: { consent: value },
      }),
    onSuccess: (data) => {
      qc.setQueryData(MY_ATTENDANCE_KEY, data);
    },
  });

  if (me.isPending) return <Spinner label={t('loading')} />;
  if (me.error) return <ProblemNote error={me.error} />;
  const { open, recent } = me.data;
  const s = me.data.settings;
  const map = settings.data?.map;
  const todayMarkers = markersOf(recent.slice(0, 1), t);

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      <Card className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">{t('today')}</h2>
          {open ? <Badge tone="success">{t('statusIn')}</Badge> : <Badge>{t('statusOut')}</Badge>}
        </div>
        {open ? (
          <p className="text-sm">
            {t('signedInSince', {
              time: dates.time(open.signInAt),
              duration: duration(open.minutes),
            })}
          </p>
        ) : (
          <p className="text-sm text-muted">{t('notSignedIn')}</p>
        )}
        <Field label={t('note')} hint={t('noteHint')}>
          {(p) => (
            <Input
              {...p}
              value={note}
              maxLength={300}
              onChange={(e) => {
                setNote(e.target.value);
              }}
              dir="auto"
            />
          )}
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          {open ? (
            <Button
              variant="danger"
              busy={act.isPending}
              onClick={() => {
                act.mutate('sign-out');
              }}
            >
              <LogOut className="size-4 rtl:-scale-x-100" aria-hidden />
              {t('signOut')}
            </Button>
          ) : (
            <Button
              busy={act.isPending}
              onClick={() => {
                act.mutate('sign-in');
              }}
            >
              <LogIn className="size-4 rtl:-scale-x-100" aria-hidden />
              {t('signIn')}
            </Button>
          )}
          <span className="text-xs text-muted">
            {s.requireLocation ? t('locationRequired') : t('locationOptional')}
          </span>
        </div>
        {s.geofence ? (
          <p className="flex items-center gap-1.5 text-sm text-muted">
            <MapPin className="size-4 shrink-0" aria-hidden />
            {t('rangeRule', {
              radius: s.geofence.radiusM,
              office: s.geofence.officeName ?? t('theOffice'),
            })}
          </p>
        ) : null}
        <p className="text-xs text-muted">
          {t('hoursRule', { start: s.workStart, end: s.workEnd, grace: s.graceMinutes })}
        </p>
        {geoError ? (
          <p role="alert" className="text-sm text-danger">
            {geoError}
          </p>
        ) : null}
        {act.error && !(act.error instanceof GeoError) ? <ProblemNote error={act.error} /> : null}
      </Card>

      {s.trackingEnabled ? (
        <Card className="flex flex-col gap-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">{t('trackingTitle')}</h2>
              <p className="mt-1 text-sm text-muted">
                {t('trackingExplain', { minutes: Math.round(s.trackingIntervalSec / 60) })}
              </p>
            </div>
            <Switch
              checked={Boolean(me.data.consentAt)}
              disabled={consent.isPending}
              onCheckedChange={(v) => {
                consent.mutate(v);
              }}
              label={t('trackingConsent')}
            />
          </div>
          <ul className="list-disc ps-5 text-sm text-muted">
            <li>{t('trackingWhen')}</li>
            <li>{t('trackingWho')}</li>
            <li>{t('trackingLimits')}</li>
          </ul>
          <p className="text-sm">
            {me.data.consentAt
              ? t('consentGiven', { date: dates.dateTime(me.data.consentAt) })
              : t('consentNotGiven')}
          </p>
          <ProblemNote error={consent.error} />
        </Card>
      ) : null}

      <MyNotices me={me.data} />

      {map && (todayMarkers.length || s.geofence) ? (
        <div className="lg:col-span-2">
          <GeoMap
            circle={s.geofence ? { ...s.geofence.office, radiusM: s.geofence.radiusM } : null}
            markers={todayMarkers}
            tileUrl={map.tileUrl}
            attribution={map.attribution}
            label={t('mapMine')}
          />
        </div>
      ) : null}

      <section className="flex flex-col gap-2 lg:col-span-2" aria-label={t('recent')}>
        <h2 className="font-semibold">{t('recent')}</h2>
        {recent.length ? (
          <ShiftTable shifts={recent} showPerson={false} />
        ) : (
          <p className="text-sm text-muted">{t('recentEmpty')}</p>
        )}
      </section>
    </div>
  );
}

function markersOf(
  shifts: readonly ShiftView[],
  t: ReturnType<typeof useTranslations<'attendance'>>,
): MapMarker[] {
  return shifts.flatMap((s) => [
    ...(s.signIn
      ? [
          {
            id: `${s.id}-in`,
            ...s.signIn,
            tone: 'in' as const,
            glyph: t('glyphIn'),
            title: t('pinIn', { name: s.user.name }),
          },
        ]
      : []),
    ...(s.signOut
      ? [
          {
            id: `${s.id}-out`,
            ...s.signOut,
            tone: 'out' as const,
            glyph: t('glyphOut'),
            title: t('pinOut', { name: s.user.name }),
          },
        ]
      : []),
  ]);
}

// ───────────── the team today ─────────────

function TeamToday({ people }: { people: ReturnType<typeof useQuery<AttendancePerson[]>> }) {
  const t = useTranslations('attendance');
  const dates = useDates();
  const settings = useAttendanceSettings();
  if (people.isPending) return <Spinner label={t('loading')} />;
  if (people.error) return <ProblemNote error={people.error} />;
  const list = people.data;
  const inNow = list.filter((p) => p.signedIn);
  const map = settings.data?.map;
  const markers: MapMarker[] = inNow.flatMap((p) =>
    p.last
      ? [
          {
            id: p.id,
            latitude: p.last.latitude,
            longitude: p.last.longitude,
            tone: 'live' as const,
            glyph: initials(p.name),
            title: t('lastSeen', { name: p.name, time: dates.time(p.last.at) }),
          },
        ]
      : [],
  );
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">{t('inNow', { count: inNow.length, total: list.length })}</p>
      {map ? (
        <GeoMap
          markers={markers}
          tileUrl={map.tileUrl}
          attribution={map.attribution}
          label={t('mapTeam')}
        />
      ) : null}
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {list.map((p) => (
          <li key={p.id}>
            <Card className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="truncate font-medium">{p.name}</p>
                <p className="text-xs text-muted">
                  {p.last
                    ? t('lastSeenAt', { time: dates.relative(p.last.at) })
                    : p.signedIn
                      ? t('noLocation')
                      : t('statusOut')}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {p.last ? (
                  <a
                    href={mapLink(p.last)}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="text-link"
                    aria-label={t('openMap', { name: p.name })}
                  >
                    <MapPin className="size-4" aria-hidden />
                  </a>
                ) : null}
                {p.signedIn ? (
                  <Badge tone="success">{t('statusIn')}</Badge>
                ) : (
                  <Badge>{t('statusOut')}</Badge>
                )}
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '•';
}

// ───────────── report ─────────────

function Report({ people }: { people: AttendancePerson[] }) {
  const t = useTranslations('attendance');
  const dates = useDates();
  const today = isoToZonedInput(new Date().toISOString(), dates.timeZone).slice(0, 10);
  const weekAgo = isoToZonedInput(
    new Date(Date.now() - 6 * 86_400_000).toISOString(),
    dates.timeZone,
  ).slice(0, 10);
  const [from, setFrom] = useState(weekAgo);
  const [to, setTo] = useState(today);
  const [userId, setUserId] = useState('');
  const params = new URLSearchParams({ from, to, tz: dates.timeZone });
  if (userId) params.set('userId', userId);
  const list = useQuery({
    queryKey: ['attendance', 'shifts', from, to, userId, dates.timeZone],
    queryFn: () => api<ShiftView[]>(`/attendance/shifts?${params.toString()}`),
    enabled: Boolean(from && to),
  });
  const totals = new Map<string, { name: string; minutes: number; days: Set<string> }>();
  for (const s of list.data ?? []) {
    const row = totals.get(s.user.id) ?? { name: s.user.name, minutes: 0, days: new Set() };
    row.minutes += s.minutes;
    row.days.add(dates.dayKey(s.signInAt));
    totals.set(s.user.id, row);
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t('from')}>
          {(p) => (
            <Input
              {...p}
              type="date"
              value={from}
              max={to}
              onChange={(e) => {
                setFrom(e.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('to')}>
          {(p) => (
            <Input
              {...p}
              type="date"
              value={to}
              min={from}
              onChange={(e) => {
                setTo(e.target.value);
              }}
            />
          )}
        </Field>
        {people.length > 1 ? (
          <Field label={t('person')}>
            {(p) => (
              <Select
                {...p}
                value={userId}
                onChange={(e) => {
                  setUserId(e.target.value);
                }}
              >
                <option value="">{t('everyone')}</option>
                {people.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
      </div>
      {list.isPending ? (
        <Spinner label={t('loading')} />
      ) : list.error ? (
        <ProblemNote error={list.error} />
      ) : list.data.length === 0 ? (
        <p className="text-sm text-muted">{t('reportEmpty')}</p>
      ) : (
        <>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {[...totals.entries()].map(([id, r]) => (
              <li key={id}>
                <Card className="p-3">
                  <p className="font-medium">{r.name}</p>
                  <p className="text-sm text-muted">
                    {t('totals', { days: r.days.size, hours: duration(r.minutes) })}
                  </p>
                </Card>
              </li>
            ))}
          </ul>
          <ShiftTable shifts={list.data} showPerson />
        </>
      )}
    </div>
  );
}

function Place({ at, p }: { at: string | null; p: ShiftView['signIn'] }) {
  const t = useTranslations('attendance');
  const dates = useDates();
  if (!at) return <span className="text-muted">{t('stillIn')}</span>;
  return (
    <span className="flex flex-col">
      <span>{dates.time(at)}</span>
      {p ? (
        <a
          href={mapLink(p)}
          target="_blank"
          rel="noreferrer noopener"
          className="text-xs text-link"
          dir="ltr"
        >
          {p.latitude.toFixed(5)}, {p.longitude.toFixed(5)}
          {p.accuracyM != null ? ` ±${String(p.accuracyM)} m` : ''}
        </a>
      ) : (
        <span className="text-xs text-muted">{t('noLocation')}</span>
      )}
    </span>
  );
}

function ShiftTable({ shifts, showPerson }: { shifts: ShiftView[]; showPerson: boolean }) {
  const t = useTranslations('attendance');
  const dates = useDates();
  const [route, setRoute] = useState<ShiftView | null>(null);
  const [closing, setClosing] = useState<ShiftView | null>(null);
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full min-w-[640px] text-sm">
        <thead className="bg-surface2 text-start text-xs text-muted">
          <tr>
            {showPerson ? <th className="p-2 text-start font-medium">{t('person')}</th> : null}
            <th className="p-2 text-start font-medium">{t('day')}</th>
            <th className="p-2 text-start font-medium">{t('signInCol')}</th>
            <th className="p-2 text-start font-medium">{t('signOutCol')}</th>
            <th className="p-2 text-start font-medium">{t('hours')}</th>
            <th className="p-2 text-start font-medium">
              <span className="sr-only">{t('actions')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {shifts.map((s) => (
            <tr key={s.id} className="border-t border-line align-top">
              {showPerson ? <td className="p-2 font-medium">{s.user.name}</td> : null}
              <td className="p-2">{dates.day(s.signInAt)}</td>
              <td className="p-2">
                <Place at={s.signInAt} p={s.signIn} />
                {s.lateMinutes !== null ? (
                  <span className="mt-1 block">
                    <Badge tone="warning">{t('statusLateBy', { minutes: s.lateMinutes })}</Badge>
                  </span>
                ) : null}
              </td>
              <td className="p-2">
                <Place at={s.signOutAt} p={s.signOut} />
                {s.endKind && s.endKind !== 'self' ? (
                  <span className="mt-1 block">
                    <Badge tone="warning">
                      {s.endKind === 'auto'
                        ? t('endAuto')
                        : t('endManager', { name: s.closedBy?.name ?? '' })}
                    </Badge>
                  </span>
                ) : null}
              </td>
              <td className="p-2 tabular-nums">{duration(s.minutes)}</td>
              <td className="p-2">
                <div className="flex flex-wrap justify-end gap-2">
                  {s.can.track && (s.signIn || s.signOut || s.points) ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setRoute(s);
                      }}
                    >
                      <Route className="size-4" aria-hidden />
                      {s.points ? t('routeN', { count: s.points }) : t('map')}
                    </Button>
                  ) : null}
                  {s.can.close ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setClosing(s);
                      }}
                    >
                      {t('close')}
                    </Button>
                  ) : null}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {route ? (
        <RouteDialog
          shift={route}
          onClose={() => {
            setRoute(null);
          }}
        />
      ) : null}
      {closing ? (
        <CloseDialog
          shift={closing}
          onClose={() => {
            setClosing(null);
          }}
        />
      ) : null}
    </div>
  );
}

function RouteDialog({ shift, onClose }: { shift: ShiftView; onClose: () => void }) {
  const t = useTranslations('attendance');
  const dates = useDates();
  const settings = useAttendanceSettings();
  const track = useQuery({
    queryKey: ['attendance', 'track', shift.id],
    queryFn: () => api<ShiftTrackView>(`/attendance/shifts/${shift.id}/track`),
  });
  const map = settings.data?.map;
  const last = track.data?.points.at(-1);
  const markers = [
    ...markersOf([shift], t),
    ...(last && !shift.signOutAt
      ? [
          {
            id: 'last',
            latitude: last.latitude,
            longitude: last.longitude,
            tone: 'live' as const,
            glyph: initials(shift.user.name),
            title: t('lastSeen', { name: shift.user.name, time: dates.time(last.at) }),
          },
        ]
      : []),
  ];
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('routeTitle', { name: shift.user.name })}
      description={dates.day(shift.signInAt)}
    >
      {track.isPending || !map ? (
        <Spinner label={t('loading')} />
      ) : track.error ? (
        <ProblemNote error={track.error} />
      ) : (
        <div className="flex flex-col gap-3">
          <GeoMap
            markers={markers}
            route={track.data.points}
            tileUrl={map.tileUrl}
            attribution={map.attribution}
            label={t('routeTitle', { name: shift.user.name })}
          />
          <p className="text-sm">
            {t('routeSummary', {
              count: track.data.points.length,
              km: (track.data.distanceM / 1000).toFixed(1),
            })}
          </p>
          <p className="flex flex-wrap gap-3 text-xs text-muted">
            <Legend color="var(--fd-success)" text={t('legendIn')} />
            <Legend color="var(--fd-danger)" text={t('legendOut')} />
            <Legend color="var(--fd-primary)" text={t('legendRoute')} />
          </p>
        </div>
      )}
    </Dialog>
  );
}

function Legend({ color, text }: { color: string; text: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="size-2.5 rounded-full" style={{ background: color }} aria-hidden />
      {text}
    </span>
  );
}

function CloseDialog({ shift, onClose }: { shift: ShiftView; onClose: () => void }) {
  const t = useTranslations('attendance');
  const qc = useQueryClient();
  const toast = useToast();
  const [note, setNote] = useState('');
  const close = useMutation({
    mutationFn: () =>
      api<ShiftView>(`/attendance/shifts/${shift.id}/close`, {
        method: 'POST',
        body: { note: note.trim() || null },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['attendance'] });
      toast(t('closedToast'), 'success');
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('closeTitle', { name: shift.user.name })}
      description={t('closeHelp')}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          close.mutate();
        }}
      >
        <Field label={t('note')}>
          {(p) => (
            <Input
              {...p}
              value={note}
              maxLength={300}
              onChange={(e) => {
                setNote(e.target.value);
              }}
              dir="auto"
            />
          )}
        </Field>
        <ProblemNote error={close.error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button type="submit" busy={close.isPending}>
            {t('close')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// ───────────── settings ─────────────

function SettingsForm() {
  const t = useTranslations('attendance');
  const toast = useToast();
  const qc = useQueryClient();
  const current = useAttendanceSettings();
  const [form, setForm] = useState<AttendanceSettingsInput | null>(null);
  useEffect(() => {
    if (current.data) {
      const { map: _map, canManage: _can, ...rest } = current.data;
      setForm(rest);
    }
  }, [current.data]);
  const save = useMutation({
    mutationFn: (body: AttendanceSettingsInput) =>
      api<AttendanceSettingsView>('/attendance/settings', { method: 'PUT', body }),
    onSuccess: (data) => {
      qc.setQueryData(SETTINGS_KEY, data);
      void qc.invalidateQueries({ queryKey: MY_ATTENDANCE_KEY });
      toast(t('settingsSaved'), 'success');
    },
  });
  if (current.isPending || !form) return <Spinner label={t('loading')} />;
  if (current.error) return <ProblemNote error={current.error} />;
  const errors = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const set = <K extends keyof AttendanceSettingsInput>(k: K, v: AttendanceSettingsInput[K]) => {
    setForm((f) => (f ? { ...f, [k]: v } : f));
  };
  const num = (
    k:
      | 'trackingIntervalSec'
      | 'autoSignOutHours'
      | 'retentionDays'
      | 'geofenceRadiusM'
      | 'graceMinutes',
    v: string,
  ) => {
    set(k, Number(v));
  };
  return (
    <Card>
      <form
        className="flex max-w-xl flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(form);
        }}
      >
        <Toggle
          label={t('setRequireLocation')}
          help={t('setRequireLocationHelp')}
          checked={form.requireLocation}
          onChange={(v) => {
            set('requireLocation', v);
          }}
        />
        <Toggle
          label={t('setTracking')}
          help={t('setTrackingHelp')}
          checked={form.trackingEnabled}
          onChange={(v) => {
            set('trackingEnabled', v);
          }}
        />
        <Field
          label={t('setInterval')}
          hint={t('setIntervalHint')}
          error={errors.trackingIntervalSec}
        >
          {(p) => (
            <Select
              {...p}
              value={String(form.trackingIntervalSec)}
              onChange={(e) => {
                num('trackingIntervalSec', e.target.value);
              }}
            >
              {[60, 120, 300, 600, 900, 1800, 3600].map((s) => (
                <option key={s} value={s}>
                  {t('everyMinutes', { minutes: s / 60 })}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label={t('setAutoSignOut')}
          hint={t('setAutoSignOutHint')}
          error={errors.autoSignOutHours}
        >
          {(p) => (
            <Input
              {...p}
              type="number"
              min={1}
              max={24}
              value={form.autoSignOutHours}
              onChange={(e) => {
                num('autoSignOutHours', e.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('setRetention')} hint={t('setRetentionHint')} error={errors.retentionDays}>
          {(p) => (
            <Input
              {...p}
              type="number"
              min={7}
              max={730}
              value={form.retentionDays}
              onChange={(e) => {
                num('retentionDays', e.target.value);
              }}
            />
          )}
        </Field>
        <OfficeRange form={form} set={set} num={num} errors={errors} map={current.data.map} />
        <WorkHours form={form} set={set} num={num} errors={errors} />
        <Field label={t('setTiles')} hint={t('setTilesHint')} error={errors.mapTileUrl}>
          {(p) => (
            <Input
              {...p}
              value={form.mapTileUrl ?? ''}
              placeholder="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
              onChange={(e) => {
                set('mapTileUrl', e.target.value.trim() || null);
              }}
              dir="ltr"
            />
          )}
        </Field>
        <Field label={t('setAttribution')} error={errors.mapAttribution}>
          {(p) => (
            <Input
              {...p}
              value={form.mapAttribution ?? ''}
              maxLength={200}
              onChange={(e) => {
                set('mapAttribution', e.target.value.trim() || null);
              }}
              dir="ltr"
            />
          )}
        </Field>
        {Object.keys(errors).length ? null : <ProblemNote error={save.error} />}
        <div>
          <Button type="submit" busy={save.isPending}>
            {t('save')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function Toggle({
  label,
  help,
  checked,
  onChange,
}: {
  label: string;
  help: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <p className="text-sm font-medium">{label}</p>
        <p className="text-sm text-muted">{help}</p>
      </div>
      <Switch checked={checked} onCheckedChange={onChange} label={label} />
    </div>
  );
}

type SetFn = <K extends keyof AttendanceSettingsInput>(k: K, v: AttendanceSettingsInput[K]) => void;
type NumFn = (k: 'geofenceRadiusM' | 'graceMinutes', v: string) => void;

/** Office range (ADR 0049): where sign-in and sign-out are allowed. Click the map to move it. */
function OfficeRange({
  form,
  set,
  num,
  errors,
  map,
}: {
  form: AttendanceSettingsInput;
  set: SetFn;
  num: NumFn;
  errors: Record<string, string>;
  map: AttendanceSettingsView['map'];
}) {
  const t = useTranslations('attendance');
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const coord = (k: 'latitude' | 'longitude', v: string) => {
    const n = Number(v);
    if (v.trim() === '' || Number.isNaN(n)) return;
    set('office', {
      latitude: form.office?.latitude ?? 0,
      longitude: form.office?.longitude ?? 0,
      [k]: n,
    });
  };
  const round = (n: number) => Math.round(n * 1e6) / 1e6;
  return (
    <fieldset className="flex flex-col gap-4 rounded-xl border border-line p-4">
      <legend className="px-1 text-sm font-semibold">{t('rangeTitle')}</legend>
      <Toggle
        label={t('setGeofence')}
        help={t('setGeofenceHelp')}
        checked={form.geofenceEnabled}
        onChange={(v) => {
          set('geofenceEnabled', v);
        }}
      />
      <Field label={t('setOfficeName')} error={errors.officeName}>
        {(p) => (
          <Input
            {...p}
            maxLength={120}
            value={form.officeName ?? ''}
            placeholder={t('theOffice')}
            onChange={(e) => {
              set('officeName', e.target.value || null);
            }}
            dir="auto"
          />
        )}
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('setLatitude')} error={errors.office ?? errors['office.latitude']}>
          {(p) => (
            <Input
              {...p}
              type="number"
              step="0.000001"
              min={-90}
              max={90}
              value={form.office?.latitude ?? ''}
              onChange={(e) => {
                coord('latitude', e.target.value);
              }}
              dir="ltr"
            />
          )}
        </Field>
        <Field label={t('setLongitude')} error={errors['office.longitude']}>
          {(p) => (
            <Input
              {...p}
              type="number"
              step="0.000001"
              min={-180}
              max={180}
              value={form.office?.longitude ?? ''}
              onChange={(e) => {
                coord('longitude', e.target.value);
              }}
              dir="ltr"
            />
          )}
        </Field>
        <Field label={t('setRadius')} error={errors.geofenceRadiusM}>
          {(p) => (
            <Input
              {...p}
              type="number"
              min={GEOFENCE_RADIUS_MIN_M}
              max={GEOFENCE_RADIUS_MAX_M}
              value={form.geofenceRadiusM}
              onChange={(e) => {
                num('geofenceRadiusM', e.target.value);
              }}
            />
          )}
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="secondary"
          busy={locating}
          onClick={() => {
            setLocating(true);
            setGeoError(null);
            currentPosition()
              .then((p) => {
                set('office', { latitude: round(p.latitude), longitude: round(p.longitude) });
              })
              .catch((e: unknown) => {
                setGeoError(t(`geo_${e instanceof GeoError ? e.reason : 'unavailable'}`));
              })
              .finally(() => {
                setLocating(false);
              });
          }}
        >
          <Crosshair className="size-4" aria-hidden />
          {t('useMyLocation')}
        </Button>
        <span className="text-xs text-muted">{t('rangeMapHelp')}</span>
      </div>
      {geoError ? (
        <p role="alert" className="text-sm text-danger">
          {geoError}
        </p>
      ) : null}
      {form.office ? (
        <GeoMap
          markers={[]}
          circle={{ ...form.office, radiusM: form.geofenceRadiusM }}
          onPick={(p) => {
            set('office', { latitude: round(p.latitude), longitude: round(p.longitude) });
          }}
          tileUrl={map.tileUrl}
          attribution={map.attribution}
          label={t('rangeMap')}
        />
      ) : (
        <p className="text-sm text-muted">{t('rangeNoOffice')}</p>
      )}
    </fieldset>
  );
}

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

/** Working hours and days (ADR 0049): who is late, and which days count as absent. */
function WorkHours({
  form,
  set,
  num,
  errors,
}: {
  form: AttendanceSettingsInput;
  set: SetFn;
  num: NumFn;
  errors: Record<string, string>;
}) {
  const t = useTranslations('attendance');
  return (
    <fieldset className="flex flex-col gap-4 rounded-xl border border-line p-4">
      <legend className="px-1 text-sm font-semibold">{t('hoursTitle')}</legend>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={t('setWorkStart')} error={errors.workStart}>
          {(p) => (
            <Input
              {...p}
              type="time"
              required
              value={form.workStart}
              onChange={(e) => {
                set('workStart', e.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('setWorkEnd')} error={errors.workEnd}>
          {(p) => (
            <Input
              {...p}
              type="time"
              required
              value={form.workEnd}
              onChange={(e) => {
                set('workEnd', e.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('setGrace')} error={errors.graceMinutes}>
          {(p) => (
            <Input
              {...p}
              type="number"
              min={0}
              max={240}
              value={form.graceMinutes}
              onChange={(e) => {
                num('graceMinutes', e.target.value);
              }}
            />
          )}
        </Field>
      </div>
      <p className="-mt-2 text-xs text-muted">{t('setHoursHint')}</p>
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">{t('setWorkDays')}</span>
        <div className="flex flex-wrap gap-2">
          {WEEKDAYS.map((d) => {
            const on = form.workDays.includes(d);
            return (
              <label
                key={d}
                className={cn(
                  'flex cursor-pointer items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-sm',
                  on && 'bg-surface2 font-medium',
                )}
              >
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => {
                    set(
                      'workDays',
                      on ? form.workDays.filter((x) => x !== d) : [...form.workDays, d].sort(),
                    );
                  }}
                />
                {t(`weekday_${String(d)}`)}
              </label>
            );
          })}
        </div>
        {errors.workDays ? <p className="text-sm text-danger">{errors.workDays}</p> : null}
      </div>
      <Field label={t('setCountFrom')} hint={t('setCountFromHint')} error={errors.countFrom}>
        {(p) => (
          <Input
            {...p}
            type="date"
            className="w-fit"
            value={form.countFrom ?? ''}
            onChange={(e) => {
              set('countFrom', e.target.value || null);
            }}
          />
        )}
      </Field>
      <Toggle
        label={t('setNotify')}
        help={t('setNotifyHelp')}
        checked={form.notifyStaff}
        onChange={(v) => {
          set('notifyStaff', v);
        }}
      />
    </fieldset>
  );
}
