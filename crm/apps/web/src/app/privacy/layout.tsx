import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { LanguageToggle } from '@/components/language-toggle';
import { Logo } from '@/components/logo';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('privacy');
  // Meta checks this page for the WhatsApp app, so it must be public and findable.
  return { title: t('title'), description: t('intro'), robots: { index: true, follow: true } };
}

/** The public privacy policy, the same on every host (Meta's app requires one). */
export default async function PrivacyLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations('privacy');
  return (
    <div className="fd-wall min-h-dvh">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-3">
          <Logo className="w-14" />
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
