'use client';

import type { LoginResponse } from '@flydesk/shared';
import { useTranslations } from 'next-intl';
import { useRouter, useSearchParams } from 'next/navigation';
import QRCode from 'qrcode';
import { useCallback, useEffect, useState, type SyntheticEvent } from 'react';
import { api, ApiError } from '@/lib/api';
import { Button } from '../ui/button';
import { Field, Input } from '../ui/field';
import { PasswordInput } from '../ui/password-input';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { CodeInput } from './code-input';

type Step = 'checking' | 'password' | 'code' | 'enroll';

/** Only same-site paths are allowed as a return address. */
function safeNext(v: string | null): string {
  return v && v.startsWith('/') && !v.startsWith('//') ? v : '/';
}

export function StaffSignIn() {
  const t = useTranslations('auth');
  const tc = useTranslations('common');
  const router = useRouter();
  const next = safeNext(useSearchParams().get('next'));
  const [step, setStep] = useState<Step>('checking');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [enroll, setEnroll] = useState<{ qr: string; secret: string } | null>(null);

  const finish = useCallback(() => {
    router.replace(next);
    router.refresh();
  }, [router, next]);

  // Resume where the user left off (e.g. reload between password and code).
  useEffect(() => {
    api<{ stage: 'active' | 'mfa_pending' | 'enroll_pending' }>('/auth/state')
      .then((s) => {
        if (s.stage === 'active') finish();
        else setStep(s.stage === 'mfa_pending' ? 'code' : 'enroll');
      })
      .catch(() => {
        setStep('password');
      });
  }, [finish]);

  useEffect(() => {
    if (step !== 'enroll' || enroll) return;
    api<{ otpauthUrl: string; secretBase32: string }>('/auth/mfa/totp/setup', {
      method: 'POST',
      noRefresh: true,
    })
      .then(async (r) => {
        const qr = await QRCode.toDataURL(r.otpauthUrl, { width: 220, margin: 1 });
        setEnroll({ qr, secret: r.secretBase32 });
      })
      .catch((e: unknown) => {
        setError(e);
      });
  }, [step, enroll]);

  async function run(fn: () => Promise<void>): Promise<void> {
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

  const submitPassword = (e: SyntheticEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api<LoginResponse>('/auth/login', {
        body: { email, password },
        noRefresh: true,
      });
      setPassword('');
      if (r.next === 'done') finish();
      else setStep(r.next === 'mfa' ? 'code' : 'enroll');
    });
  };

  const submitCode = (value: string) =>
    run(async () => {
      await api(step === 'enroll' ? '/auth/mfa/totp/confirm' : '/auth/mfa/totp/verify', {
        body: { code: value },
        noRefresh: true,
      });
      finish();
    }).finally(() => {
      setCode('');
    });

  const onCode = (v: string) => {
    setCode(v);
    if (v.length === 6 && !busy) void submitCode(v);
  };

  const startOver = () =>
    run(async () => {
      await api('/auth/logout', { method: 'POST', noRefresh: true }).catch(() => undefined);
      setEnroll(null);
      setStep('password');
    });

  if (step === 'checking')
    return (
      <div className="flex justify-center py-10 text-muted">
        <Spinner label={tc('loading')} />
      </div>
    );

  if (step === 'password')
    return (
      <form onSubmit={submitPassword} className="flex flex-col gap-4" noValidate>
        <h1 className="text-xl font-semibold">{t('welcome')}</h1>
        <Field label={t('emailOrId')}>
          {(p) => (
            <Input
              {...p}
              type="text"
              autoCapitalize="none"
              spellCheck={false}
              autoComplete="username"
              required
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
              }}
              dir="ltr"
              autoFocus
            />
          )}
        </Field>
        <Field label={t('password')}>
          {(p) => (
            <PasswordInput
              {...p}
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
              dir="ltr"
            />
          )}
        </Field>
        <ProblemNote error={error} />
        <Button type="submit" busy={busy} disabled={!email || !password}>
          {busy ? t('signingIn') : t('signIn')}
        </Button>
      </form>
    );

  const codeError =
    error instanceof ApiError && (error.status === 401 || error.status === 400)
      ? error.message
      : undefined;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (code.length === 6) void submitCode(code);
      }}
      className="flex flex-col gap-4"
    >
      {step === 'code' ? (
        <>
          <h1 className="text-xl font-semibold">{t('codeTitle')}</h1>
          <p className="text-sm text-muted">{t('codeHelp')}</p>
        </>
      ) : (
        <>
          <h1 className="text-xl font-semibold">{t('enrollTitle')}</h1>
          <ol className="list-decimal space-y-1 ps-5 text-sm text-muted">
            <li>{t('enrollStep1')}</li>
            <li>{t('enrollStep2')}</li>
            <li>{t('enrollStep3')}</li>
          </ol>
          {enroll ? (
            <div className="flex flex-col items-center gap-2">
              <img
                src={enroll.qr}
                width={220}
                height={220}
                alt="QR"
                className="rounded-lg border border-line bg-white p-2"
              />
              <p className="text-xs text-muted">{t('enrollManual')}</p>
              <code
                dir="ltr"
                className="select-all break-all rounded bg-surface2 px-2 py-1 text-sm"
              >
                {enroll.secret.replace(/(.{4})/g, '$1 ').trim()}
              </code>
            </div>
          ) : (
            <div className="flex justify-center py-6 text-muted">
              <Spinner label={tc('loading')} />
            </div>
          )}
        </>
      )}
      <CodeInput label={t('code')} value={code} onChange={onCode} error={codeError} />
      {codeError ? null : <ProblemNote error={error} />}
      <Button type="submit" busy={busy} disabled={code.length !== 6}>
        {t('verify')}
      </Button>
      {step === 'code' ? <p className="text-sm text-muted">{t('lostPhone')}</p> : null}
      <button
        type="button"
        onClick={() => void startOver()}
        className="text-sm text-link hover:underline"
      >
        {t('useAnother')}
      </button>
    </form>
  );
}
