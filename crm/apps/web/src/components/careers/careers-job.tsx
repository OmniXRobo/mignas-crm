'use client';

import {
  CANDIDATE_FILE_MAX_BYTES,
  CANDIDATE_FILE_TYPES,
  type CareersApply,
  type PublicJob,
} from '@flydesk/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, Briefcase, CheckCircle2, MapPin } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { type SyntheticEvent, useState } from 'react';
import { api, ApiError, upload } from '@/lib/api';
import { TextArea } from '../recruitment/shared';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Field, Input } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

const ACCEPT = [
  ...Object.keys(CANDIDATE_FILE_TYPES),
  ...Object.values(CANDIDATE_FILE_TYPES).map((e) => `.${e}`),
  '.jpeg',
].join(',');

const EMPTY = {
  fullName: '',
  phone: '',
  email: '',
  nationality: '',
  currentLocation: '',
  uaeVisaStatus: '',
  message: '',
  website: '',
};

/** One job and its application form (ADR 0024). */
export function CareersJob({ id }: { id: string }) {
  const t = useTranslations('careers');
  const tr = useTranslations('recruitment');
  const job = useQuery({
    queryKey: ['careers', 'job', id],
    queryFn: () => api<PublicJob>(`/careers/jobs/${id}`, { noRefresh: true }),
    retry: false,
  });
  return (
    <div className="flex flex-col gap-6">
      <Link href="/careers" className="inline-flex items-center gap-1 text-sm text-link">
        <ArrowLeft className="size-4 rtl:rotate-180" aria-hidden />
        {t('allJobs')}
      </Link>
      {job.isPending ? (
        <Spinner />
      ) : job.error ? (
        job.error instanceof ApiError && job.error.status === 404 ? (
          <Card>
            <p className="text-muted">{t('closed')}</p>
          </Card>
        ) : (
          <ProblemNote error={job.error} />
        )
      ) : (
        <>
          <div>
            <h1 className="text-2xl font-semibold" dir="auto">
              {job.data.title}
            </h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
              <span className="inline-flex items-center gap-1">
                <Briefcase className="size-4" aria-hidden />
                {tr(`type_${job.data.employmentType}`)}
                {job.data.department ? ` · ${job.data.department}` : ''}
              </span>
              {job.data.location ? (
                <span className="inline-flex items-center gap-1" dir="auto">
                  <MapPin className="size-4" aria-hidden />
                  {job.data.location}
                </span>
              ) : null}
            </p>
          </div>
          {job.data.description ? (
            <Card>
              <p className="whitespace-pre-line text-sm" dir="auto">
                {job.data.description}
              </p>
            </Card>
          ) : null}
          <ApplyForm job={job.data} />
        </>
      )}
    </div>
  );
}

function ApplyForm({ job }: { job: PublicJob }) {
  const t = useTranslations('careers');
  const [form, setForm] = useState(EMPTY);
  const [consent, setConsent] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [tooBig, setTooBig] = useState(false);
  const [needConsent, setNeedConsent] = useState(false);
  const send = useMutation({
    mutationFn: () => {
      const data: CareersApply = {
        fullName: form.fullName,
        phone: form.phone.replace(/[\s()-]/g, '').replace(/^00/, '+'),
        email: form.email,
        nationality: form.nationality,
        currentLocation: form.currentLocation,
        uaeVisaStatus: form.uaeVisaStatus,
        message: form.message,
        consent: consent as true,
        website: form.website,
      };
      const fd = new FormData();
      fd.set('data', JSON.stringify(data));
      if (file) fd.set('file', file);
      return upload<{ received: true }>(`/careers/jobs/${job.id}/apply`, fd);
    },
  });
  const errors: Record<string, string> =
    send.error instanceof ApiError
      ? Object.fromEntries(
          Object.entries(send.error.fieldErrors()).map(([k, v]) => [k.replace(/^data\./, ''), v]),
        )
      : {};

  if (send.isSuccess)
    return (
      <Card className="flex flex-col items-center gap-2 py-8 text-center" role="status">
        <CheckCircle2 className="size-10 text-primary" aria-hidden />
        <h2 className="text-lg font-semibold">{t('thanksTitle')}</h2>
        <p className="text-sm text-muted">{t('thanks', { job: job.title })}</p>
      </Card>
    );

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    setNeedConsent(!consent);
    if (consent) send.mutate();
  };
  const text = (
    key: keyof typeof EMPTY,
    label: string,
    extra: Partial<React.InputHTMLAttributes<HTMLInputElement>> = {},
  ) => (
    <Field label={label} error={errors[key]}>
      {(p) => (
        <Input
          {...p}
          {...extra}
          value={form[key]}
          onChange={(e) => {
            setForm({ ...form, [key]: e.target.value });
          }}
        />
      )}
    </Field>
  );

  return (
    <Card>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <h2 className="text-lg font-semibold">{t('applyTitle')}</h2>
        {text('fullName', t('fullName'), { required: true, autoComplete: 'name' })}
        <div className="grid gap-4 sm:grid-cols-2">
          {text('phone', t('phone'), {
            required: true,
            type: 'tel',
            dir: 'ltr',
            autoComplete: 'tel',
            placeholder: '+971 50 123 4567',
          })}
          {text('email', t('email'), { type: 'email', dir: 'ltr', autoComplete: 'email' })}
          {text('nationality', t('nationality'))}
          {text('currentLocation', t('currentLocation'))}
        </div>
        {text('uaeVisaStatus', t('uaeVisaStatus'))}
        <Field label={t('message')} error={errors.message}>
          {(p) => (
            <TextArea
              {...p}
              rows={4}
              value={form.message}
              onChange={(e) => {
                setForm({ ...form, message: e.target.value });
              }}
            />
          )}
        </Field>
        <Field label={t('cv')} error={tooBig ? t('cvTooBig') : errors.file} hint={t('cvHint')}>
          {(p) => (
            <input
              {...p}
              type="file"
              accept={ACCEPT}
              className="text-sm file:me-3 file:rounded-lg file:border file:border-line file:bg-surface2 file:px-3 file:py-2 file:text-sm"
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                setTooBig(Boolean(f && f.size > CANDIDATE_FILE_MAX_BYTES));
                setFile(f && f.size <= CANDIDATE_FILE_MAX_BYTES ? f : null);
              }}
            />
          )}
        </Field>
        {/* Hidden from people; bots that fill every field are quietly ignored. */}
        <div aria-hidden className="absolute -start-[9999px] h-0 w-0 overflow-hidden">
          <label>
            Website
            <input
              tabIndex={-1}
              autoComplete="off"
              value={form.website}
              onChange={(e) => {
                setForm({ ...form, website: e.target.value });
              }}
            />
          </label>
        </div>
        <div className="flex flex-col gap-1">
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-[var(--fd-primary)]"
              checked={consent}
              onChange={(e) => {
                setConsent(e.target.checked);
                if (e.target.checked) setNeedConsent(false);
              }}
            />
            <span>{t('consent')}</span>
          </label>
          {needConsent || errors.consent ? (
            <p className="text-sm text-danger">{t('consentNeeded')}</p>
          ) : null}
        </div>
        {Object.keys(errors).length ? null : <ProblemNote error={send.error} />}
        <Button type="submit" busy={send.isPending} className="self-start">
          {t('send')}
        </Button>
      </form>
    </Card>
  );
}
