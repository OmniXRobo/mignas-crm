'use client';

import {
  occurrencesBetween,
  recurrenceSchema,
  RECURRENCE_FREQS,
  SCHEDULE_KINDS,
  shortestGapMinutes,
  type RecurrenceInput,
  type ScheduleKind,
  type SocialContentView,
  type SocialLibraryOptions,
  type SocialScheduleView,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Send, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { isoToZonedInput, useDates, zonedInputToIso } from '@/lib/format';
import { useToast } from '../../toast';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Card } from '../../ui/card';
import { cn } from '../../ui/cn';
import { Field, Input, Select } from '../../ui/field';
import { ProblemNote } from '../../ui/problem';
import { QueryState } from '../../ui/query-state';
import { Check } from '../../ui/tabs';
import { PlatformIcon } from '../platform';
import { fieldError } from './common';

export interface Targets {
  accountIds: string[];
  destinationIds: string[];
  groupIds: string[];
}

export function todayIn(timeZone: string): string {
  return isoToZonedInput(new Date().toISOString(), timeZone).slice(0, 10);
}

export function defaultRule(timeZone: string): RecurrenceInput {
  return {
    freq: 'daily',
    interval: 1,
    times: ['09:00'],
    weekdays: [],
    monthDays: [],
    startDate: todayIn(timeZone),
    endDate: null,
    maxRuns: null,
  };
}

/** Accounts, manual destinations and publishing groups as checkboxes. */
export function TargetPicker({
  options,
  value,
  onChange,
  error,
}: {
  options: SocialLibraryOptions;
  value: Targets;
  onChange: (v: Targets) => void;
  error?: string | undefined;
}) {
  const t = useTranslations('socialManage');
  const toggle = (k: keyof Targets, id: string, on: boolean) => {
    const list = value[k].filter((x) => x !== id);
    onChange({ ...value, [k]: on ? [...list, id] : list });
  };
  return (
    <div className="flex flex-col gap-3">
      {options.groups.length > 0 ? (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-sm font-medium">{t('tab.groups')}</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {options.groups.map((g) => (
              <Check
                key={g.id}
                checked={value.groupIds.includes(g.id)}
                onChange={(on) => {
                  toggle('groupIds', g.id, on);
                }}
                label={`${g.name} (${String(g.accountIds.length + g.destinationIds.length)})`}
              />
            ))}
          </div>
        </fieldset>
      ) : null}
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-sm font-medium">{t('automaticAccounts')}</legend>
        {options.accounts.length === 0 ? (
          <p className="text-sm text-muted">{t('noAccountsShort')}</p>
        ) : (
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {options.accounts.map((a) => (
              <label key={a.id} className="inline-flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={value.accountIds.includes(a.id)}
                  onChange={(e) => {
                    toggle('accountIds', a.id, e.target.checked);
                  }}
                />
                <PlatformIcon platform={a.platform} className="size-5" />
                {a.name}
                {!a.publish ? <Badge tone="warning">{t('manualOnly')}</Badge> : null}
              </label>
            ))}
          </div>
        )}
      </fieldset>
      {options.destinations.length > 0 ? (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-sm font-medium">{t('manualDestinations')}</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {options.destinations
              .filter((dst) => dst.enabled)
              .map((dst) => (
                <Check
                  key={dst.id}
                  checked={value.destinationIds.includes(dst.id)}
                  onChange={(on) => {
                    toggle('destinationIds', dst.id, on);
                  }}
                  label={`${dst.name} · ${t(`kind.${dst.kind}`)}`}
                />
              ))}
          </div>
        </fieldset>
      ) : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
    </div>
  );
}

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

/** Repeat settings: every n hours, days, weeks or months, times of day, days, end. */
export function RecurrenceEditor({
  value,
  onChange,
  error,
}: {
  value: RecurrenceInput;
  onChange: (v: RecurrenceInput) => void;
  error: unknown;
}) {
  const t = useTranslations('socialManage');
  const [time, setTime] = useState('18:00');
  const set = <K extends keyof RecurrenceInput>(k: K, v: RecurrenceInput[K]) => {
    onChange({ ...value, [k]: v });
  };
  const weekdays = value.weekdays ?? [];
  const monthDays = value.monthDays ?? [];
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('repeat')}>
          {(p) => (
            <Select
              {...p}
              value={value.freq}
              onChange={(e) => {
                set('freq', e.target.value as RecurrenceInput['freq']);
              }}
            >
              {RECURRENCE_FREQS.map((f) => (
                <option key={f} value={f}>
                  {t(`freq.${f}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label={t(`every.${value.freq}`)}
          hint={t('everyHint')}
          error={fieldError(error, 'recurrence.interval')}
        >
          {(p) => (
            <Input
              {...p}
              type="number"
              min={1}
              max={365}
              value={value.interval ?? 1}
              onChange={(e) => {
                set('interval', Math.max(1, Number(e.target.value) || 1));
              }}
            />
          )}
        </Field>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">
          {value.freq === 'hourly' ? t('firstRunAt') : t('timesOfDay')}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {value.times.map((tm) => (
            <span
              key={tm}
              className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-sm tabular-nums"
            >
              {tm}
              {value.times.length > 1 ? (
                <button
                  type="button"
                  aria-label={t('removeTime', { time: tm })}
                  onClick={() => {
                    set(
                      'times',
                      value.times.filter((x) => x !== tm),
                    );
                  }}
                >
                  <X className="size-3" aria-hidden />
                </button>
              ) : null}
            </span>
          ))}
          {value.freq !== 'hourly' ? (
            <span className="inline-flex items-center gap-1">
              <Input
                type="time"
                aria-label={t('addTime')}
                className="h-8 w-28"
                value={time}
                onChange={(e) => {
                  setTime(e.target.value);
                }}
              />
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  if (time && !value.times.includes(time))
                    set('times', [...value.times, time].sort());
                }}
              >
                <Plus className="size-4" aria-hidden />
                {t('addTime')}
              </Button>
            </span>
          ) : (
            <Input
              type="time"
              aria-label={t('firstRunAt')}
              className="h-8 w-28"
              value={value.times[0] ?? '09:00'}
              onChange={(e) => {
                set('times', [e.target.value]);
              }}
            />
          )}
        </div>
        {fieldError(error, 'recurrence.times') ? (
          <p className="text-sm text-danger">{fieldError(error, 'recurrence.times')}</p>
        ) : null}
      </div>
      {value.freq === 'weekly' ? (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-sm font-medium">{t('onDays')}</legend>
          <div className="flex flex-wrap gap-1">
            {WEEKDAYS.map((wd) => {
              const on = weekdays.includes(wd);
              return (
                <button
                  key={wd}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    set('weekdays', on ? weekdays.filter((x) => x !== wd) : [...weekdays, wd]);
                  }}
                  className={cn(
                    'h-8 min-w-11 rounded-md border px-2 text-sm',
                    on ? 'border-primary bg-primary text-primary-fg' : 'border-line',
                  )}
                >
                  {t(`weekday.${String(wd)}`)}
                </button>
              );
            })}
          </div>
          <p className="text-xs text-muted">{t('onDaysHint')}</p>
        </fieldset>
      ) : null}
      {value.freq === 'monthly' ? (
        <Field label={t('monthDays')} hint={t('monthDaysHint')}>
          {(p) => (
            <Input
              {...p}
              placeholder="1, 15, 31"
              defaultValue={monthDays.join(', ')}
              onBlur={(e) => {
                set(
                  'monthDays',
                  e.target.value
                    .split(/[,\s]+/)
                    .map(Number)
                    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 31),
                );
              }}
            />
          )}
        </Field>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('startDate')} error={fieldError(error, 'recurrence.startDate')}>
          {(p) => (
            <Input
              {...p}
              type="date"
              value={value.startDate}
              onChange={(e) => {
                set('startDate', e.target.value);
              }}
            />
          )}
        </Field>
        <Field
          label={t('endDate')}
          hint={t('endDateHint')}
          error={fieldError(error, 'recurrence.endDate')}
        >
          {(p) => (
            <Input
              {...p}
              type="date"
              value={value.endDate ?? ''}
              onChange={(e) => {
                set('endDate', e.target.value || null);
              }}
            />
          )}
        </Field>
        <Field label={t('maxRuns')} hint={t('maxRunsHint')}>
          {(p) => (
            <Input
              {...p}
              type="number"
              min={1}
              value={value.maxRuns ?? ''}
              onChange={(e) => {
                const n = Number(e.target.value);
                set('maxRuns', e.target.value && n >= 1 ? Math.floor(n) : null);
              }}
            />
          )}
        </Field>
      </div>
    </div>
  );
}

/** The next runs of a rule, worked out on the screen with the same code as the server. */
export function NextRuns({
  rule,
  timeZone,
  minGap,
}: {
  rule: RecurrenceInput;
  timeZone: string;
  minGap: number;
}) {
  const t = useTranslations('socialManage');
  const d = useDates();
  const parsed = recurrenceSchema.safeParse(rule);
  const runs = useMemo(() => {
    if (!parsed.success) return [];
    const from = new Date();
    return occurrencesBetween(
      parsed.data,
      timeZone,
      from,
      new Date(from.getTime() + 400 * 86_400_000),
      0,
      8,
    );
  }, [parsed.success, parsed.data, timeZone]);
  if (!parsed.success) return null;
  const gap = shortestGapMinutes(parsed.data);
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm font-medium">{t('nextRuns')}</p>
      {runs.length === 0 ? (
        <p className="text-sm text-warning">{t('noRuns')}</p>
      ) : (
        <ul className="flex flex-wrap gap-1.5">
          {runs.map((r) => (
            <li key={r.toISOString()} className="rounded-md bg-surface2 px-2 py-1 text-xs">
              {d.dateTime(r.toISOString())}
            </li>
          ))}
        </ul>
      )}
      {gap < minGap ? (
        <p className="text-sm text-warning">{t('gapWarning', { gap, min: minGap })}</p>
      ) : null}
    </div>
  );
}

/** Create post: pick content, where it goes, and when (now, once, repeating, by hand, draft). */
export function CreateTab({
  options,
  contentId,
  onContent,
  onDone,
}: {
  options: SocialLibraryOptions;
  contentId: string | null;
  onContent: (id: string | null) => void;
  onDone: () => void;
}) {
  const t = useTranslations('socialManage');
  const qc = useQueryClient();
  const toast = useToast();
  const zone = options.settings.timeZone;
  const contents = useQuery({
    queryKey: ['social', 'library', 'contents', 'pick'],
    queryFn: () => api<SocialContentView[]>('/social/library/contents?status=all'),
  });
  const [kind, setKind] = useState<ScheduleKind>('once');
  const [name, setName] = useState('');
  const [targets, setTargets] = useState<Targets>({
    accountIds: [],
    destinationIds: [],
    groupIds: [],
  });
  const [timeZone, setTimeZone] = useState(zone);
  const [startLocal, setStartLocal] = useState(() =>
    isoToZonedInput(new Date(Date.now() + 3_600_000).toISOString(), zone),
  );
  const [rule, setRule] = useState<RecurrenceInput>(() => defaultRule(zone));
  const content = contents.data?.find((c) => c.id === contentId) ?? null;

  const body = () => ({
    contentId,
    name: name.trim() || null,
    kind,
    ...targets,
    timeZone,
    startAt: kind === 'once' || kind === 'manual' ? zonedInputToIso(startLocal, timeZone) : null,
    recurrence: kind === 'recurring' ? rule : null,
  });
  const preview = useMutation({
    mutationFn: () =>
      api<{
        automatic: { accountId: string; platform: string }[];
        manual: { name: string; reason: string }[];
      }>('/social/library/schedules/preview', { body: body() }),
  });
  const create = useMutation({
    mutationFn: () => api<SocialScheduleView>('/social/library/schedules', { body: body() }),
    onSuccess: (s) => {
      toast(s.status === 'awaiting_approval' ? t('sentForApproval') : t('scheduled'));
      void qc.invalidateQueries({ queryKey: ['social'] });
      onDone();
    },
  });
  const err = create.error ?? preview.error;
  const accountName = (id: string) => options.accounts.find((a) => a.id === id)?.name ?? id;

  return (
    <QueryState query={contents}>
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Card className="flex flex-col gap-4">
          <Field label={t('content')} error={fieldError(err, 'contentId')}>
            {(p) => (
              <Select
                {...p}
                value={contentId ?? ''}
                onChange={(e) => {
                  onContent(e.target.value || null);
                }}
              >
                <option value="">{t('chooseContent')}</option>
                {contents.data
                  ?.filter((c) => c.status !== 'archived')
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.isTemplate ? `★ ${c.title}` : c.title}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
          <Field label={t('scheduleName')} hint={t('scheduleNameHint')}>
            {(p) => (
              <Input
                {...p}
                value={name}
                maxLength={120}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            )}
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t('when')}</legend>
            <div className="flex flex-wrap gap-1">
              {SCHEDULE_KINDS.map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={kind === k}
                  onClick={() => {
                    setKind(k);
                  }}
                  className={cn(
                    'rounded-md border px-3 py-1.5 text-sm',
                    kind === k ? 'border-primary bg-primary text-primary-fg' : 'border-line',
                  )}
                >
                  {t(`kindOf.${k}`)}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted">{t(`kindHelp.${kind}`)}</p>
          </fieldset>
          {kind === 'once' || kind === 'manual' ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t('dateTime')} error={fieldError(err, 'startAt')}>
                {(p) => (
                  <Input
                    {...p}
                    type="datetime-local"
                    value={startLocal}
                    onChange={(e) => {
                      setStartLocal(e.target.value);
                    }}
                  />
                )}
              </Field>
              <TimeZoneField value={timeZone} onChange={setTimeZone} error={err} />
            </div>
          ) : null}
          {kind === 'recurring' ? (
            <>
              <TimeZoneField value={timeZone} onChange={setTimeZone} error={err} />
              <RecurrenceEditor value={rule} onChange={setRule} error={err} />
              <NextRuns
                rule={rule}
                timeZone={timeZone}
                minGap={options.settings.minIntervalMinutes}
              />
            </>
          ) : null}
          <TargetPicker
            options={options}
            value={targets}
            onChange={setTargets}
            error={fieldError(err, 'accountIds')}
          />
          <ProblemNote error={err} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="secondary"
              busy={preview.isPending}
              disabled={!contentId}
              onClick={() => {
                preview.mutate();
              }}
            >
              {t('checkTargets')}
            </Button>
            <Button
              busy={create.isPending}
              disabled={!contentId}
              onClick={() => {
                create.mutate();
              }}
            >
              <Send className="size-4" aria-hidden />
              {t(`submit.${kind}`)}
            </Button>
          </div>
          {!options.can.approve && options.settings.requireApproval ? (
            <p className="text-xs text-muted">{t('needsApproval')}</p>
          ) : null}
        </Card>
        <div className="flex flex-col gap-4">
          <Card className="flex flex-col gap-2">
            <h2 className="font-semibold">{t('preview')}</h2>
            {content ? (
              <>
                <p className="font-medium">{content.title}</p>
                <p className="text-sm whitespace-pre-line">
                  {[content.caption, content.linkUrl, content.whatsappUrl, content.hashtags]
                    .filter(Boolean)
                    .join('\n\n') || t('noCaption')}
                </p>
                <p className="text-xs text-muted">
                  {t('usage', { n: content.publishCount, files: content.media.length })}
                </p>
              </>
            ) : (
              <p className="text-sm text-muted">{t('chooseContent')}</p>
            )}
          </Card>
          {preview.data ? (
            <Card className="flex flex-col gap-2">
              <h2 className="font-semibold">{t('whereItGoes')}</h2>
              {preview.data.automatic.length > 0 ? (
                <ul className="flex flex-col gap-1 text-sm">
                  {preview.data.automatic.map((a) => (
                    <li key={a.accountId}>
                      <Badge tone="success">{t('automatic')}</Badge> {accountName(a.accountId)}
                    </li>
                  ))}
                </ul>
              ) : null}
              {preview.data.manual.length > 0 ? (
                <ul className="flex flex-col gap-1 text-sm">
                  {preview.data.manual.map((m) => (
                    <li key={m.name}>
                      <Badge tone="warning">{t('byHand')}</Badge> {m.name}
                      <span className="block text-xs text-muted">{m.reason}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {preview.data.automatic.length + preview.data.manual.length === 0 ? (
                <p className="text-sm text-muted">{t('nothingSelected')}</p>
              ) : null}
            </Card>
          ) : null}
        </div>
      </div>
    </QueryState>
  );
}

export function TimeZoneField({
  value,
  onChange,
  error,
}: {
  value: string;
  onChange: (v: string) => void;
  error: unknown;
}) {
  const t = useTranslations('socialManage');
  const zones = useMemo(() => Intl.supportedValuesOf('timeZone'), []);
  return (
    <Field label={t('timeZone')} hint={t('timeZoneHint')} error={fieldError(error, 'timeZone')}>
      {(p) => (
        <>
          <Input
            {...p}
            list="social-zones"
            value={value}
            onChange={(e) => {
              onChange(e.target.value);
            }}
          />
          <datalist id="social-zones">
            {zones.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
        </>
      )}
    </Field>
  );
}
