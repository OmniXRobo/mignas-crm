import type { ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';
import { LanguageToggle } from '../language-toggle';
import { Logo } from '../logo';

/** Sign-in layout: brand panel on the chat wallpaper, form card on the side. */
export async function AuthFrame({ children }: { children: ReactNode }) {
  const t = await getTranslations('auth');
  return (
    <main className="fd-wall flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="rounded-2xl border border-line bg-surface p-6 shadow-lg sm:p-8">
          <div className="mb-6 flex items-center justify-between gap-4">
            <Logo className="w-32" />
            <LanguageToggle />
          </div>
          {children}
        </div>
        <p className="mt-4 text-center text-sm text-muted">{t('tagline')}</p>
      </div>
    </main>
  );
}
