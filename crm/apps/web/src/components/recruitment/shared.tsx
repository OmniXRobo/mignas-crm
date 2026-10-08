'use client';

import {
  type CandidateDetail,
  DEFAULT_CRITERIA,
  type InterviewView,
  type JobSummary,
  type RecruitmentOptions,
  type ScorecardView,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { type SyntheticEvent, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { isoToZonedInput, useDates, zonedInputToIso } from '@/lib/format';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

const textarea =
  'min-h-24 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-text placeholder:text-muted focus:border-primary focus:outline-none aria-invalid:border-danger';

export function TextArea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={cn(textarea, props.className)} />;
}

// ───────────── Data ─────────────

export function useRecruitmentOptions(enabled = true) {
  return useQuery({
    queryKey: ['recruitment', 'options'],
    queryFn: () => api<RecruitmentOptions>('/recruitment/options'),
    enabled,
    staleTime: 60_000,
  });
}

export function useJobs(enabled = true) {
  return useQuery({
    queryKey: ['recruitment', 'jobs'],
    queryFn: () => api<JobSummary[]>('/recruitment/jobs'),
    enabled,
  });
}

/** Refresh every recruitment list after a change. */
export function useRefreshRecruitment() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['recruitment'] });
}

// ───────────── Labels ─────────────

/** Default stages are translated; custom stages are shown as typed. */
export function useStageLabel() {
  const t = useTranslations('recruitment');
  return (key: string) => {
    const k = `stage_${key}`;
    return t.has(k) ? t(k) : key.replaceAll('_', ' ');
  };
}

export function useCriterionLabel() {
  const t = useTranslations('recruitment');
  return (key: string) => {
    const k = `crit_${key}`;
    return t.has(k) ? t(k) : key;
  };
}

function fieldError(error: unknown, path: string): string | undefined {
  return error instanceof ApiError ? error.fieldErrors()[path] : undefined;
}

/** Shows the API error unless it was only about fields shown next to their inputs. */
function FormProblem({ error, fields }: { error: unknown; fields: string[] }) {
  if (!error) return null;
  if (error instanceof ApiError) {
    const errs = error.fieldErrors();
    const keys = Object.keys(errs);
    if (keys.length > 0 && keys.every((k) => fields.includes(k))) return null;
  }
  return <ProblemNote error={error} />;
}

function Actions({
  busy,
  onCancel,
  label,
}: {
  busy: boolean;
  onCancel: () => void;
  label?: string;
}) {
  const tc = useTranslations('common');
  return (
    <div className="mt-2 flex justify-end gap-2">
      <Button variant="secondary" onClick={onCancel}>
        {tc('cancel')}
      </Button>
      <Button type="submit" busy={busy}>
        {label ?? tc('save')}
      </Button>
    </div>
  );
}

// ───────────── Job ─────────────

export function JobDialog({ job, onClose }: { job?: JobSummary; onClose: () => void }) {
  const t = useTranslations('recruitment');
  const options = useRecruitmentOptions();
  const refresh = useRefreshRecruitment();
  const notify = useToast();
  const [form, setForm] = useState({
    title: job?.title ?? '',
    departmentKey: job?.department?.key ?? '',
    location: job?.location ?? '',
    employmentType: job?.employmentType ?? 'full_time',
    status: job?.status ?? 'open',
    openings: String(job?.openings ?? 1),
    ownerId: job?.owner?.id ?? '',
    description: job?.description ?? '',
  });
  const [careersVisible, setCareersVisible] = useState(job?.careersVisible ?? false);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        title: form.title,
        departmentKey: form.departmentKey || undefined,
        location: form.location,
        employmentType: form.employmentType,
        status: form.status,
        openings: Number(form.openings) || 1,
        ownerId: form.ownerId || null,
        ...(job ? { stages: job.stages } : {}),
        description: form.description,
        careersVisible,
      };
      return job
        ? api(`/recruitment/jobs/${job.id}`, { method: 'PUT', body })
        : api<{ id: string }>('/recruitment/jobs', { body });
    },
    onSuccess: async () => {
      await refresh();
      notify(t('created'));
      onClose();
    },
  });
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    save.mutate();
  };
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={job ? t('editJob') : t('newJob')}
    >
      {options.isPending ? (
        <Spinner />
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <Field label={t('jobTitle')} error={fieldError(save.error, 'title')}>
            {(p) => <Input {...p} value={form.title} onChange={set('title')} required autoFocus />}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('department')} error={fieldError(save.error, 'departmentKey')}>
              {(p) => (
                <Select {...p} value={form.departmentKey} onChange={set('departmentKey')}>
                  <option value="">{t('noDepartment')}</option>
                  {options.data?.departments.map((d) => (
                    <option key={d.key} value={d.key}>
                      {d.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('location')} error={fieldError(save.error, 'location')}>
              {(p) => <Input {...p} value={form.location} onChange={set('location')} />}
            </Field>
            <Field label={t('employmentType')}>
              {(p) => (
                <Select {...p} value={form.employmentType} onChange={set('employmentType')}>
                  {(['full_time', 'part_time', 'contract', 'internship'] as const).map((v) => (
                    <option key={v} value={v}>
                      {t(`type_${v}`)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('status')}>
              {(p) => (
                <Select {...p} value={form.status} onChange={set('status')}>
                  {(['open', 'draft', 'on_hold', 'closed'] as const).map((v) => (
                    <option key={v} value={v}>
                      {t(`job_${v}`)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('openingsLabel')} error={fieldError(save.error, 'openings')}>
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={1}
                  max={500}
                  inputMode="numeric"
                  value={form.openings}
                  onChange={set('openings')}
                />
              )}
            </Field>
            <Field label={t('owner')} error={fieldError(save.error, 'ownerId')}>
              {(p) => (
                <Select {...p} value={form.ownerId} onChange={set('ownerId')}>
                  <option value="">{t('noOwner')}</option>
                  {options.data?.staff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <Field label={t('description')} error={fieldError(save.error, 'description')}>
            {(p) => <TextArea {...p} value={form.description} onChange={set('description')} />}
          </Field>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-[var(--fd-primary)]"
              checked={careersVisible}
              onChange={(e) => {
                setCareersVisible(e.target.checked);
              }}
            />
            <span>
              <span className="font-medium">{t('showOnCareers')}</span>
              <span className="block text-xs text-muted">
                {t('showOnCareersHint', { url: `${window.location.host}/careers` })}
              </span>
            </span>
          </label>
          <FormProblem
            error={save.error}
            fields={['title', 'departmentKey', 'location', 'openings', 'ownerId', 'description']}
          />
          <Actions busy={save.isPending} onCancel={onClose} />
        </form>
      )}
    </Dialog>
  );
}

// ───────────── Candidate ─────────────

const SOURCES = [
  'walk_in',
  'referral',
  'website',
  'whatsapp',
  'job_board',
  'social_media',
  'agency',
  'other',
] as const;

export function CandidateDialog({
  candidate,
  jobId,
  onClose,
  onCreated,
}: {
  candidate?: CandidateDetail;
  jobId?: string;
  onClose: () => void;
  onCreated?: (id: string) => void;
}) {
  const t = useTranslations('recruitment');
  const options = useRecruitmentOptions();
  const jobs = useJobs(!candidate);
  const refresh = useRefreshRecruitment();
  const notify = useToast();
  const [form, setForm] = useState({
    fullName: candidate?.fullName ?? '',
    phone: candidate?.phone ?? '',
    email: candidate?.email ?? '',
    nationality: candidate?.nationality ?? '',
    currentLocation: candidate?.currentLocation ?? '',
    uaeVisaStatus: candidate?.uaeVisaStatus ?? '',
    noticePeriod: candidate?.noticePeriod ?? '',
    expectedSalary:
      candidate?.expectedSalary === null || candidate?.expectedSalary === undefined
        ? ''
        : String(candidate.expectedSalary),
    source: candidate?.source ?? 'walk_in',
    tags: candidate?.tags.join(', ') ?? '',
    summary: candidate?.summary ?? '',
    jobId: jobId ?? '',
  });
  const canSeePay = options.data?.canSeePay ?? false;
  const save = useMutation({
    mutationFn: () => {
      const body = {
        fullName: form.fullName,
        phone: form.phone.replace(/[\s-]/g, ''),
        email: form.email,
        nationality: form.nationality,
        currentLocation: form.currentLocation,
        uaeVisaStatus: form.uaeVisaStatus,
        noticePeriod: form.noticePeriod,
        // Only people who may see pay send it; otherwise the saved value is left alone.
        ...(canSeePay
          ? { expectedSalary: form.expectedSalary === '' ? null : Number(form.expectedSalary) }
          : {}),
        source: form.source,
        tags: form.tags
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        summary: form.summary,
        ...(!candidate && form.jobId ? { jobId: form.jobId } : {}),
      };
      return candidate
        ? api(`/recruitment/candidates/${candidate.id}`, { method: 'PUT', body }).then(() => ({
            id: candidate.id,
          }))
        : api<{ id: string }>('/recruitment/candidates', { body });
    },
    onSuccess: async (res) => {
      await refresh();
      notify(t('created'));
      onClose();
      onCreated?.(res.id);
    },
  });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
  };
  const err = (k: string) => fieldError(save.error, k);
  const openJobs = (jobs.data ?? []).filter((j) => j.status === 'open');
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={candidate ? t('editCandidate') : t('addCandidate')}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
        className="flex flex-col gap-4"
        noValidate
      >
        <Field label={t('fullName')} error={err('fullName')}>
          {(p) => (
            <Input {...p} value={form.fullName} onChange={set('fullName')} required autoFocus />
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('phone')} error={err('phone')} hint={t('phoneHint')}>
            {(p) => (
              <Input
                {...p}
                type="tel"
                dir="ltr"
                inputMode="tel"
                autoComplete="off"
                value={form.phone}
                onChange={set('phone')}
              />
            )}
          </Field>
          <Field label={t('email')} error={err('email')}>
            {(p) => (
              <Input
                {...p}
                type="email"
                dir="ltr"
                autoComplete="off"
                value={form.email}
                onChange={set('email')}
              />
            )}
          </Field>
          <Field label={t('nationality')} error={err('nationality')}>
            {(p) => <Input {...p} value={form.nationality} onChange={set('nationality')} />}
          </Field>
          <Field label={t('currentLocation')} error={err('currentLocation')}>
            {(p) => <Input {...p} value={form.currentLocation} onChange={set('currentLocation')} />}
          </Field>
          <Field label={t('uaeVisaStatus')} error={err('uaeVisaStatus')}>
            {(p) => <Input {...p} value={form.uaeVisaStatus} onChange={set('uaeVisaStatus')} />}
          </Field>
          <Field label={t('noticePeriod')} error={err('noticePeriod')}>
            {(p) => <Input {...p} value={form.noticePeriod} onChange={set('noticePeriod')} />}
          </Field>
          {canSeePay ? (
            <Field label={t('expectedSalary')} error={err('expectedSalary')}>
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={0}
                  inputMode="numeric"
                  dir="ltr"
                  value={form.expectedSalary}
                  onChange={set('expectedSalary')}
                />
              )}
            </Field>
          ) : null}
          <Field label={t('source')}>
            {(p) => (
              <Select {...p} value={form.source} onChange={set('source')}>
                {SOURCES.map((s) => (
                  <option key={s} value={s}>
                    {t(`source_${s}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Field label={t('tags')} hint={t('tagsHint')} error={err('tags')}>
          {(p) => <Input {...p} value={form.tags} onChange={set('tags')} />}
        </Field>
        <Field label={t('summary')} error={err('summary')}>
          {(p) => <TextArea {...p} value={form.summary} onChange={set('summary')} />}
        </Field>
        {candidate ? null : (
          <Field label={t('applyTo')} error={err('jobId')}>
            {(p) => (
              <Select {...p} value={form.jobId} onChange={set('jobId')}>
                <option value="">{t('noJobChoice')}</option>
                {openJobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.title}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <FormProblem
          error={save.error}
          fields={[
            'fullName',
            'phone',
            'email',
            'nationality',
            'currentLocation',
            'uaeVisaStatus',
            'noticePeriod',
            'expectedSalary',
            'tags',
            'summary',
            'jobId',
          ]}
        />
        <Actions busy={save.isPending} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

// ───────────── Outcome ─────────────

export function OutcomeDialog({
  applicationId,
  onClose,
}: {
  applicationId: string;
  onClose: () => void;
}) {
  const t = useTranslations('recruitment');
  const refresh = useRefreshRecruitment();
  const notify = useToast();
  const [outcome, setOutcome] = useState<'hired' | 'rejected' | 'withdrawn' | 'talent_pool'>(
    'rejected',
  );
  const [reason, setReason] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api(`/recruitment/applications/${applicationId}/outcome`, { body: { outcome, reason } }),
    onSuccess: async () => {
      await refresh();
      notify(t('outcomeSaved'));
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('outcomeTitle')}
      description={t('outcomeHelp')}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
        className="flex flex-col gap-4"
      >
        <fieldset className="flex flex-col gap-2">
          <legend className="sr-only">{t('outcomeTitle')}</legend>
          {(['hired', 'rejected', 'withdrawn', 'talent_pool'] as const).map((o) => (
            <label key={o} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="outcome"
                value={o}
                checked={outcome === o}
                onChange={() => {
                  setOutcome(o);
                }}
                className="accent-primary"
              />
              {t(`outcome_${o}`)}
            </label>
          ))}
        </fieldset>
        <Field label={t('outcomeReason')}>
          {(p) => (
            <TextArea
              {...p}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
              }}
            />
          )}
        </Field>
        <ProblemNote error={save.error} />
        <Actions busy={save.isPending} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

// ───────────── Interview ─────────────

/** Next whole hour tomorrow at 10:00, as a sensible default slot. */
function defaultSlot(timeZone: string): string {
  const tomorrow = isoToZonedInput(new Date(Date.now() + 24 * 3600_000).toISOString(), timeZone);
  return `${tomorrow.slice(0, 10)}T10:00`;
}

export function InterviewDialog({
  applicationId,
  candidateName,
  defaultRound,
  onClose,
}: {
  applicationId: string;
  candidateName: string;
  defaultRound: string;
  onClose: () => void;
}) {
  const t = useTranslations('recruitment');
  const dates = useDates();
  const options = useRecruitmentOptions();
  const refresh = useRefreshRecruitment();
  const notify = useToast();
  const [form, setForm] = useState({
    round: defaultRound,
    startsAt: defaultSlot(dates.timeZone),
    durationMin: '30',
    mode: 'in_person' as 'in_person' | 'video' | 'phone',
    location: '',
    videoUrl: '',
    notes: '',
  });
  const [panel, setPanel] = useState<string[]>([]);
  const save = useMutation({
    mutationFn: () =>
      api<{ id: string }>('/recruitment/interviews', {
        body: {
          applicationId,
          round: form.round,
          startsAt: zonedInputToIso(form.startsAt, dates.timeZone),
          durationMin: Number(form.durationMin) || 30,
          mode: form.mode,
          location: form.mode === 'in_person' ? form.location : '',
          videoUrl: form.mode === 'video' ? form.videoUrl : '',
          panel,
          notes: form.notes,
        },
      }),
    onSuccess: async () => {
      await refresh();
      notify(t('scheduled'));
      onClose();
    },
  });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
  };
  const [local, setLocal] = useState<Record<string, string>>({});
  const err = (k: string) => local[k] ?? fieldError(save.error, k);
  // Checked here first so each missing part gets its own plain message.
  const check = (): boolean => {
    const next: Record<string, string> = {};
    if (form.mode === 'video' && !form.videoUrl.trim()) next.videoUrl = t('videoUrlRequired');
    if (panel.length === 0) next.panel = t('panelRequired');
    setLocal(next);
    return Object.keys(next).length === 0;
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('schedule')}
      description={candidateName}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (check()) save.mutate();
        }}
        className="flex flex-col gap-4"
        noValidate
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('round')} error={err('round')}>
            {(p) => <Input {...p} value={form.round} onChange={set('round')} required />}
          </Field>
          <Field
            label={t('startsAt')}
            error={err('startsAt')}
            hint={t('timeZoneHint', { zone: dates.timeZone })}
          >
            {(p) => (
              <Input
                {...p}
                type="datetime-local"
                value={form.startsAt}
                onChange={set('startsAt')}
                required
              />
            )}
          </Field>
          <Field label={t('duration')} error={err('durationMin')}>
            {(p) => (
              <Select {...p} value={form.durationMin} onChange={set('durationMin')}>
                {[15, 30, 45, 60, 90, 120].map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('mode')}>
            {(p) => (
              <Select {...p} value={form.mode} onChange={set('mode')}>
                {(['in_person', 'video', 'phone'] as const).map((m) => (
                  <option key={m} value={m}>
                    {t(`mode_${m}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        {form.mode === 'in_person' ? (
          <Field label={t('location')} error={err('location')}>
            {(p) => <Input {...p} value={form.location} onChange={set('location')} />}
          </Field>
        ) : null}
        {form.mode === 'video' ? (
          <Field label={t('videoUrl')} error={err('videoUrl')}>
            {(p) => (
              <Input
                {...p}
                type="url"
                dir="ltr"
                placeholder="https://"
                value={form.videoUrl}
                onChange={set('videoUrl')}
              />
            )}
          </Field>
        ) : null}
        <fieldset
          className="flex flex-col gap-2"
          aria-invalid={err('panel') ? true : undefined}
          aria-describedby="panel-help"
        >
          <legend className="mb-1 text-sm font-medium">{t('panel')}</legend>
          <p id="panel-help" className={cn('text-sm', err('panel') ? 'text-danger' : 'text-muted')}>
            {err('panel') ?? t('panelHint')}
          </p>
          {options.isPending ? (
            <Spinner />
          ) : (
            <div className="grid max-h-48 gap-1 overflow-y-auto rounded-lg border border-line p-2 sm:grid-cols-2">
              {options.data?.staff.map((s) => (
                <label key={s.id} className="flex items-center gap-2 rounded px-1 py-1 text-sm">
                  <input
                    type="checkbox"
                    className="accent-primary"
                    checked={panel.includes(s.id)}
                    onChange={(e) => {
                      setPanel((xs) =>
                        e.target.checked ? [...xs, s.id] : xs.filter((x) => x !== s.id),
                      );
                    }}
                  />
                  {s.name}
                </label>
              ))}
            </div>
          )}
        </fieldset>
        <Field label={t('interviewNotes')} error={err('notes')}>
          {(p) => <TextArea {...p} value={form.notes} onChange={set('notes')} />}
        </Field>
        <FormProblem
          error={save.error}
          fields={['round', 'startsAt', 'durationMin', 'location', 'videoUrl', 'panel', 'notes']}
        />
        <Actions busy={save.isPending} onCancel={onClose} label={t('schedule')} />
      </form>
    </Dialog>
  );
}

export function RescheduleDialog({
  interview,
  onClose,
}: {
  interview: InterviewView;
  onClose: () => void;
}) {
  const t = useTranslations('recruitment');
  const dates = useDates();
  const refresh = useRefreshRecruitment();
  const notify = useToast();
  const [startsAt, setStartsAt] = useState(isoToZonedInput(interview.startsAt, dates.timeZone));
  const save = useMutation({
    mutationFn: () =>
      api(`/recruitment/interviews/${interview.id}`, {
        method: 'PATCH',
        body: { startsAt: zonedInputToIso(startsAt, dates.timeZone) },
      }),
    onSuccess: async () => {
      await refresh();
      notify(t('rescheduled'));
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('reschedule')}
      description={`${interview.candidate.fullName} · ${interview.round}`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
        className="flex flex-col gap-4"
      >
        <Field label={t('startsAt')} hint={t('timeZoneHint', { zone: dates.timeZone })}>
          {(p) => (
            <Input
              {...p}
              type="datetime-local"
              value={startsAt}
              onChange={(e) => {
                setStartsAt(e.target.value);
              }}
              required
            />
          )}
        </Field>
        <ProblemNote error={save.error} />
        <Actions busy={save.isPending} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

// ───────────── Scorecard ─────────────

export function ScorecardDialog({
  interview,
  onClose,
}: {
  interview: InterviewView;
  onClose: () => void;
}) {
  const t = useTranslations('recruitment');
  const mine = useQuery({
    queryKey: ['recruitment', 'my-scorecard', interview.id],
    queryFn: () =>
      api<ScorecardView | null>(`/recruitment/interviews/${interview.id}/my-scorecard`),
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('scorecard')}
      description={`${interview.candidate.fullName} · ${interview.job.title} · ${interview.round}`}
    >
      {mine.isPending ? (
        <Spinner />
      ) : (
        <ScorecardForm interview={interview} existing={mine.data ?? null} onClose={onClose} />
      )}
    </Dialog>
  );
}

function ScorecardForm({
  interview,
  existing,
  onClose,
}: {
  interview: InterviewView;
  existing: ScorecardView | null;
  onClose: () => void;
}) {
  const t = useTranslations('recruitment');
  const tc = useTranslations('common');
  const criterion = useCriterionLabel();
  const refresh = useRefreshRecruitment();
  const notify = useToast();
  const criteria = existing?.ratings.map((r) => r.criterion) ?? [...DEFAULT_CRITERIA];
  const [scores, setScores] = useState<Record<string, number>>(
    Object.fromEntries((existing?.ratings ?? []).map((r) => [r.criterion, r.score])),
  );
  const [recommendation, setRecommendation] = useState(existing?.recommendation ?? '');
  const [comments, setComments] = useState(existing?.comments ?? '');
  const complete = recommendation !== '' && criteria.every((c) => scores[c]);
  const save = useMutation({
    mutationFn: () =>
      api(`/recruitment/interviews/${interview.id}/scorecard`, {
        method: 'PUT',
        body: {
          recommendation,
          ratings: criteria.map((c) => ({ criterion: c, score: scores[c] })),
          comments,
        },
      }),
    onSuccess: async () => {
      await refresh();
      notify(t('scorecardSaved'));
      onClose();
    },
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
      className="flex flex-col gap-4"
    >
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-medium">{t('ratings')}</legend>
        {criteria.map((c) => (
          <div
            key={c}
            role="radiogroup"
            aria-label={criterion(c)}
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <span className="text-sm">{criterion(c)}</span>
            <div className="flex gap-1">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  role="radio"
                  aria-checked={scores[c] === n}
                  aria-label={t('scoreOf', { criterion: criterion(c), score: n })}
                  onClick={() => {
                    setScores((s) => ({ ...s, [c]: n }));
                  }}
                  className={cn(
                    'size-9 rounded-lg border text-sm font-medium',
                    scores[c] === n
                      ? 'border-primary bg-primary text-primary-fg'
                      : 'border-line bg-surface hover:bg-surface2',
                  )}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
        ))}
      </fieldset>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">{t('recommendation')}</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {(['strong_yes', 'yes', 'no', 'strong_no'] as const).map((r) => (
            <label
              key={r}
              className={cn(
                'flex cursor-pointer items-center justify-center rounded-lg border px-2 py-2 text-sm',
                recommendation === r
                  ? 'border-primary bg-surface2 font-medium text-link'
                  : 'border-line',
              )}
            >
              <input
                type="radio"
                name="recommendation"
                value={r}
                checked={recommendation === r}
                onChange={() => {
                  setRecommendation(r);
                }}
                className="sr-only"
              />
              {t(`rec_${r}`)}
            </label>
          ))}
        </div>
      </fieldset>
      <Field label={t('comments')}>
        {(p) => (
          <TextArea
            {...p}
            value={comments}
            onChange={(e) => {
              setComments(e.target.value);
            }}
          />
        )}
      </Field>
      <ProblemNote error={save.error} />
      <div className="mt-2 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          {tc('cancel')}
        </Button>
        <Button type="submit" busy={save.isPending} disabled={!complete}>
          {tc('save')}
        </Button>
      </div>
    </form>
  );
}
