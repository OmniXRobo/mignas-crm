import { Activity, Bot, ShieldCheck } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { LanguageToggle } from '../language-toggle';
import { Logo } from '../logo';

/** Client sign-in and sign-up: the logo in its golden orbit beside a glowing glass form. */
export async function PortalAuthFrame({ children }: { children: ReactNode }) {
  const t = await getTranslations('portal');
  const features = [
    { icon: Activity, text: t('feature1'), c1: '#ef4444', c2: '#ec4899' },
    { icon: Bot, text: t('feature2'), c1: '#059669', c2: '#22d3ee' },
    { icon: ShieldCheck, text: t('feature3'), c1: '#f59e0b', c2: '#2f7bff' },
  ];
  return (
    <main className="flex min-h-dvh items-center justify-center p-4 sm:p-8">
      <div className="grid w-full max-w-5xl items-center gap-8 lg:grid-cols-[1.1fr_1fr] lg:gap-14">
        <div className="flex flex-col items-center gap-5 text-center lg:items-start lg:text-start">
          <div className="px-orbit grid w-40 place-items-center sm:w-52 lg:w-64">
            <span className="px-glow" aria-hidden />
            <Logo />
          </div>
          <h2 className="px-title text-3xl leading-tight font-bold sm:text-4xl">
            {t('heroTitle')}
          </h2>
          <p className="max-w-md text-sm text-muted sm:text-base">{t('heroSub')}</p>
          <ul className="hidden flex-col gap-3 lg:flex">
            {features.map((f) => (
              <li key={f.text} className="flex items-center gap-3 text-sm font-medium">
                <span
                  className="px-orb size-9 shrink-0"
                  style={{ ['--c1' as string]: f.c1, ['--c2' as string]: f.c2 }}
                >
                  <f.icon className="size-4" aria-hidden />
                </span>
                {f.text}
              </li>
            ))}
          </ul>
        </div>
        <div className="mx-auto w-full max-w-md">
          <div className="px-auth-card">
            <div className="p-6 sm:p-8">
              <div className="mb-4 flex justify-end">
                <LanguageToggle />
              </div>
              {children}
            </div>
          </div>
          <p className="mt-4 text-center text-sm text-muted">{t('contact')}</p>
        </div>
      </div>
    </main>
  );
}
