'use client';

import {
  APPOINTMENT_KINDS,
  type AppointmentKind,
  type AppointmentPerson,
  type AppointmentView,
  LINK_KINDS,
  type MeetingLinkView,
  type MeetingProvidersView,
  type ReminderState,
  timeZoneForPhone,
} from '@flydesk/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  BellRing,
  CalendarClock,
  MapPin,
  MessageCircle,
  Phone,
  Plus,
  Sparkles,
  UserRound,
  Video,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { isoToZonedInput, zonedInputToIso } from '@/lib/format';
import { useMe } from '@/lib/me';
import { useRefreshInbox } from '../inbox/hooks';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

const KIND_ICON: Record<AppointmentKind, typeof Phone> = {
  phone: Phone,
  whatsapp_voice: Phone,
  whatsapp_video: Video,
  zoom: Video,
  google_meet: Video,
  in_person: MapPin,
};

/** Every IANA zone the browser knows, for the client's time zone. */
function zoneList(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return ['Asia/Dubai', 'Asia/Kolkata', 'Asia/Karachi', 'Europe/London', 'UTC'];
  }
}

/** "Fri 5 Dec, 10:00 GMT+5:30" in a zone. */
function at(iso: string, timeZone: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
    timeZoneName: 'short',
  }).format(new Date(iso));
}

/** The city part of a zone, e.g. "Kolkata". */
const city = (zone: string) => (zone.split('/').pop() ?? zone).replace(/_/g, ' ');

/** The time for the client and for the viewer, side by side. */
export function BothTimes({ a }: { a: Pick<AppointmentView, 'startsAt' | 'customerTimeZone'> }) {
  const t = useTranslations('appointments');
  const me = useMe();
  const locale = me.preferences.locale === 'ar' ? 'ar' : 'en-GB';
  const mine = me.preferences.timezone;
  return (
    <span className="flex flex-col text-sm">
      <span>
        <span className="text-muted">{t('theirTime', { city: city(a.customerTimeZone) })}: </span>
        <span dir="ltr">{at(a.startsAt, a.customerTimeZone, locale)}</span>
      </span>
      {mine !== a.customerTimeZone ? (
        <span>
          <span className="text-muted">{t('ourTime', { city: city(mine) })}: </span>
          <span dir="ltr">{at(a.startsAt, mine, locale)}</span>
        </span>
      ) : null}
    </span>
  );
}

function ReminderBadge({
  label,
  state,
  error,
}: {
  label: string;
  state: ReminderState;
  error: string | null;
}) {
  const t = useTranslations('appointments');
  if (state === 'off') return null;
  return (
    <span title={error ?? undefined}>
      <Badge tone={state === 'sent' ? 'success' : state === 'failed' ? 'danger' : 'neutral'}>
        {label}: {t(`reminder_${state}`)}
      </Badge>
    </span>
  );
}

/** One appointment: kind, both times, people, link or place, reminder states. */
export function AppointmentCard({
  a,
  showClient,
  onEdit,
}: {
  a: AppointmentView;
  showClient?: boolean;
  onEdit?: () => void;
}) {
  const t = useTranslations('appointments');
  const ti = useTranslations('inbox');
  const Icon = KIND_ICON[a.kind];
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-3">
      <div className="flex items-start justify-between gap-2">
        <span className="flex items-center gap-2 font-medium">
          <Icon className="size-4 text-muted" aria-hidden />
          {t(`kind_${a.kind}`)}
          {showClient ? (
            <span className="text-muted" dir="auto">
              · {a.contact.name}
            </span>
          ) : null}
        </span>
        {a.status !== 'scheduled' ? (
          <Badge tone={a.status === 'done' ? 'success' : 'neutral'}>
            {t(`status_${a.status}`)}
          </Badge>
        ) : null}
      </div>
      <BothTimes a={a} />
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <span className="flex items-center gap-1">
          <UserRound className="size-3.5" aria-hidden />
          {a.owner?.name ?? ti('management')}
        </span>
        {a.manager ? <span>{t('withManager', { name: a.manager.name })}</span> : null}
      </p>
      {a.joinUrl ? (
        <a
          href={a.joinUrl}
          target="_blank"
          rel="noreferrer noopener"
          className="truncate text-sm text-link hover:underline"
          dir="ltr"
        >
          {a.joinUrl}
        </a>
      ) : null}
      {a.place ? (
        <p className="text-sm" dir="auto">
          {a.place}
        </p>
      ) : null}
      {a.note ? (
        <p className="text-sm text-muted" dir="auto">
          {a.note}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-1.5">
        <ReminderBadge label={t('clientReminder')} {...a.customerReminder} />
        {a.manager ? <ReminderBadge label={t('managerMessage')} {...a.managerMessage} /> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {showClient ? (
          <Link
            href={`/inbox?c=${a.conversationId}`}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-sm text-link hover:bg-surface2"
          >
            <MessageCircle className="size-4" aria-hidden />
            {t('openChat')}
          </Link>
        ) : null}
        {a.can.edit && onEdit ? (
          <Button size="sm" variant="ghost" onClick={onEdit}>
            {t('change')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** The chat's upcoming appointments in the contact panel, with "Set a reminder". */
export function ChatAppointments({
  conversationId,
  phone,
  canBook,
}: {
  conversationId: string;
  phone: string | null;
  canBook: boolean;
}) {
  const t = useTranslations('appointments');
  const list = useQuery({
    queryKey: ['inbox', 'appointments', { conversationId }],
    queryFn: () =>
      api<AppointmentView[]>(`/appointments?when=upcoming&conversationId=${conversationId}`),
  });
  const [editing, setEditing] = useState<AppointmentView | 'new' | null>(null);
  return (
    <section aria-labelledby="appt-h" className="flex flex-col gap-2 border-b border-line p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 id="appt-h" className="flex items-center gap-2 font-semibold">
          <CalendarClock className="size-4 text-muted" aria-hidden />
          {t('title')}
        </h3>
        {canBook ? (
          <button
            type="button"
            onClick={() => {
              setEditing('new');
            }}
            className="flex items-center gap-1 rounded px-2 py-1 text-sm text-link hover:bg-surface2"
          >
            <Plus className="size-4" aria-hidden />
            {t('book')}
          </button>
        ) : null}
      </div>
      {list.isPending ? (
        <Spinner label={t('loading')} />
      ) : list.error ? (
        <ProblemNote error={list.error} />
      ) : list.data.length === 0 ? (
        <p className="text-sm text-muted">{t('noneForChat')}</p>
      ) : (
        list.data.map((a) => (
          <AppointmentCard
            key={a.id}
            a={a}
            onEdit={() => {
              setEditing(a);
            }}
          />
        ))
      )}
      {editing ? (
        <AppointmentDialog
          conversationId={conversationId}
          phone={phone}
          existing={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
        />
      ) : null}
    </section>
  );
}

/** Book or change an appointment. The time is typed in the client's zone or the viewer's. */
export function AppointmentDialog({
  conversationId,
  phone,
  existing,
  onClose,
}: {
  conversationId: string;
  phone: string | null;
  existing: AppointmentView | null;
  onClose: () => void;
}) {
  const t = useTranslations('appointments');
  const tc = useTranslations('common');
  const me = useMe();
  const toast = useToast();
  const refresh = useRefreshInbox();
  const zones = useMemo(zoneList, []);
  const mine = me.preferences.timezone;
  const [zone, setZone] = useState(existing?.customerTimeZone ?? timeZoneForPhone(phone) ?? mine);
  const [typedIn, setTypedIn] = useState<'client' | 'mine'>('client');
  const inZone = typedIn === 'client' ? zone : mine;
  const [local, setLocal] = useState(() =>
    existing
      ? isoToZonedInput(existing.startsAt, existing.customerTimeZone)
      : isoToZonedInput(new Date(Date.now() + 24 * 60 * 60_000).toISOString(), zone).slice(0, 11) +
        '10:00',
  );
  const [kind, setKind] = useState<AppointmentKind>(existing?.kind ?? 'phone');
  const [duration, setDuration] = useState(existing?.durationMin ?? 30);
  const [joinUrl, setJoinUrl] = useState(existing?.joinUrl ?? '');
  const [place, setPlace] = useState(existing?.place ?? '');
  const [note, setNote] = useState(existing?.note ?? '');
  const [managerId, setManagerId] = useState(existing?.manager?.id ?? '');
  const [remind, setRemind] = useState(existing?.remindCustomer ?? true);
  const people = useQuery({
    queryKey: ['inbox', 'appointment-people'],
    queryFn: () => api<AppointmentPerson[]>('/appointments/people'),
    staleTime: 60_000,
  });
  const startsAt = local ? zonedInputToIso(local, inZone) : '';
  const switchTyped = (next: 'client' | 'mine') => {
    if (local)
      setLocal(isoToZonedInput(zonedInputToIso(local, inZone), next === 'client' ? zone : mine));
    setTypedIn(next);
  };
  const body = {
    startsAt,
    durationMin: duration,
    customerTimeZone: zone,
    kind,
    joinUrl: LINK_KINDS.includes(kind) && joinUrl.trim() ? joinUrl.trim() : null,
    place: kind === 'in_person' && place.trim() ? place.trim() : null,
    note: note.trim() || null,
    managerId: managerId || null,
    remindCustomer: remind,
  };
  const save = useMutation({
    mutationFn: () =>
      existing
        ? api<AppointmentView>(`/appointments/${existing.id}`, { method: 'PATCH', body })
        : api<AppointmentView>('/appointments', { body: { conversationId, ...body } }),
    onSuccess: () => {
      toast(existing ? t('saved') : t('booked'));
      void refresh();
      onClose();
    },
  });
  const cancel = useMutation({
    mutationFn: (status: 'cancelled' | 'done') =>
      api(`/appointments/${existing?.id ?? ''}`, { method: 'PATCH', body: { status } }),
    onSuccess: () => {
      void refresh();
      onClose();
    },
    onError: (e) => {
      toast(e.message, 'danger');
    },
  });
  const errors = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const locale = me.preferences.locale === 'ar' ? 'ar' : 'en-GB';
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={existing ? t('changeTitle') : t('bookTitle')}
      description={t('bookHelp')}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t('kind')}>
          {(p) => (
            <Select
              {...p}
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as AppointmentKind);
              }}
            >
              {APPOINTMENT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`kind_${k}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('clientZone')} error={errors.customerTimeZone} hint={t('clientZoneHint')}>
          {(p) => (
            <Select
              {...p}
              value={zone}
              onChange={(e) => {
                setZone(e.target.value);
              }}
            >
              {(zones.includes(zone) ? zones : [zone, ...zones]).map((z) => (
                <option key={z} value={z}>
                  {z.replace(/_/g, ' ')}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{t('when')}</legend>
          <div role="radiogroup" className="flex flex-wrap gap-3 text-sm">
            {(['client', 'mine'] as const).map((w) => (
              <label key={w} className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="radio"
                  name="typed-in"
                  checked={typedIn === w}
                  onChange={() => {
                    switchTyped(w);
                  }}
                  className="accent-[var(--fd-primary)]"
                />
                {w === 'client'
                  ? t('typedClient', { city: city(zone) })
                  : t('typedMine', { city: city(mine) })}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Input
              type="datetime-local"
              aria-label={t('when')}
              value={local}
              onChange={(e) => {
                setLocal(e.target.value);
              }}
              required
              className="min-w-0 flex-1"
            />
            <Select
              aria-label={t('duration')}
              value={duration}
              onChange={(e) => {
                setDuration(Number(e.target.value));
              }}
              className="w-auto"
            >
              {[15, 30, 45, 60, 90, 120].map((m) => (
                <option key={m} value={m}>
                  {t('minutes', { count: m })}
                </option>
              ))}
            </Select>
          </div>
          {errors.startsAt ? <p className="text-sm text-danger">{errors.startsAt}</p> : null}
          {startsAt ? (
            <p className="rounded-lg bg-surface2 p-2 text-sm">
              <span className="block">
                {t('theirTime', { city: city(zone) })}:{' '}
                <span dir="ltr">{at(startsAt, zone, locale)}</span>
              </span>
              <span className="block">
                {t('ourTime', { city: city(mine) })}:{' '}
                <span dir="ltr">{at(startsAt, mine, locale)}</span>
              </span>
            </p>
          ) : null}
        </fieldset>
        {LINK_KINDS.includes(kind) ? (
          <Field label={t('link')} error={errors.joinUrl} hint={t('linkHint')}>
            {(p) => (
              <Input
                {...p}
                type="url"
                inputMode="url"
                value={joinUrl}
                onChange={(e) => {
                  setJoinUrl(e.target.value);
                }}
                placeholder={kind === 'zoom' ? 'https://zoom.us/j/…' : 'https://meet.google.com/…'}
                dir="ltr"
              />
            )}
          </Field>
        ) : null}
        {kind === 'zoom' || kind === 'google_meet' ? (
          <MakeLink
            conversationId={conversationId}
            provider={kind}
            startsAt={startsAt}
            durationMin={duration}
            customerTimeZone={zone}
            appointmentId={existing?.id}
            onLink={setJoinUrl}
          />
        ) : null}
        {kind === 'in_person' ? (
          <Field label={t('place')} error={errors.place}>
            {(p) => (
              <Input
                {...p}
                value={place}
                onChange={(e) => {
                  setPlace(e.target.value);
                }}
                maxLength={300}
                dir="auto"
              />
            )}
          </Field>
        ) : null}
        <Field label={t('manager')} error={errors.managerId} hint={t('managerHint')}>
          {(p) => (
            <Select
              {...p}
              value={managerId}
              onChange={(e) => {
                setManagerId(e.target.value);
              }}
            >
              <option value="">{t('noManager')}</option>
              {(people.data ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                  {m.hasWhatsApp ? '' : ` (${t('noWhatsApp')})`}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('note')} error={errors.note}>
          {(p) => (
            <Input
              {...p}
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
              }}
              maxLength={1000}
              dir="auto"
            />
          )}
        </Field>
        <label className="flex cursor-pointer items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={remind}
            onChange={(e) => {
              setRemind(e.target.checked);
            }}
            className="mt-0.5 size-4 accent-[var(--fd-primary)]"
          />
          <span>
            <span className="font-medium">{t('remindClient')}</span>
            <span className="block text-muted">{t('remindClientHint')}</span>
          </span>
        </label>
        {Object.keys(errors).length ? null : <ProblemNote error={save.error} />}
        <div className="flex flex-wrap justify-end gap-2">
          {existing?.status === 'scheduled' ? (
            <>
              <Button
                variant="ghost"
                busy={cancel.isPending && cancel.variables === 'done'}
                onClick={() => {
                  cancel.mutate('done');
                }}
              >
                {t('markDone')}
              </Button>
              <Button
                variant="danger"
                busy={cancel.isPending && cancel.variables === 'cancelled'}
                onClick={() => {
                  if (window.confirm(t('confirmCancel'))) cancel.mutate('cancelled');
                }}
              >
                {t('cancelAppointment')}
              </Button>
            </>
          ) : null}
          <Button variant="ghost" onClick={onClose}>
            {tc('cancel')}
          </Button>
          <Button type="submit" busy={save.isPending}>
            {existing ? tc('save') : t('book')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const DISMISSED_KEY = 'fd_appt_dismissed';

function readDismissed(): string[] {
  try {
    const raw = localStorage.getItem(DISMISSED_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

/** A phone-like ring made in the browser, repeated until stopped. */
function useRinging(on: boolean) {
  const ctx = useRef<AudioContext | null>(null);
  useEffect(() => {
    if (!on || typeof AudioContext === 'undefined') return;
    let stopped = false;
    const ring = () => {
      if (stopped) return;
      try {
        ctx.current ??= new AudioContext();
        const c = ctx.current;
        for (const [i, start] of [0, 0.5].entries()) {
          const osc = c.createOscillator();
          const gain = c.createGain();
          osc.frequency.value = i ? 480 : 440;
          gain.gain.setValueAtTime(0.0001, c.currentTime + start);
          gain.gain.exponentialRampToValueAtTime(0.25, c.currentTime + start + 0.03);
          gain.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + start + 0.4);
          osc.connect(gain).connect(c.destination);
          osc.start(c.currentTime + start);
          osc.stop(c.currentTime + start + 0.45);
        }
      } catch {
        // Sound is a courtesy; the alert still shows.
      }
    };
    ring();
    const h = setInterval(ring, 3000);
    return () => {
      stopped = true;
      clearInterval(h);
    };
  }, [on]);
}

/** Makes a Zoom or Google Meet link with the business's own account (ADR 0046). */
function MakeLink({
  conversationId,
  provider,
  startsAt,
  durationMin,
  customerTimeZone,
  appointmentId,
  onLink,
}: {
  conversationId: string;
  provider: 'zoom' | 'google_meet';
  startsAt: string;
  durationMin: number;
  customerTimeZone: string;
  appointmentId: string | undefined;
  onLink: (url: string) => void;
}) {
  const t = useTranslations('appointments');
  const providers = useQuery({
    queryKey: ['meeting-providers'],
    queryFn: () => api<MeetingProvidersView>('/appointments/meeting-providers'),
    staleTime: 60_000,
  });
  const make = useMutation({
    mutationFn: () =>
      api<MeetingLinkView>('/appointments/meeting-link', {
        body: { conversationId, provider, startsAt, durationMin, customerTimeZone, appointmentId },
      }),
    onSuccess: (v) => {
      onLink(v.joinUrl);
    },
  });
  const connected = provider === 'zoom' ? providers.data?.zoom : providers.data?.googleMeet;
  const name = provider === 'zoom' ? 'Zoom' : 'Google Meet';
  if (providers.isPending) return null;
  if (!connected)
    return <p className="-mt-2 text-sm text-muted">{t('linkNotConnected', { name })}</p>;
  return (
    <div className="-mt-2 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          busy={make.isPending}
          disabled={!startsAt}
          onClick={() => {
            make.mutate();
          }}
        >
          <Sparkles className="size-4" aria-hidden />
          {t('makeLink', { name })}
        </Button>
        {make.data ? (
          <span className="text-sm text-muted">
            {t('linkHost', { host: make.data.host === 'me' ? t('linkHostOwner') : make.data.host })}
          </span>
        ) : null}
      </div>
      {make.data?.overlapping ? (
        <p role="status" className="text-sm text-warning">
          {t('linkOverlap', { count: make.data.overlapping })}
        </p>
      ) : null}
      <ProblemNote error={make.error} />
    </div>
  );
}

/**
 * Rings in the staff app when one of the viewer's appointments is about to start (they hold it or
 * join as manager), until they dismiss it on this device.
 */
export function AppointmentAlarm() {
  const t = useTranslations('appointments');
  const me = useMe();
  const enabled = me.can('conversation.read');
  const alarms = useQuery({
    queryKey: ['inbox', 'appointment-alarms'],
    queryFn: () => api<AppointmentView[]>('/appointments/alarms'),
    enabled,
    refetchInterval: 30_000,
  });
  const [dismissed, setDismissed] = useState<string[]>([]);
  useEffect(() => {
    setDismissed(readDismissed());
  }, []);
  const current = (alarms.data ?? []).find((a) => !dismissed.includes(a.id));
  useRinging(Boolean(current));
  useEffect(() => {
    if (!current || typeof Notification === 'undefined' || Notification.permission !== 'granted')
      return;
    if (document.visibilityState === 'visible') return;
    new Notification(t('alarmTitle', { kind: t(`kind_${current.kind}`) }), {
      body: current.contact.name,
      tag: `appointment-${current.id}`,
    });
  }, [current, t]);
  if (!current) return null;
  const dismiss = () => {
    const next = [...dismissed, current.id].slice(-100);
    setDismissed(next);
    try {
      localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
    } catch {
      // Private mode: it rings again after a reload.
    }
  };
  const minutes = Math.round((new Date(current.startsAt).getTime() - Date.now()) / 60_000);
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) dismiss();
      }}
      title={t('alarmTitle', { kind: t(`kind_${current.kind}`) })}
      description={minutes > 0 ? t('alarmIn', { count: minutes }) : t('alarmNow')}
    >
      <div className="flex flex-col gap-4">
        <p className="flex items-center gap-2 text-lg font-semibold" dir="auto">
          <BellRing className="size-5 text-warning" aria-hidden />
          {current.contact.name}
        </p>
        <AppointmentCard a={current} />
        <div className="flex flex-wrap justify-end gap-2">
          <Link
            href={`/inbox?c=${current.conversationId}`}
            onClick={dismiss}
            className="inline-flex h-10 items-center gap-2 rounded-lg px-4 text-sm text-link hover:bg-surface2"
          >
            <MessageCircle className="size-4" aria-hidden />
            {t('openChat')}
          </Link>
          <Button onClick={dismiss}>{t('stopRinging')}</Button>
        </div>
      </div>
    </Dialog>
  );
}
