'use client';

import { useTranslations } from 'next-intl';
import { useState, type SyntheticEvent } from 'react';
import { api, ApiError } from '@/lib/api';
import { Button } from '../ui/button';
import { Field } from '../ui/field';
import { PasswordInput } from '../ui/password-input';
import { ProblemNote } from '../ui/problem';

/** Current password + a new one typed twice. Other sessions are signed out on success. */
export function ChangePasswordForm({ onDone }: { onDone: () => void }) {
  const t = useTranslations('password');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const tooShort = next.length < 12;
  const mismatch = repeat !== next;
  const fieldErrors = error instanceof ApiError ? error.fieldErrors() : {};

  const submit = async (e: SyntheticEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!current || tooShort || mismatch) return;
    setBusy(true);
    setError(null);
    try {
      await api('/auth/password', { body: { currentPassword: current, newPassword: next } });
      setCurrent('');
      setNext('');
      setRepeat('');
      setTouched(false);
      onDone();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" noValidate>
      <Field label={t('current')} error={fieldErrors.currentPassword}>
        {(p) => (
          <PasswordInput
            {...p}
            autoComplete="current-password"
            value={current}
            onChange={(e) => {
              setCurrent(e.target.value);
            }}
            dir="ltr"
          />
        )}
      </Field>
      <Field
        label={t('new')}
        hint={t('rule')}
        error={(touched && tooShort ? t('tooShort') : undefined) ?? fieldErrors.newPassword}
      >
        {(p) => (
          <PasswordInput
            {...p}
            autoComplete="new-password"
            value={next}
            onChange={(e) => {
              setNext(e.target.value);
            }}
            dir="ltr"
          />
        )}
      </Field>
      <Field label={t('repeat')} error={touched && mismatch ? t('mismatch') : undefined}>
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
      {Object.keys(fieldErrors).length ? null : <ProblemNote error={error} />}
      <Button type="submit" busy={busy}>
        {t('save')}
      </Button>
    </form>
  );
}
