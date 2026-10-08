'use client';

import type { CandidateDetail } from '@flydesk/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  CalendarPlus,
  Check,
  Clock,
  Pencil,
  Plus,
  TriangleAlert,
  Video,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import {
  CandidateDialog,
  InterviewDialog,
  OutcomeDialog,
  useCriterionLabel,
  useJobs,
  useRecruitmentOptions,
  useRefreshRecruitment,
  useStageLabel,
} from '../recruitment/shared';
import { CandidateDocuments } from '../recruitment/documents';
import { ReminderButton } from '../recruitment/reminder';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

type Application = CandidateDetail['applications'][number];

export function CandidatePage({ id }: { id: string }) {
  const t = useTranslations('recruitment');
  const [editing, setEditing] = useState(false);
  const detail = useQuery({
    queryKey: ['recruitment', 'candidate', id],
    queryFn: () => api<CandidateDetail>(`/recruitment/candidates/${id}`),
    retry: false,
  });
  const c = detail.data;
  return (
    <Page
      title={c?.fullName ?? t('candidate')}
      permission="candidate.read"
      actions={
        c ? (
          <Button
            variant="secondary"
            onClick={() => {
              setEditing(true);
            }}
          >
            <Pencil className="size-4" aria-hidden />
            {t('editCandidate')}
          </Button>
        ) : null
      }
    >
      <Link
        href="/recruitment?tab=candidates"
        className="-mt-3 flex w-fit items-center gap-1 text-sm text-link"
      >
        <ArrowLeft className="size-4 rtl:-scale-x-100" aria-hidden />
        {t('candidates')}
      </Link>
      {detail.isPending ? (
        <Spinner />
      ) : detail.error ? (
        <ProblemNote error={detail.error} />
      ) : c ? (
        <div className="grid gap-5 lg:grid-cols-[20rem_1fr]">
          <div className="flex flex-col gap-5">
            <Profile c={c} />
            <CandidateDocuments c={c} />
          </div>
          <div className="flex flex-col gap-5">
            <Applications c={c} />
          </div>
        </div>
      ) : null}
      {editing && c ? (
        <CandidateDialog
          candidate={c}
          onClose={() => {
            setEditing(false);
          }}
        />
      ) : null}
    </Page>
  );
}

function Profile({ c }: { c: CandidateDetail }) {
  const t = useTranslations('recruitment');
  const dates = useDates();
  const rows: [string, string | null, boolean?][] = [
    [t('phone'), c.phone, true],
    [t('email'), c.email, true],
    [t('nationality'), c.nationality],
    [t('currentLocation'), c.currentLocation],
    [t('uaeVisaStatus'), c.uaeVisaStatus],
    [t('noticePeriod'), c.noticePeriod],
    [
      t('expectedSalary'),
      c.expectedSalaryHidden
        ? t('salaryHidden')
        : c.expectedSalary === null
          ? null
          : c.expectedSalary.toLocaleString('en-AE'),
    ],
    [t('source'), t(`source_${c.source}` as 'source_other')],
    [t('owner'), c.owner?.name ?? null],
  ];
  return (
    <Card className="flex h-fit flex-col gap-4">
      {c.duplicates.length > 0 ? (
        <div role="note" className="rounded-lg border border-line bg-surface2 p-3 text-sm">
          <p className="flex items-center gap-1 font-medium text-warning">
            <TriangleAlert className="size-4" aria-hidden />
            {t('duplicates')}
          </p>
          <ul className="mt-1">
            {c.duplicates.map((d) => (
              <li key={d.id}>
                <Link
                  href={`/recruitment/candidates/${d.id}`}
                  className="text-link hover:underline"
                >
                  {d.fullName}
                </Link>{' '}
                <span className="text-muted">({t(`matchedOn_${d.matchedOn}`)})</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm lg:grid-cols-1">
        {rows.map(([label, value, ltr]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="break-words">
              {ltr && value ? <bdi dir="ltr">{value}</bdi> : (value ?? t('none'))}
            </dd>
          </div>
        ))}
      </dl>
      {c.tags.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {c.tags.map((tag) => (
            <Badge key={tag}>{tag}</Badge>
          ))}
        </div>
      ) : null}
      {c.summary ? <p className="text-sm whitespace-pre-wrap">{c.summary}</p> : null}
      <p className="text-xs text-muted">{dates.dateTime(c.createdAt)}</p>
    </Card>
  );
}

function Applications({ c }: { c: CandidateDetail }) {
  const t = useTranslations('recruitment');
  const jobs = useJobs();
  const refresh = useRefreshRecruitment();
  const notify = useToast();
  const [jobId, setJobId] = useState('');
  const taken = new Set(c.applications.map((a) => a.job.id));
  const others = (jobs.data ?? []).filter((j) => j.status === 'open' && !taken.has(j.id));
  const apply = useMutation({
    mutationFn: () => api(`/recruitment/candidates/${c.id}/applications`, { body: { jobId } }),
    onSuccess: async () => {
      const title = others.find((j) => j.id === jobId)?.title ?? '';
      setJobId('');
      await refresh();
      notify(t('applied', { job: title }));
    },
  });
  return (
    <section aria-labelledby="apps" className="flex flex-col gap-3">
      <h2 id="apps" className="text-lg font-semibold">
        {t('applications')}
      </h2>
      {c.applications.map((a) => (
        <ApplicationPanel key={a.id} a={a} candidateName={c.fullName} />
      ))}
      <Card className="flex flex-wrap items-end gap-2">
        {others.length === 0 ? (
          <p className="text-sm text-muted">{t('noOtherJobs')}</p>
        ) : (
          <>
            <Select
              aria-label={t('applyAnother')}
              value={jobId}
              onChange={(e) => {
                setJobId(e.target.value);
              }}
              className="w-auto min-w-48 flex-1"
            >
              <option value="">{t('applyAnother')}…</option>
              {others.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.title}
                </option>
              ))}
            </Select>
            <Button
              disabled={!jobId}
              busy={apply.isPending}
              onClick={() => {
                apply.mutate();
              }}
            >
              <Plus className="size-4" aria-hidden />
              {t('applyTo')}
            </Button>
          </>
        )}
        {apply.error ? (
          <div className="w-full">
            <ProblemNote error={apply.error} />
          </div>
        ) : null}
      </Card>
    </section>
  );
}

function ApplicationPanel({ a, candidateName }: { a: Application; candidateName: string }) {
  const t = useTranslations('recruitment');
  const stage = useStageLabel();
  const jobs = useJobs();
  const options = useRecruitmentOptions();
  const refresh = useRefreshRecruitment();
  const notify = useToast();
  const dates = useDates();
  const [dialog, setDialog] = useState<'outcome' | 'interview' | null>(null);
  const stages = jobs.data?.find((j) => j.id === a.job.id)?.stages ?? [a.stage];
  const active = a.outcome === 'active';
  const move = useMutation({
    mutationFn: (to: string) =>
      api(`/recruitment/applications/${a.id}/stage`, { body: { stage: to } }),
    onSuccess: async (_, to) => {
      await refresh();
      notify(t('moved', { stage: stage(to) }));
    },
  });
  const reopen = useMutation({
    mutationFn: () =>
      api(`/recruitment/applications/${a.id}/outcome`, { body: { outcome: 'active' } }),
    onSuccess: async () => {
      await refresh();
      notify(t('outcomeSaved'));
    },
  });
  const nextRound = t('roundN', { n: a.interviews.length + 1 });
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link
            href={`/recruitment/jobs/${a.job.id}`}
            className="font-medium text-link hover:underline"
          >
            {a.job.title}
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
            {active ? (
              <Badge tone="primary">{stage(a.stage)}</Badge>
            ) : (
              <Badge tone={a.outcome === 'hired' ? 'success' : 'neutral'}>
                {t(`outcome_${a.outcome}`)}
              </Badge>
            )}
            <span className="text-muted">
              {t('inStageSince', { time: dates.relative(a.stageChangedAt) })}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {active ? (
            <>
              <Select
                aria-label={t('moveTo')}
                value=""
                disabled={move.isPending}
                onChange={(e) => {
                  if (e.target.value) move.mutate(e.target.value);
                }}
                className="h-8 w-auto text-sm"
              >
                <option value="">{t('moveTo')}…</option>
                {stages
                  .filter((s) => s !== a.stage)
                  .map((s) => (
                    <option key={s} value={s}>
                      {stage(s)}
                    </option>
                  ))}
              </Select>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setDialog('interview');
                }}
              >
                <CalendarPlus className="size-4" aria-hidden />
                {t('schedule')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setDialog('outcome');
                }}
              >
                {t('closeApplication')}
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              busy={reopen.isPending}
              onClick={() => {
                reopen.mutate();
              }}
            >
              {t('reopen')}
            </Button>
          )}
        </div>
      </div>
      <ProblemNote error={move.error ?? reopen.error} />

      <div>
        <h3 className="mb-2 text-sm font-medium">{t('interviewsFor')}</h3>
        {a.interviews.length === 0 ? (
          <p className="text-sm text-muted">{t('noInterviewsYet')}</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {a.interviews.map((iv) => (
              <InterviewSummary key={iv.id} iv={iv} candidate={a.candidate} />
            ))}
          </ul>
        )}
      </div>

      <details className="text-sm">
        <summary className="cursor-pointer font-medium">{t('history')}</summary>
        <ol className="mt-2 flex flex-col gap-2 border-s border-line ps-4">
          {[...a.events].reverse().map((e, i) => (
            <li key={`${e.at}-${String(i)}`}>
              <p>
                {e.outcome
                  ? t('event_outcome', { outcome: t(`outcome_${e.outcome}` as 'outcome_active') })
                  : e.fromStage && e.toStage
                    ? t('event_moved', { from: stage(e.fromStage), to: stage(e.toStage) })
                    : e.toStage
                      ? t('event_created', { stage: stage(e.toStage) })
                      : null}
                {e.note ? <span className="block text-muted">{e.note}</span> : null}
              </p>
              <p className="text-xs text-muted">
                {dates.dateTime(e.at)} ·{' '}
                {e.actor === null ? t('viaCareersPage') : t('by', { name: e.actor })}
              </p>
            </li>
          ))}
        </ol>
      </details>

      {dialog === 'outcome' ? (
        <OutcomeDialog
          applicationId={a.id}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === 'interview' && options.data ? (
        <InterviewDialog
          applicationId={a.id}
          candidateName={candidateName}
          defaultRound={nextRound}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
    </Card>
  );
}

function InterviewSummary({
  iv,
  candidate,
}: {
  iv: Application['interviews'][number];
  candidate: Application['candidate'];
}) {
  const t = useTranslations('recruitment');
  const criterion = useCriterionLabel();
  const dates = useDates();
  return (
    <li className="rounded-lg border border-line p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">
          {iv.round} · {dates.dateTime(iv.startsAt)}
        </p>
        <Badge
          tone={
            iv.status === 'completed'
              ? 'success'
              : iv.status === 'scheduled'
                ? 'primary'
                : 'neutral'
          }
        >
          {t(`iv_${iv.status}`)}
        </Badge>
      </div>
      <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted">
        {iv.mode === 'video' ? <Video className="size-4" aria-hidden /> : null}
        {t(`mode_${iv.mode}`)}
        {iv.location ? ` · ${iv.location}` : ''}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <ReminderButton iv={iv} candidate={candidate} />
        {iv.reminderSentAt ? (
          <span className="text-xs text-muted">
            {t('remindedAt', { time: dates.dateTime(iv.reminderSentAt) })}
          </span>
        ) : null}
      </div>
      <ul className="mt-2 flex flex-wrap gap-2 text-xs">
        {iv.panel.map((p) => (
          <li key={p.id} className="flex items-center gap-1 rounded-full bg-surface2 px-2 py-0.5">
            {p.submitted ? (
              <Check className="size-3.5 text-success" aria-label={t('submitted')} />
            ) : (
              <Clock className="size-3.5 text-muted" aria-label={t('pending')} />
            )}
            {p.name}
          </li>
        ))}
      </ul>
      {iv.scorecards.map((s) => (
        <div key={s.id} className="mt-3 rounded-lg bg-surface2 p-3 text-sm">
          <p className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">{s.interviewer.name}</span>
            <Badge tone={s.recommendation.endsWith('yes') ? 'success' : 'danger'}>
              {t(`rec_${s.recommendation}`)}
            </Badge>
          </p>
          <ul className="mt-2 grid gap-1 sm:grid-cols-2">
            {s.ratings.map((r) => (
              <li key={r.criterion}>
                {t('scoreOf', { criterion: criterion(r.criterion), score: r.score })}
              </li>
            ))}
          </ul>
          {s.comments ? <p className="mt-2 whitespace-pre-wrap">{s.comments}</p> : null}
        </div>
      ))}
    </li>
  );
}
