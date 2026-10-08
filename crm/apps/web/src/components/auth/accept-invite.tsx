'use client';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState, type SyntheticEvent } from 'react';
import { api } from '@/lib/api';
import { Button } from '../ui/button';
import { Field } from '../ui/field';
import { PasswordInput } from '../ui/password-input';
import { ProblemNote } from '../ui/problem';

export function AcceptInvite({ token }: { token: string }) {
  const t = useTranslations('invite');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  const [touched, setTouched] = useState(false);

  const tooShort = password.length < 12;
  const mismatch = repeat !== password;

  const submit = async (e: SyntheticEvent) => {
    e.preventDefault();
    setTouched(true);
    if (tooShort || mismatch) return;
    setBusy(true);
    setError(null);
    try {
      await api('/auth/invite/accept', { body: { token, password }, noRefresh: true });
      setDone(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (done)
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold">{t('title')}</h1>
        <p role="status" className="text-sm">
          {t('done')}
        </p>
        <Link
          href="/login"
          className="inline-flex h-10 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-fg"
        >
          {t('goToSignIn')}
        </Link>
      </div>
    );

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" noValidate>
      <h1 className="text-xl font-semibold">{t('title')}</h1>
      <p className="text-sm text-muted">{t('help')}</p>
      <Field label={t('password')} error={touched && tooShort ? t('tooShort') : undefined}>
        {(p) => (
          <PasswordInput
            {...p}
            autoComplete="new-password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
            }}
            dir="ltr"
            autoFocus
          />
        )}
      </Field>
      <Field label={t('confirm')} error={touched && mismatch ? t('mismatch') : undefined}>
        {(p) => (
          <PasswordInput
            {...p}
            autoComplete="new-password"
            value={repeat}
            onChange={(e) => {
              setRepeat(e.target.value);
            }}
            dir="ltr"
          />
        )}
      </Field>
      <ProblemNote error={error} />
      <Button type="submit" busy={busy}>
        {t('submit')}
      </Button>
    </form>
  );
}
