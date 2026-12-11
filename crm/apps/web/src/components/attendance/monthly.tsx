'use client';

import {
  type AttendanceNoticeView,
  type AttendancePerson,
  LEAVE_KINDS,
  type LeaveCreateInput,
  type LeaveKind,
  type LeaveView,
  type MonthlyRow,
  type MyAttendanceView,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Trash2 } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { isoToZonedInput, useDates } from '@/lib/format';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { MY_ATTENDANCE_KEY } from './tracker';

/** A YYYY-MM-DD day as words, without moving it to another time zone. */
export function useDayFormat() {
  const f = useFormatter();
  return {
    day: (d: string) =>
      f.dateTime(new Date(`${d}T00:00:00Z`), {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      }),
    month: (m: string) =>
      f.dateTime(new Date(`${m}-01T00:00:00Z`), {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      }),
  };
}

function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h)}h ${String(m).padStart(2, '0')}m`;
}

function useThisMonth(): string {
  const dates = useDates();
  return isoToZonedInput(new Date().toISOString(), dates.timeZone).slice(0, 7);
}

function useMonthly(month: string, userId: string) {
  const params = new URLSearchParams({ month });
  if (userId) params.set('userId', userId);
  return useQuery({
    queryKey: ['attendance', 'monthly', month, userId],
    queryFn: () => api<MonthlyRow[]>(`/attendance/monthly?${params.toString()}`),
  });
}

const STATUS_TONE = {
  present: 'success',
  late: 'warning',
  leave: 'primary',
  absent: 'danger',
} as const;

// ───────────── the person's own notices and month ─────────────

/** Late, absent and leave notices to the person, with their month so far (ADR 0049). */
export function MyNotices({ me }: { me: MyAttendanceView }) {
  const t = useTranslations('attendance');
  const fmt = useDayFormat();
  const qc = useQueryClient();
  const month = useThisMonth();
  const mine = useMonthly(month, '');
  const row = mine.data?.[0];
  const unread = me.notices.filter((n) => !n.readAt).length;
  const read = useMutation({
    mutationFn: () => api<MyAttendanceView>('/attendance/notices/read', { method: 'PUT' }),
    onSuccess: (data) => {
      qc.setQueryData(MY_ATTENDANCE_KEY, data);
    },
  });
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{t('monthTitle', { month: fmt.month(month) })}</h2>
        {unread ? (
          <Button
            size="sm"
            variant="ghost"
            busy={read.isPending}
            onClick={() => {
              read.mutate();
            }}
          >
            {t('markRead')}
          </Button>
        ) : null}
      </div>
      {row ? (
        <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          <Stat label={t('colPresent')} value={row.present} />
          <Stat label={t('colLate')} value={row.late} tone={row.late ? 'warning' : undefined} />
          <Stat label={t('colLeave')} value={row.leave} />
          <Stat
            label={t('colAbsent')}
            value={row.absent}
            tone={row.absent ? 'danger' : undefined}
          />
        </dl>
      ) : mine.isPending ? (
        <Spinner label={t('loading')} />
      ) : null}
      {me.leave.length ? (
        <p className="text-sm">
          {t('upcomingLeave', {
            days: me.leave
              .slice(0, 7)
              .map((l) => fmt.day(l.day))
              .join(', '),
          })}
        </p>
      ) : null}
      {me.notices.length ? (
        <ul className="flex flex-col gap-2" aria-label={t('notices')}>
          {me.notices.map((n) => (
            <li
              key={n.id}
              className={cn(
                'flex items-start gap-2 rounded-lg border border-line p-2 text-sm',
                !n.readAt && 'bg-surface2',
              )}
            >
              <Bell
                className={cn('mt-0.5 size-4 shrink-0', !n.readAt ? 'text-link' : 'text-muted')}
                aria-hidden
              />
              <span>
                <NoticeText n={n} />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t('noNotices')}</p>
      )}
      <ProblemNote error={read.error ?? mine.error} />
    </Card>
  );
}

function NoticeText({ n }: { n: AttendanceNoticeView }) {
  const t = useTranslations('attendance');
  const fmt = useDayFormat();
  if (n.kind === 'late')
    return <>{t('noticeLate', { day: fmt.day(n.day), minutes: n.minutes ?? 0 })}</>;
  if (n.kind === 'absent') return <>{t('noticeAbsent', { day: fmt.day(n.day) })}</>;
  return (
    <>
      {n.endDay && n.endDay !== n.day
        ? t('noticeLeaveRange', { from: fmt.day(n.day), to: fmt.day(n.endDay) })
        : t('noticeLeave', { day: fmt.day(n.day) })}
    </>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: 'warning' | 'danger' | undefined;
}) {
  return (
    <div className="rounded-lg border border-line p-2">
      <dt className="text-xs text-muted">{label}</dt>
      <dd
        className={cn(
          'text-lg font-semibold tabular-nums',
          tone === 'warning' && 'text-warning',
          tone === 'danger' && 'text-danger',
        )}
      >
        {value}
      </dd>
    </div>
  );
}

// ───────────── the monthly report ─────────────

/** Each person's month: working days, present, late, leave and absent (ADR 0049). */
export function MonthlyReport({ people }: { people: AttendancePerson[] }) {
  const t = useTranslations('attendance');
  const fmt = useDayFormat();
  const thisMonth = useThisMonth();
  const [month, setMonth] = useState(thisMonth);
  const [userId, setUserId] = useState('');
  const [open, setOpen] = useState<MonthlyRow | null>(null);
  const list = useMonthly(month, userId);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted">{t('monthlyHelp')}</p>
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t('month')}>
          {(p) => (
            <Input
              {...p}
              type="month"
              value={month}
              max={thisMonth}
              onChange={(e) => {
                if (e.target.value) setMonth(e.target.value);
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
        <div className="overflow-x-auto rounded-xl border border-line">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-surface2 text-xs text-muted">
              <tr>
                <th className="p-2 text-start font-medium">{t('person')}</th>
                <th className="p-2 text-end font-medium">{t('colWorkdays')}</th>
                <th className="p-2 text-end font-medium">{t('colPresent')}</th>
                <th className="p-2 text-end font-medium">{t('colLate')}</th>
                <th className="p-2 text-end font-medium">{t('colLeave')}</th>
                <th className="p-2 text-end font-medium">{t('colAbsent')}</th>
                <th className="p-2 text-end font-medium">{t('hours')}</th>
                <th className="p-2">
                  <span className="sr-only">{t('actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {list.data.map((r) => (
                <tr key={r.user.id} className="border-t border-line">
                  <td className="p-2 font-medium">{r.user.name}</td>
                  <td className="p-2 text-end">{r.workdays}</td>
                  <td className="p-2 text-end">{r.present}</td>
                  <td className={cn('p-2 text-end', r.late && 'text-warning')}>
                    {r.late}
                    {r.late ? (
                      <span className="ms-1 text-xs text-muted">
                        ({t('minutesShort', { minutes: r.lateMinutes })})
                      </span>
                    ) : null}
                  </td>
                  <td className="p-2 text-end">{r.leave}</td>
                  <td className={cn('p-2 text-end', r.absent && 'text-danger')}>{r.absent}</td>
                  <td className="p-2 text-end">{duration(r.minutes)}</td>
                  <td className="p-2 text-end">
                    {r.days.length ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setOpen(r);
                        }}
                      >
                        {t('days')}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open ? (
        <Dialog
          open
          onOpenChange={(o) => {
            if (!o) setOpen(null);
          }}
          title={t('monthOf', { name: open.user.name, month: fmt.month(month) })}
        >
          <ul className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto text-sm">
            {open.days.map((d) => (
              <li
                key={d.day}
                className="flex items-center justify-between gap-3 border-b border-line py-1.5"
              >
                <span>{fmt.day(d.day)}</span>
                <Badge tone={STATUS_TONE[d.status]}>
                  {d.status === 'late'
                    ? t('statusLateBy', { minutes: d.lateMinutes ?? 0 })
                    : t(`status_${d.status}`)}
                </Badge>
              </li>
            ))}
          </ul>
        </Dialog>
      ) : null}
    </div>
  );
}

// ───────────── leave ─────────────

/** Managers give leave (days off) and see who is on leave in a month (ADR 0049). */
export function LeavePanel({ people }: { people: AttendancePerson[] }) {
  const t = useTranslations('attendance');
  const fmt = useDayFormat();
  const toast = useToast();
  const qc = useQueryClient();
  const thisMonth = useThisMonth();
  const [month, setMonth] = useState(thisMonth);
  const today = `${thisMonth}-01`;
  const [form, setForm] = useState<LeaveCreateInput>({
    userId: '',
    from: today,
    to: today,
    kind: 'annual',
    note: null,
  });
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const list = useQuery({
    queryKey: ['attendance', 'leave', month],
    queryFn: () => api<LeaveView[]>(`/attendance/leave?from=${month}-01&to=${last}`),
  });
  const add = useMutation({
    mutationFn: (body: LeaveCreateInput) =>
      api<LeaveView[]>('/attendance/leave', { method: 'POST', body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['attendance'] });
      setForm((f) => ({ ...f, note: null }));
      toast(t('leaveSaved'), 'success');
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api<undefined>(`/attendance/leave/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['attendance'] });
    },
  });
  const errors = add.error instanceof ApiError ? add.error.fieldErrors() : {};
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,22rem)_1fr]">
      <Card>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            add.mutate(form);
          }}
        >
          <h2 className="font-semibold">{t('leaveAdd')}</h2>
          <Field label={t('person')} error={errors.userId}>
            {(p) => (
              <Select
                {...p}
                required
                value={form.userId}
                onChange={(e) => {
                  setForm({ ...form, userId: e.target.value });
                }}
              >
                <option value="">{t('choosePerson')}</option>
                {people.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('from')} error={errors.from}>
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  required
                  value={form.from}
                  onChange={(e) => {
                    const from = e.target.value;
                    setForm({ ...form, from, to: form.to < from ? from : form.to });
                  }}
                />
              )}
            </Field>
            <Field label={t('to')} error={errors.to}>
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  required
                  min={form.from}
                  value={form.to}
                  onChange={(e) => {
                    setForm({ ...form, to: e.target.value });
                  }}
                />
              )}
            </Field>
          </div>
          <Field label={t('leaveKind')}>
            {(p) => (
              <Select
                {...p}
                value={form.kind}
                onChange={(e) => {
                  setForm({ ...form, kind: e.target.value as LeaveKind });
                }}
              >
                {LEAVE_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {t(`leave_${k}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('note')} error={errors.note}>
            {(p) => (
              <Input
                {...p}
                maxLength={300}
                value={form.note ?? ''}
                onChange={(e) => {
                  setForm({ ...form, note: e.target.value || null });
                }}
                dir="auto"
              />
            )}
          </Field>
          <p className="text-xs text-muted">{t('leaveNotifyHelp')}</p>
          {Object.keys(errors).length ? null : <ProblemNote error={add.error} />}
          <div>
            <Button type="submit" busy={add.isPending}>
              {t('leaveSave')}
            </Button>
          </div>
        </form>
      </Card>
      <section className="flex flex-col gap-3" aria-label={t('tab_leave')}>
        <Field label={t('month')}>
          {(p) => (
            <Input
              {...p}
              type="month"
              className="w-fit"
              value={month}
              onChange={(e) => {
                if (e.target.value) setMonth(e.target.value);
              }}
            />
          )}
        </Field>
        {list.isPending ? (
          <Spinner label={t('loading')} />
        ) : list.error ? (
          <ProblemNote error={list.error} />
        ) : list.data.length === 0 ? (
          <p className="text-sm text-muted">{t('leaveEmpty')}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
            {list.data.map((l) => (
              <li key={l.id} className="flex items-center justify-between gap-3 p-2 text-sm">
                <span>
                  <span className="font-medium">{l.user.name}</span> · {fmt.day(l.day)}{' '}
                  <Badge tone="primary">{t(`leave_${l.kind}`)}</Badge>
                  {l.note ? <span className="block text-xs text-muted">{l.note}</span> : null}
                </span>
                {l.can.delete ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t('leaveDelete', { name: l.user.name, day: fmt.day(l.day) })}
                    busy={remove.isPending && remove.variables === l.id}
                    onClick={() => {
                      remove.mutate(l.id);
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <ProblemNote error={remove.error} />
      </section>
    </div>
  );
}
