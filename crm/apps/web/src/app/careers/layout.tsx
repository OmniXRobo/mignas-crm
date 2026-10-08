import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { LanguageToggle } from '@/components/language-toggle';
import { Logo } from '@/components/logo';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('careers');
  // Unlike the CRM, job openings are meant to be found.
  return { title: t('title'), description: t('intro'), robots: { index: true, follow: true } };
}

/** Public careers pages (ADR 0024): no sign-in, no staff navigation. */
export default async function CareersLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations('careers');
  return (
    <div className="fd-wall min-h-dvh">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-3">
          <Link href="/careers" aria-label={t('title')}>
            <Logo className="w-14" />
          </Link>
          <LanguageToggle />
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-8">{children}</main>
      <footer className="mx-auto max-w-3xl px-4 pb-8 text-center text-xs text-muted">
        {t('footer')}
      </footer>
    </div>
  );
}
