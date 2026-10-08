'use client';

import type { ApplicationCard, JobSummary } from '@flydesk/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  BriefcaseBusiness,
  CalendarClock,
  MapPin,
  Pencil,
  Plus,
  Search,
  ExternalLink,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import {
  CandidateDialog,
  JobDialog,
  useJobs,
  useRecruitmentOptions,
  useRefreshRecruitment,
  useStageLabel,
} from '../recruitment/shared';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

const JOB_TONE = {
  open: 'success',
  draft: 'neutral',
  on_hold: 'warning',
  closed: 'neutral',
} as const;

export function RecruitmentPage() {
  const t = useTranslations('recruitment');
  const params = useSearchParams();
  const router = useRouter();
  const tab = params.get('tab') === 'candidates' ? 'candidates' : 'jobs';
  const options = useRecruitmentOptions();
  const [dialog, setDialog] = useState<'job' | 'candidate' | null>(null);

  return (
    <Page
      title={t('title')}
      permission="candidate.read"
      actions={
        <div className="flex flex-wrap gap-2">
          <a
            href="/careers"
            target="_blank"
            rel="noopener"
            className="inline-flex h-10 items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-link hover:bg-surface2"
          >
            <ExternalLink className="size-4" aria-hidden />
            {t('careersPage')}
          </a>
          {options.data?.canManageJobs ? (
            <Button
              variant="secondary"
              onClick={() => {
                setDialog('job');
              }}
            >
              <BriefcaseBusiness className="size-4" aria-hidden />
              {t('newJob')}
            </Button>
          ) : null}
          <Button
            onClick={() => {
              setDialog('candidate');
            }}
          >
            <Plus className="size-4" aria-hidden />
            {t('addCandidate')}
          </Button>
        </div>
      }
    >
      <div role="tablist" aria-label={t('title')} className="flex gap-1 border-b border-line">
        {(['jobs', 'candidates'] as const).map((k) => (
          <button
            key={k}
            role="tab"
            type="button"
            aria-selected={tab === k}
            onClick={() => {
              router.replace(k === 'jobs' ? '/recruitment' : '/recruitment?tab=candidates');
            }}
            className={cn(
              '-mb-px border-b-2 px-4 py-2 text-sm font-medium',
              tab === k
                ? 'border-primary text-link'
                : 'border-transparent text-muted hover:text-text',
            )}
          >
            {t(k)}
          </button>
        ))}
      </div>
      <div role="tabpanel">
        {tab === 'jobs' ? (
          <JobsList canManage={options.data?.canManageJobs ?? false} />
        ) : (
          <CandidatesList />
        )}
      </div>
      {dialog === 'job' ? (
        <JobDialog
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === 'candidate' ? (
        <CandidateDialog
          onClose={() => {
            setDialog(null);
          }}
          onCreated={(id) => {
            router.push(`/recruitment/candidates/${id}`);
          }}
        />
      ) : null}
    </Page>
  );
}

function JobsList({ canManage }: { canManage: boolean }) {
  const t = useTranslations('recruitment');
  const jobs = useJobs();
  if (jobs.isPending) return <Spinner />;
  if (jobs.error) return <ProblemNote error={jobs.error} />;
  if (jobs.data.length === 0)
    return <p className="text-muted">{canManage ? t('noJobsManager') : t('noJobs')}</p>;
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {jobs.data.map((j) => (
        <Link key={j.id} href={`/recruitment/jobs/${j.id}`} className="group">
          <Card className="flex h-full flex-col gap-3 transition group-hover:border-primary">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate font-medium">{j.title}</p>
                <p className="mt-0.5 text-sm text-muted">
                  {[j.department?.name, t(`type_${j.employmentType}`)].filter(Boolean).join(' · ')}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <Badge tone={JOB_TONE[j.status]}>{t(`job_${j.status}`)}</Badge>
                {j.careersVisible && j.status === 'open' ? (
                  <Badge tone="success">{t('onCareers')}</Badge>
                ) : null}
              </div>
            </div>
            {j.location ? (
              <p className="flex items-center gap-1 text-sm text-muted">
                <MapPin className="size-4" aria-hidden />
                {j.location}
              </p>
            ) : null}
            <div className="mt-auto flex flex-wrap gap-x-4 gap-y-1 text-sm">
              <span>{t('openings', { count: j.openings })}</span>
              <span className="text-link">{t('activeCount', { count: j.counts.active })}</span>
              <span className="text-success">{t('hiredCount', { count: j.counts.hired })}</span>
            </div>
          </Card>
        </Link>
      ))}
    </div>
  );
}

function CandidatesList() {
  const t = useTranslations('recruitment');
  const stage = useStageLabel();
  const dates = useDates();
  const [search, setSearch] = useState('');
  const [outcome, setOutcome] = useState('active');
  const q = search.trim();
  const list = useQuery({
    queryKey: ['recruitment', 'applications', { outcome, q }],
    queryFn: () =>
      api<ApplicationCard[]>(
        `/recruitment/applications?${new URLSearchParams({
          outcome,
          ...(q ? { search: q } : {}),
        }).toString()}`,
      ),
  });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-0 flex-1 basis-60">
          <Search
            className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <Input
            type="search"
            aria-label={t('search')}
            placeholder={t('search')}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
            }}
            className="ps-9"
          />
        </div>
        <Select
          aria-label={t('showOutcome')}
          value={outcome}
          onChange={(e) => {
            setOutcome(e.target.value);
          }}
          className="w-auto"
        >
          {(['active', 'hired', 'talent_pool', 'rejected', 'withdrawn', 'all'] as const).map(
            (o) => (
              <option key={o} value={o}>
                {t(`outcome_${o}`)}
              </option>
            ),
          )}
        </Select>
      </div>
      {list.isPending ? (
        <Spinner />
      ) : list.error ? (
        <ProblemNote error={list.error} />
      ) : list.data.length === 0 ? (
        <p className="text-muted">{t('noCandidates')}</p>
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-surface2 text-xs text-muted">
              <tr>
                <th className="px-4 py-2 text-start font-medium">{t('candidate')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('job')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('stage')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('nextInterview')}</th>
                <th className="px-4 py-2 text-start font-medium">{t('owner')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.data.map((a) => (
                <tr key={a.id} className="hover:bg-surface2/50">
                  <td className="px-4 py-3">
                    <Link
                      href={`/recruitment/candidates/${a.candidate.id}`}
                      className="font-medium text-link hover:underline"
                    >
                      {a.candidate.fullName}
                    </Link>
                    {a.candidate.phone ? (
                      <p className="text-xs text-muted" dir="ltr">
                        {a.candidate.phone}
                      </p>
                    ) : null}
                  </td>
                  <td className="px-4 py-3">{a.job.title}</td>
                  <td className="px-4 py-3">
                    {a.outcome === 'active' ? (
                      stage(a.stage)
                    ) : (
                      <Badge tone={a.outcome === 'hired' ? 'success' : 'neutral'}>
                        {t(`outcome_${a.outcome}`)}
                      </Badge>
                    )}
                  </td>
                  <td className="px-4 py-3 text-muted">
                    {a.nextInterviewAt ? dates.dateTime(a.nextInterviewAt) : t('none')}
                  </td>
                  <td className="px-4 py-3 text-muted">{a.owner?.name ?? t('none')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}

// ───────────── Job board ─────────────

export function JobBoardPage({ id }: { id: string }) {
  const t = useTranslations('recruitment');
  const router = useRouter();
  const jobs = useJobs();
  const options = useRecruitmentOptions();
  const [dialog, setDialog] = useState<'job' | 'candidate' | null>(null);
  const apps = useQuery({
    queryKey: ['recruitment', 'applications', { jobId: id }],
    queryFn: () => api<ApplicationCard[]>(`/recruitment/applications?jobId=${id}&outcome=active`),
  });
  const job = jobs.data?.find((j) => j.id === id);

  return (
    <Page
      title={job?.title ?? t('job')}
      permission="candidate.read"
      actions={
        job ? (
          <div className="flex flex-wrap gap-2">
            {options.data?.canManageJobs ? (
              <Button
                variant="secondary"
                onClick={() => {
                  setDialog('job');
                }}
              >
                <Pencil className="size-4" aria-hidden />
                {t('editJob')}
              </Button>
            ) : null}
            <Button
              onClick={() => {
                setDialog('candidate');
              }}
            >
              <Plus className="size-4" aria-hidden />
              {t('addCandidate')}
            </Button>
          </div>
        ) : null
      }
    >
      <Link href="/recruitment" className="-mt-3 flex w-fit items-center gap-1 text-sm text-link">
        <ArrowLeft className="size-4 rtl:-scale-x-100" aria-hidden />
        {t('jobs')}
      </Link>
      {jobs.isPending || apps.isPending ? (
        <Spinner />
      ) : jobs.error || apps.error ? (
        <ProblemNote error={jobs.error ?? apps.error} />
      ) : !job ? (
        <p className="text-muted">{t('notFound')}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
            <Badge tone={JOB_TONE[job.status]}>{t(`job_${job.status}`)}</Badge>
            {[job.department?.name, job.location, t('openings', { count: job.openings })]
              .filter(Boolean)
              .join(' · ')}
          </div>
          <Board job={job} apps={apps.data} />
        </>
      )}
      {dialog === 'job' && job ? (
        <JobDialog
          job={job}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === 'candidate' ? (
        <CandidateDialog
          jobId={id}
          onClose={() => {
            setDialog(null);
          }}
          onCreated={(cid) => {
            router.push(`/recruitment/candidates/${cid}`);
          }}
        />
      ) : null}
    </Page>
  );
}

function Board({ job, apps }: { job: JobSummary; apps: ApplicationCard[] }) {
  const stage = useStageLabel();
  return (
    <div className="-mx-4 overflow-x-auto px-4 pb-2 md:mx-0 md:px-0">
      <div className="flex gap-3" style={{ minWidth: `${job.stages.length * 15}rem` }}>
        {job.stages.map((s) => {
          const inStage = apps.filter((a) => a.stage === s);
          return (
            <section
              key={s}
              aria-label={stage(s)}
              className="flex w-60 shrink-0 flex-col gap-2 rounded-xl bg-surface2 p-2"
            >
              <h2 className="flex items-center justify-between px-1 text-sm font-medium">
                {stage(s)}
                <span className="text-xs text-muted">{inStage.length}</span>
              </h2>
              {inStage.map((a) => (
                <ApplicationTile key={a.id} app={a} stages={job.stages} />
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function ApplicationTile({ app, stages }: { app: ApplicationCard; stages: string[] }) {
  const t = useTranslations('recruitment');
  const stage = useStageLabel();
  const dates = useDates();
  const refresh = useRefreshRecruitment();
  const notify = useToast();
  const move = useMutation({
    mutationFn: (to: string) =>
      api(`/recruitment/applications/${app.id}/stage`, { body: { stage: to } }),
    onSuccess: async (_, to) => {
      await refresh();
      notify(t('moved', { stage: stage(to) }));
    },
    onError: (e) => {
      notify(e.message, 'danger');
    },
  });
  return (
    <Card className="flex flex-col gap-2 p-3">
      <Link
        href={`/recruitment/candidates/${app.candidate.id}`}
        className="font-medium text-link hover:underline"
      >
        {app.candidate.fullName}
      </Link>
      <p className="text-xs text-muted">
        {t('inStageSince', { time: dates.relative(app.stageChangedAt) })}
      </p>
      {app.nextInterviewAt ? (
        <p className="flex items-center gap-1 text-xs">
          <CalendarClock className="size-3.5" aria-hidden />
          {dates.dateTime(app.nextInterviewAt)}
        </p>
      ) : null}
      <Select
        aria-label={t('moveTo')}
        value=""
        disabled={move.isPending}
        onChange={(e) => {
          if (e.target.value) move.mutate(e.target.value);
        }}
        className="h-8 text-xs"
      >
        <option value="">{t('moveTo')}…</option>
        {stages
          .filter((s) => s !== app.stage)
          .map((s) => (
            <option key={s} value={s}>
              {stage(s)}
            </option>
          ))}
      </Select>
    </Card>
  );
}
