'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LogOut } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { api, ApiError } from '@/lib/api';
import { LanguageToggle } from '../language-toggle';
import { Logo } from '../logo';
import { Card } from '../ui/card';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

export function PortalHome() {
  const t = useTranslations('portal');
  const tc = useTranslations('common');
  const router = useRouter();
  const qc = useQueryClient();
  const me = useQuery({
    queryKey: ['portal-me'],
    queryFn: () =>
      api<{ id: string; email: string; displayName: string }>('/portal/me', { audience: 'portal' }),
  });

  useEffect(() => {
    if (me.error instanceof ApiError && me.error.status === 401) router.replace('/login');
  }, [me.error, router]);

  const signOut = async () => {
    await api('/portal/auth/logout', { method: 'POST', audience: 'portal', noRefresh: true }).catch(
      () => undefined,
    );
    qc.clear();
    router.replace('/login');
  };

  return (
    <div className="min-h-dvh">
      <header className="flex h-16 items-center justify-between border-b border-line bg-surface px-4">
        <Logo className="w-14" />
        <div className="flex items-center gap-2">
          <LanguageToggle />
          {me.data ? (
            <button
              onClick={() => void signOut()}
              className="flex items-center gap-1 rounded-md px-2 py-1 text-sm text-muted hover:bg-surface2"
            >
              <LogOut className="size-4 rtl:-scale-x-100" aria-hidden />
              {tc('signOut')}
            </button>
          ) : null}
        </div>
      </header>
      <main className="mx-auto max-w-3xl p-4 md:p-8">
        {me.data ? (
          <div className="flex flex-col gap-4">
            <h1 className="text-2xl font-semibold">
              {t('welcome', { name: me.data.displayName })}
            </h1>
            <Card className="fd-wall border-none">
              <p className="max-w-xl rounded-lg bg-bubble-in p-3 text-sm shadow-sm">{t('intro')}</p>
            </Card>
            <p className="text-sm text-muted">{t('contact')}</p>
          </div>
        ) : me.error && !(me.error instanceof ApiError && me.error.status === 401) ? (
          <ProblemNote error={me.error} />
        ) : (
          <div className="flex justify-center py-10 text-muted">
            <Spinner label={tc('loading')} />
          </div>
        )}
      </main>
    </div>
  );
}
