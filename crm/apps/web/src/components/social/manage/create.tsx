'use client';

import {
  type GroupOptions,
  type GroupRecommendResult,
  type GroupRunPreview,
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
  SOCIAL_PLATFORM_INFO,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCheck, Plus, Send, Sparkles, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState } from 'react';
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
import { useGroupIdentities } from './group-library';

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
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [rotation, setRotation] = useState<string[]>([]);
  const [groupOptions, setGroupOptions] = useState<GroupOptions>({
    mode: 'manual',
    includeFacebook: true,
    includeLinkedin: true,
    minScore: null,
    maxPerCampaign: null,
    maxPer24h: null,
    maxPerBatch: null,
    excludePublished: true,
  });
  const hasGroups = options.groupCount.facebook_group + options.groupCount.linkedin_group > 0;

  const body = () => ({
    contentId,
    name: name.trim() || null,
    kind,
    ...targets,
    destinationIds: [...targets.destinationIds, ...groupIds],
    groupOptions: groupIds.length ? groupOptions : null,
    timeZone,
    startAt: kind === 'once' || kind === 'manual' ? zonedInputToIso(startLocal, timeZone) : null,
    recurrence: kind === 'recurring' ? rule : null,
    rotationContentIds: kind === 'recurring' ? rotation.filter((id) => id !== contentId) : [],
  });
  const preview = useMutation({
    mutationFn: () =>
      api<{
        automatic: { accountId: string; platform: string }[];
        manual: { name: string; reason: string }[];
        groups: GroupRunPreview;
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
              <RotationPicker
                contents={contents.data ?? []}
                first={content}
                value={rotation}
                onChange={setRotation}
                error={fieldError(err, 'rotationContentIds')}
              />
            </>
          ) : null}
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setTargets({
                  // Video-only platforms (YouTube) are ticked by hand: photo posts cannot go there.
                  accountIds: options.accounts
                    .filter((a) => a.publish && SOCIAL_PLATFORM_INFO[a.platform].publish)
                    .map((a) => a.id),
                  destinationIds: options.destinations.filter((d) => d.enabled).map((d) => d.id),
                  groupIds: [],
                });
              }}
            >
              <CheckCheck className="size-4" aria-hidden />
              {t('selectAllSocial')}
            </Button>
          </div>
          <TargetPicker
            options={options}
            value={targets}
            onChange={setTargets}
            error={fieldError(err, 'accountIds')}
          />
          {hasGroups ? (
            <GroupPicker
              options={options}
              contentId={contentId}
              value={groupIds}
              onChange={setGroupIds}
              groupOptions={groupOptions}
              onOptions={setGroupOptions}
              error={fieldError(err, 'groupOptions')}
            />
          ) : null}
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
          {preview.data &&
          preview.data.groups.planned.length + preview.data.groups.dropped.length > 0 ? (
            <GroupSchedulePreview groups={preview.data.groups} />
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

/** The group posts of the first run: when each goes out, and which groups are left out why. */
function GroupSchedulePreview({ groups }: { groups: GroupRunPreview }) {
  const t = useTranslations('socialGroups');
  const d = useDates();
  return (
    <Card className="flex flex-col gap-2">
      <h2 className="font-semibold">{t('publishingSchedule')}</h2>
      {!groups.configured ? <p className="text-xs text-warning">{t('notPaced')}</p> : null}
      <ul className="flex flex-col gap-1 text-sm">
        {groups.planned.map((p) => (
          <li key={p.destinationId} className="flex justify-between gap-2">
            <span className="min-w-0 truncate">{p.name}</span>
            <span className="shrink-0 text-xs text-muted tabular-nums">
              {d.dateTime(p.dueAt)} · {p.score}
            </span>
          </li>
        ))}
      </ul>
      {groups.dropped.length > 0 ? (
        <>
          <p className="text-sm font-medium">{t('leftOut')}</p>
          <ul className="flex flex-col gap-1 text-xs">
            {groups.dropped.map((x) => (
              <li key={x.destinationId}>
                {x.name} <span className="text-muted">· {x.reason}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <p className="text-xs text-muted">{t('assistedNote')}</p>
    </Card>
  );
}

/**
 * Facebook and LinkedIn groups for this post (ADR 0054): ranked by relevance from the group
 * library, chosen by hand, by the AI's recommendation or all eligible ones, with the campaign's
 * own limits (never above the business's).
 */
function GroupPicker({
  options,
  contentId,
  value,
  onChange,
  groupOptions,
  onOptions,
  error,
}: {
  options: SocialLibraryOptions;
  contentId: string | null;
  value: string[];
  onChange: (v: string[]) => void;
  groupOptions: GroupOptions;
  onOptions: (o: GroupOptions) => void;
  error?: string | undefined;
}) {
  const t = useTranslations('socialGroups');
  const limits = options.protection.groupLimits;
  const set = <K extends keyof GroupOptions>(k: K, v: GroupOptions[K]) => {
    onOptions({ ...groupOptions, [k]: v });
  };
  const find = useMutation({
    mutationFn: (o: GroupOptions) =>
      api<GroupRecommendResult>('/social/group-library/recommend', {
        body: { contentId, options: o },
      }),
    onSuccess: (r, o) => {
      if (o.mode === 'ai')
        onChange(r.groups.filter((g) => g.recommended).map((g) => g.destinationId));
      if (o.mode === 'eligible')
        onChange(r.groups.filter((g) => g.eligible).map((g) => g.destinationId));
    },
  });
  const run = (o: GroupOptions) => {
    onOptions(o);
    if (contentId) find.mutate(o);
  };
  // The groups load as soon as a post is chosen, ranked for it (ADR 0058).
  const latest = useRef(groupOptions);
  latest.current = groupOptions;
  const load = find.mutate;
  useEffect(() => {
    if (contentId) load(latest.current);
  }, [contentId, load]);
  const identities = useGroupIdentities();
  const kindOf = new Map((identities.data ?? []).map((i) => [i.id, i.kind]));
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [country, setCountry] = useState('');
  const [account, setAccount] = useState('');
  const r = find.data;
  const all = r?.groups ?? [];
  const categories = [...new Set(all.flatMap((g) => g.categories))].sort();
  const countries = [...new Set(all.flatMap((g) => g.countries))].sort();
  const shown = all.filter((g) => {
    if (search && !g.name.toLowerCase().includes(search.toLowerCase())) return false;
    if (category && !g.categories.includes(category)) return false;
    if (country && !g.countries.includes(country)) return false;
    if (account === 'none') return g.identityId === null;
    if (account.startsWith('kind:'))
      return g.identityId !== null && kindOf.get(g.identityId) === account.slice(5);
    if (account) return g.identityId === account;
    return true;
  });
  const eligibleShown = shown.filter((g) => g.eligible).map((g) => g.destinationId);
  const chosen = all.filter((g) => value.includes(g.destinationId));
  const needCheck = chosen.filter(
    (g) => g.notes.length > 0 && g.notes.some((n) => !n.startsWith('No posting account')),
  ).length;
  const num = (k: 'maxPerCampaign' | 'maxPer24h' | 'maxPerBatch') => (
    <Field
      label={t(`limit.${k}`)}
      hint={limits ? t('upTo', { n: limits[k] }) : t('notConfiguredShort')}
    >
      {(p) => (
        <Input
          {...p}
          type="number"
          min={1}
          max={limits?.[k]}
          value={groupOptions[k] ?? ''}
          onChange={(e) => {
            set(k, e.target.value ? Math.max(1, Math.floor(Number(e.target.value))) : null);
          }}
        />
      )}
    </Field>
  );
  return (
    <fieldset className="flex flex-col gap-3 rounded-lg border border-line p-3">
      <legend className="px-1 text-sm font-medium">{t('pickerTitle')}</legend>
      <p className="text-xs text-muted">{t('pickerHelp')}</p>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <Check
          checked={groupOptions.includeFacebook}
          onChange={(v) => {
            run({ ...groupOptions, includeFacebook: v });
          }}
          label={t('includeFacebook', { n: options.groupCount.facebook_group })}
        />
        <Check
          checked={groupOptions.includeLinkedin}
          onChange={(v) => {
            run({ ...groupOptions, includeLinkedin: v });
          }}
          label={t('includeLinkedin', { n: options.groupCount.linkedin_group })}
        />
        <Check
          checked={groupOptions.excludePublished}
          onChange={(v) => {
            run({ ...groupOptions, excludePublished: v });
          }}
          label={t('excludePublished')}
        />
      </div>
      <div className="flex flex-wrap gap-1">
        {(['manual', 'ai', 'eligible'] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={groupOptions.mode === m}
            disabled={!contentId}
            onClick={() => {
              run({ ...groupOptions, mode: m });
            }}
            className={cn(
              'rounded-md border px-3 py-1.5 text-sm disabled:opacity-60',
              groupOptions.mode === m ? 'border-primary bg-primary text-primary-fg' : 'border-line',
            )}
          >
            {m === 'ai' ? <Sparkles className="me-1 inline size-4" aria-hidden /> : null}
            {t(`mode.${m}`)}
          </button>
        ))}
      </div>
      {!contentId ? <p className="text-xs text-muted">{t('chooseContentFirst')}</p> : null}
      {!limits ? <p className="text-xs text-warning">{t('notConfigured')}</p> : null}
      <div className="grid gap-3 sm:grid-cols-3">
        {num('maxPerCampaign')}
        {num('maxPer24h')}
        {num('maxPerBatch')}
      </div>
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <ProblemNote error={find.error} />
      {find.isPending ? <p className="text-sm text-muted">{t('finding')}</p> : null}
      {r ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-muted">
            {r.aiUsed
              ? t('scoredByAi', { min: r.minScore })
              : t('scoredByKeywords', { min: r.minScore })}
            {r.aiNote ? ` ${r.aiNote}` : ''}
          </p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <Field label={t('search')}>
              {(p) => (
                <Input
                  {...p}
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                  }}
                />
              )}
            </Field>
            <Field label={t('categories')}>
              {(p) => (
                <Select
                  {...p}
                  value={category}
                  onChange={(e) => {
                    setCategory(e.target.value);
                  }}
                >
                  <option value="">{t('allCategories')}</option>
                  {categories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('countries')}>
              {(p) => (
                <Select
                  {...p}
                  value={country}
                  onChange={(e) => {
                    setCountry(e.target.value);
                  }}
                >
                  <option value="">{t('allCountries')}</option>
                  {countries.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('account')}>
              {(p) => (
                <Select
                  {...p}
                  value={account}
                  onChange={(e) => {
                    setAccount(e.target.value);
                  }}
                >
                  <option value="">{t('allAccounts')}</option>
                  <option value="kind:facebook_profile">{t('destination.facebook_profile')}</option>
                  <option value="kind:facebook_page">{t('destination.facebook_page')}</option>
                  <option value="kind:linkedin_profile">{t('destination.linkedin_profile')}</option>
                  <option value="none">{t('noAccount')}</option>
                  {(identities.data ?? []).map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="me-auto text-sm font-medium" aria-live="polite">
              {t('selectedOf', { n: value.length, total: all.length })}
            </p>
            <Button
              size="sm"
              variant="secondary"
              disabled={eligibleShown.length === 0}
              onClick={() => {
                onChange([...new Set([...value, ...eligibleShown])]);
              }}
            >
              {t('selectEligible', { n: eligibleShown.length })}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={value.length === 0}
              onClick={() => {
                onChange(
                  shown.length === all.length
                    ? []
                    : value.filter((id) => !shown.some((g) => g.destinationId === id)),
                );
              }}
            >
              {t('deselectAll')}
            </Button>
          </div>
          {needCheck > 0 ? (
            <p className="text-xs text-warning">{t('checkBeforeConfirm', { n: needCheck })}</p>
          ) : null}
          <ul className="flex max-h-80 flex-col divide-y divide-line overflow-y-auto rounded-lg border border-line">
            {shown.length === 0 ? <li className="p-3 text-sm text-muted">{t('noMatch')}</li> : null}
            {shown.map((g) => (
              <li key={g.destinationId} className="flex items-start gap-2 p-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-primary"
                  aria-label={g.name}
                  disabled={!g.eligible}
                  checked={value.includes(g.destinationId)}
                  onChange={(e) => {
                    onChange(
                      e.target.checked
                        ? [...value, g.destinationId]
                        : value.filter((x) => x !== g.destinationId),
                    );
                  }}
                />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {g.name}{' '}
                    <span className="text-xs font-normal text-muted">{t(`kind.${g.kind}`)}</span>
                  </p>
                  <p className="text-xs text-muted">
                    {g.identityName ? t('postsAs', { name: g.identityName }) : t('postsAsNobody')}
                    {g.categories.length ? ` · ${g.categories.join(', ')}` : ''}
                  </p>
                  {g.exclusion ? <p className="text-xs text-danger">{g.exclusion}</p> : null}
                  {g.reason ? <p className="text-xs text-muted">{g.reason}</p> : null}
                  {g.notes.map((n) => (
                    <p key={n} className="text-xs text-warning">
                      {n}
                    </p>
                  ))}
                </div>
                <Badge tone={g.recommended ? 'success' : g.eligible ? 'neutral' : 'danger'}>
                  {String(g.score)}
                </Badge>
              </li>
            ))}
          </ul>
        </div>
      ) : contentId ? (
        <Button
          size="sm"
          variant="secondary"
          busy={find.isPending}
          onClick={() => {
            find.mutate(groupOptions);
          }}
        >
          <Sparkles className="size-4" aria-hidden />
          {t('findGroups')}
        </Button>
      ) : null}
    </fieldset>
  );
}

/**
 * Library auto-schedule (ADR 0056): more library posts to post in turn on this repeat, one per
 * run, after the chosen post.
 */
function RotationPicker({
  contents,
  first,
  value,
  onChange,
  error,
}: {
  contents: SocialContentView[];
  first: SocialContentView | null;
  value: string[];
  onChange: (v: string[]) => void;
  error?: string | undefined;
}) {
  const t = useTranslations('socialManage');
  const others = contents.filter((c) => c.status !== 'archived' && c.id !== first?.id);
  const order = [first, ...value.map((id) => contents.find((c) => c.id === id))].filter(
    (c): c is SocialContentView => Boolean(c),
  );
  return (
    <fieldset className="flex flex-col gap-2 rounded-lg border border-line p-3">
      <legend className="px-1 text-sm font-medium">{t('rotationTitle')}</legend>
      <p className="text-xs text-muted">{t('rotationHelp')}</p>
      {others.length === 0 ? (
        <p className="text-sm text-muted">{t('rotationNone')}</p>
      ) : (
        <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto">
          {others.map((c) => (
            <li key={c.id}>
              <Check
                checked={value.includes(c.id)}
                onChange={(on) => {
                  onChange(on ? [...value, c.id] : value.filter((x) => x !== c.id));
                }}
                label={c.title}
              />
            </li>
          ))}
        </ul>
      )}
      {value.length > 0 && order.length > 1 ? (
        <ol className="list-decimal ps-5 text-xs text-muted">
          {order.map((c) => (
            <li key={c.id}>{c.title}</li>
          ))}
        </ol>
      ) : null}
      {value.length > 0 ? <p className="text-xs text-muted">{t('rotationRepeat')}</p> : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
    </fieldset>
  );
}
