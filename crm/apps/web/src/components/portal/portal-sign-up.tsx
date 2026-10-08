'use client';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState, type SyntheticEvent } from 'react';
import { api, ApiError } from '@/lib/api';
import { Button } from '../ui/button';
import { Field, Input } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { PortalCodeStep } from './portal-sign-in';

/** New clients register in one short form, then enter the emailed code. */
export function PortalSignUp() {
  const t = useTranslations('signup');
  const ta = useTranslations('auth');
  const [form, setForm] = useState({ displayName: '', email: '', phone: '', country: '' });
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const errors: Record<string, string> = error instanceof ApiError ? error.fieldErrors() : {};
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
  };

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    api('/portal/auth/signup', {
      body: {
        ...form,
        phone: form.phone.replace(/[\s()-]/g, ''),
        locale: document.documentElement.lang === 'ar' ? 'ar' : 'en',
      },
      audience: 'portal',
      noRefresh: true,
    })
      .then(() => {
        setSent(true);
      })
      .catch(setError)
      .finally(() => {
        setBusy(false);
      });
  };

  if (sent)
    return (
      <PortalCodeStep
        email={form.email}
        onBack={() => {
          setSent(false);
        }}
      />
    );

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <h1 className="text-xl font-semibold">{t('title')}</h1>
      <p className="text-sm text-muted">{t('help')}</p>
      <Field label={t('name')} error={errors.displayName}>
        {(p) => (
          <Input
            {...p}
            value={form.displayName}
            onChange={set('displayName')}
            autoComplete="name"
          />
        )}
      </Field>
      <Field label={ta('email')} error={errors.email}>
        {(p) => (
          <Input
            {...p}
            type="email"
            value={form.email}
            onChange={set('email')}
            autoComplete="email"
            dir="ltr"
          />
        )}
      </Field>
      <Field label={t('phone')} hint={t('phoneHint')} error={errors.phone}>
        {(p) => (
          <Input
            {...p}
            type="tel"
            value={form.phone}
            onChange={set('phone')}
            autoComplete="tel"
            placeholder="+971501234567"
            dir="ltr"
          />
        )}
      </Field>
      <Field label={t('country')} error={errors.country}>
        {(p) => (
          <Input
            {...p}
            value={form.country}
            onChange={set('country')}
            autoComplete="country-name"
          />
        )}
      </Field>
      {Object.keys(errors).length ? null : <ProblemNote error={error} />}
      <Button type="submit" busy={busy}>
        {t('submit')}
      </Button>
      <p className="text-center text-sm text-muted">
        {t('haveAccount')}{' '}
        <Link href="/login" className="text-link hover:underline">
          {t('signIn')}
        </Link>
      </p>
    </form>
  );
}
