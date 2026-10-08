'use client';

import type { InterviewView } from '@flydesk/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Check, Clock, MapPin, Phone, Video } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { RescheduleDialog, ScorecardDialog, useRefreshRecruitment } from '../recruitment/shared';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { Switch } from '../ui/switch';

const DAY = 24 * 3600_000;

type Dialog = { kind: 'scorecard' | 'reschedule'; interview: InterviewView } | null;

export function InterviewsPage() {
  const t = useTranslations('recruitment');
  const me = useMe();
  const dates = useDates();
  const canRead = me.can('candidate.read');
  const [period, setPeriod] = useState<'upcoming' | 'past'>('upcoming');
  const [mine, setMine] = useState(!canRead);
  const [dialog, setDialog] = useState<Dialog>(null);
  // Window edges are rounded to the hour so the query key stays stable between renders.
  const range = useMemo(() => {
    const hour = Math.floor(Date.now() / 3600_000) * 3600_000;
    return period === 'upcoming'
      ? { from: new Date(hour - 12 * 3600_000), to: new Date(hour + 60 * DAY) }
      : { from: new Date(hour - 30 * DAY), to: new Date(hour) };
  }, [period]);
  const list = useQuery({
    queryKey: ['recruitment', 'interviews', { period, mine, from: range.from.toISOString() }],
    queryFn: () =>
      api<InterviewView[]>(
        `/recruitment/interviews?${new URLSearchParams({
          from: range.from.toISOString(),
          to: range.to.toISOString(),
          mine: String(mine),
        }).toString()}`,
      ),
  });
  const groups = useMemo(() => {
    const rows = [...(list.data ?? [])];
    if (period === 'past') rows.reverse();
    const out = new Map<string, InterviewView[]>();
    for (const iv of rows) {
      const k = dates.dayKey(iv.startsAt);
      out.set(k, [...(out.get(k) ?? []), iv]);
    }
    return [...out.entries()];
  }, [list.data, period, dates]);
  const today = dates.dayKey(new Date().toISOString());

  return (
    <Page title={t('interviewsTitle')} permission={['candidate.read', 'scorecard.submit']}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label={t('interviewsTitle')}
          className="flex rounded-lg bg-surface2 p-1"
        >
          {(['upcoming', 'past'] as const).map((p) => (
            <button
              key={p}
              type="button"
              role="tab"
              aria-selected={period === p}
              onClick={() => {
                setPeriod(p);
              }}
              className={cn(
                'rounded-md px-3 py-1.5 text-sm font-medium',
                period === p ? 'bg-surface text-text shadow-sm' : 'text-muted',
              )}
            >
              {t(p)}
            </button>
          ))}
        </div>
        {canRead ? (
          <div className="flex items-center gap-2 text-sm">
            <Switch checked={mine} onCheckedChange={setMine} label={t('onlyMine')} />
            <span aria-hidden>{t('onlyMine')}</span>
          </div>
        ) : null}
      </div>
      {list.isPending ? (
        <Spinner />
      ) : list.error ? (
        <ProblemNote error={list.error} />
      ) : groups.length === 0 ? (
        <p className="text-muted">{t('noInterviews')}</p>
      ) : (
        <div className="flex flex-col gap-6">
          {groups.map(([day, items]) => (
            <section key={day} aria-labelledby={`day-${day}`}>
              <h2 id={`day-${day}`} className="mb-2 text-sm font-medium text-muted">
                {day === today ? `${t('today')} · ` : ''}
                {dates.day(items[0]?.startsAt ?? '')}
              </h2>
              <div className="flex flex-col gap-3">
                {items.map((iv) => (
                  <InterviewRow
                    key={iv.id}
                    iv={iv}
                    canManage={me.can('candidate.update')}
                    linkCandidate={canRead}
                    onScore={() => {
                      setDialog({ kind: 'scorecard', interview: iv });
                    }}
                    onReschedule={() => {
                      setDialog({ kind: 'reschedule', interview: iv });
                    }}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
      {dialog?.kind === 'scorecard' ? (
        <ScorecardDialog
          interview={dialog.interview}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
      {dialog?.kind === 'reschedule' ? (
        <RescheduleDialog
          interview={dialog.interview}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
    </Page>
  );
}

function InterviewRow({
  iv,
  canManage,
  linkCandidate,
  onScore,
  onReschedule,
}: {
  iv: InterviewView;
  canManage: boolean;
  linkCandidate: boolean;
  onScore: () => void;
  onReschedule: () => void;
}) {
  const t = useTranslations('recruitment');
  const me = useMe();
  const dates = useDates();
  const refresh = useRefreshRecruitment();
  const notify = useToast();
  const setStatus = useMutation({
    mutationFn: (status: 'no_show' | 'cancelled' | 'completed') =>
      api(`/recruitment/interviews/${iv.id}`, { method: 'PATCH', body: { status } }),
    onSuccess: async () => {
      await refresh();
      notify(t('outcomeSaved'));
    },
    onError: (e) => {
      notify(e.message, 'danger');
    },
  });
  const end = new Date(new Date(iv.startsAt).getTime() + iv.durationMin * 60_000).toISOString();
  const ModeIcon = iv.mode === 'video' ? Video : iv.mode === 'phone' ? Phone : MapPin;
  const submittedByMe = iv.panel.find((p) => p.id === me.id)?.submitted ?? false;
  const live = iv.status !== 'cancelled';
  return (
    <Card className="flex flex-col gap-3 sm:flex-row sm:items-start">
      <div className="w-28 shrink-0 text-sm">
        <p className="font-semibold">{dates.time(iv.startsAt)}</p>
        <p className="text-muted">{dates.time(end)}</p>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          {linkCandidate ? (
            <Link
              href={`/recruitment/candidates/${iv.candidate.id}`}
              className="font-medium text-link hover:underline"
            >
              {iv.candidate.fullName}
            </Link>
          ) : (
            <span className="font-medium">{iv.candidate.fullName}</span>
          )}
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
        <p className="text-sm text-muted">
          {iv.job.title} · {iv.round}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-1 text-sm">
          <ModeIcon className="size-4 text-muted" aria-hidden />
          {t(`mode_${iv.mode}`)}
          {iv.location ? ` · ${iv.location}` : ''}
          {iv.videoUrl && live ? (
            <a
              href={iv.videoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="ms-2 text-link hover:underline"
            >
              {t('joinCall')}
            </a>
          ) : null}
        </p>
        <ul className="mt-2 flex flex-wrap gap-2 text-xs" aria-label={t('panel')}>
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
        {iv.notes ? <p className="mt-2 text-sm whitespace-pre-wrap">{iv.notes}</p> : null}
      </div>
      <div className="flex flex-wrap gap-2 sm:max-w-64 sm:justify-end">
        {iv.canScore && live ? (
          <Button size="sm" variant={submittedByMe ? 'secondary' : 'primary'} onClick={onScore}>
            {submittedByMe ? t('editScorecard') : t('fillScorecard')}
          </Button>
        ) : null}
        {canManage && iv.status === 'scheduled' ? (
          <>
            <Button size="sm" variant="secondary" onClick={onReschedule}>
              {t('reschedule')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={setStatus.isPending}
              onClick={() => {
                setStatus.mutate('no_show');
              }}
            >
              {t('markNoShow')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={setStatus.isPending}
              onClick={() => {
                setStatus.mutate('cancelled');
              }}
            >
              {t('markCancelled')}
            </Button>
          </>
        ) : null}
      </div>
    </Card>
  );
}
