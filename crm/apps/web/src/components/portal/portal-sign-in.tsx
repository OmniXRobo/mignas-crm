'use client';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type SyntheticEvent } from 'react';
import { api, ApiError } from '@/lib/api';
import { CodeInput } from '../auth/code-input';
import { Button } from '../ui/button';
import { Field, Input } from '../ui/field';
import { ProblemNote } from '../ui/problem';

/** Clients sign in with a one-time code sent to their email. No password. */
export function PortalSignIn() {
  const t = useTranslations('portal');
  const ta = useTranslations('auth');
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const send = (e: SyntheticEvent) => {
    e.preventDefault();
    void run(async () => {
      await api('/portal/auth/otp', { body: { email }, audience: 'portal', noRefresh: true });
      setSent(true);
    });
  };

  if (!sent)
    return (
      <form onSubmit={send} className="flex flex-col gap-4" noValidate>
        <h1 className="text-xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted">{t('help')}</p>
        <Field label={ta('email')}>
          {(p) => (
            <Input
              {...p}
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
              }}
              dir="ltr"
              autoFocus
            />
          )}
        </Field>
        <ProblemNote error={error} />
        <Button type="submit" busy={busy} disabled={!email.includes('@')}>
          {t('sendCode')}
        </Button>
        <p className="text-center text-sm text-muted">
          {t('newClient')}{' '}
          <Link href="/signup" className="text-link hover:underline">
            {t('createAccount')}
          </Link>
        </p>
      </form>
    );

  return (
    <PortalCodeStep
      email={email}
      onBack={() => {
        setSent(false);
        setError(null);
      }}
    />
  );
}

/** Second step of sign-in and sign-up: the 6-digit code from the email. */
export function PortalCodeStep({ email, onBack }: { email: string; onBack: () => void }) {
  const t = useTranslations('portal');
  const ta = useTranslations('auth');
  const tc = useTranslations('common');
  const router = useRouter();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const verify = (value: string) => {
    setBusy(true);
    setError(null);
    return api('/portal/auth/otp/verify', {
      body: { email, code: value },
      audience: 'portal',
      noRefresh: true,
    })
      .then(() => {
        router.replace('/');
        router.refresh();
      })
      .catch(setError)
      .finally(() => {
        setBusy(false);
        setCode('');
      });
  };

  const codeError = error instanceof ApiError && error.status < 500 ? error.message : undefined;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (code.length === 6) void verify(code);
      }}
      className="flex flex-col gap-4"
    >
      <h1 className="text-xl font-semibold">{ta('codeTitle')}</h1>
      <p role="status" className="text-sm text-muted">
        {t('codeSent', { email })}
      </p>
      <CodeInput
        label={ta('code')}
        value={code}
        error={codeError}
        onChange={(v) => {
          setCode(v);
          if (v.length === 6 && !busy) void verify(v);
        }}
      />
      {codeError ? null : <ProblemNote error={error} />}
      <Button type="submit" busy={busy} disabled={code.length !== 6}>
        {ta('verify')}
      </Button>
      <button type="button" className="text-sm text-link hover:underline" onClick={onBack}>
        {tc('back')}
      </button>
    </form>
  );
}
