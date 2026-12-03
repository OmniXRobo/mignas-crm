import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { Logo } from '@/components/logo';
import { enabledModules } from '@/lib/modules';
import './portal.css';

/** Every client portal page sits on the moving aurora backdrop (portal.css). */
export default async function PortalLayout({ children }: { children: ReactNode }) {
  // The client portal belongs to the EA store module; a business without it has no client area.
  const modules = await enabledModules();
  const off = modules !== null && !modules.includes('ea_store');
  const t = await getTranslations('portal');
  return (
    <div className="px-portal">
      <div className="px-aurora" aria-hidden>
        <span />
        <span />
        <span />
        <span />
      </div>
      {off ? (
        <main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
          <div className="w-32">
            <Logo />
          </div>
          <h1 className="text-2xl font-bold">{t('closedTitle')}</h1>
          <p className="max-w-md text-muted">{t('closedBody')}</p>
        </main>
      ) : (
        children
      )}
    </div>
  );
}
