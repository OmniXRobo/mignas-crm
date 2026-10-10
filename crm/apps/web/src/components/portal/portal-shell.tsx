'use client';

import type { IbBroker, IbSettings } from '@flydesk/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bot,
  ExternalLink,
  Gift,
  KeyRound,
  LayoutDashboard,
  LogOut,
  type LucideIcon,
  Menu,
  Receipt,
  ServerCog,
  X,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { LanguageToggle } from '../language-toggle';
import { Logo } from '../logo';
import { ThemeToggle } from '../theme-toggle';
import { cn } from '../ui/cn';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { Icon3D, type Tone3D } from './icon-3d';

export interface PortalMe {
  id: string;
  email: string;
  displayName: string;
}

const PortalMeContext = createContext<PortalMe | null>(null);
export const usePortalMe = (): PortalMe | null => useContext(PortalMeContext);

/** Calls the API as the signed-in client. */
export const portalApi = <T,>(path: string, opts: Parameters<typeof api>[1] = {}) =>
  api<T>(path, { ...opts, audience: 'portal' });

interface Item {
  /** Path on the portal host (my.…); the proxy maps it under /portal. */
  href: string;
  label: 'dashboard' | 'store' | 'licences' | 'accounts' | 'orders';
  icon: LucideIcon;
  tone: Tone3D;
}

const ITEMS: Item[] = [
  { href: '/', label: 'dashboard', icon: LayoutDashboard, tone: 'emerald' },
  { href: '/store', label: 'store', icon: Bot, tone: 'blue' },
  { href: '/licences', label: 'licences', icon: KeyRound, tone: 'gold' },
  { href: '/accounts', label: 'accounts', icon: ServerCog, tone: 'violet' },
  { href: '/orders', label: 'orders', icon: Receipt, tone: 'pink' },
];

/** One broker's IB sign-up link, prominent everywhere in the portal (item 5). */
export function IbButton({ ib, compact = false }: { ib: IbBroker; compact?: boolean }) {
  const t = useTranslations('portalNav');
  return (
    <a
      href={ib.link}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        'flex items-center gap-3 rounded-xl bg-accent text-start leading-snug font-semibold text-accent-fg shadow-sm',
        compact ? 'px-3 py-1.5 text-xs' : 'px-3 py-2.5 text-sm',
      )}
    >
      {compact ? null : <Icon3D icon={Gift} tone="pink" size="sm" />}
      <span className="min-w-0 flex-1">{t('openIb', { broker: ib.broker })}</span>
      <ExternalLink className="size-4 shrink-0 rtl:-scale-x-100" aria-hidden />
    </a>
  );
}

export function useIb() {
  return useQuery({
    queryKey: ['portal', 'ib'],
    queryFn: () => portalApi<IbSettings>('/portal/store/ib'),
    staleTime: 5 * 60_000,
  });
}

/** Client portal frame: sidebar on wide screens, a drawer on phones (item 19). */
export function PortalShell({ children }: { children: ReactNode }) {
  const t = useTranslations('portalNav');
  const tc = useTranslations('common');
  const router = useRouter();
  const raw = usePathname();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  // On the my. host the browser shows "/store"; internally the route is "/portal/store".
  const pathname = raw.replace(/^\/portal(?=\/|$)/, '') || '/';
  const me = useQuery({
    queryKey: ['portal-me'],
    queryFn: () => portalApi<PortalMe>('/portal/me'),
  });
  const ib = useIb();

  useEffect(() => {
    if (me.error instanceof ApiError && me.error.status === 401) router.replace('/login');
  }, [me.error, router]);
  useEffect(() => {
    setOpen(false);
  }, [pathname]);
  // A soft light follows the finger or mouse across glass cards (portal.css).
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const el = (e.target as Element | null)?.closest<HTMLElement>(
        '.rounded-xl.border, .px-glass',
      );
      if (!el) return;
      const r = el.getBoundingClientRect();
      el.style.setProperty('--mx', `${String(e.clientX - r.left)}px`);
      el.style.setProperty('--my', `${String(e.clientY - r.top)}px`);
    };
    document.addEventListener('pointermove', move, { passive: true });
    return () => {
      document.removeEventListener('pointermove', move);
    };
  }, []);

  const signOut = async () => {
    await portalApi('/portal/auth/logout', { method: 'POST', noRefresh: true }).catch(
      () => undefined,
    );
    qc.clear();
    router.replace('/login');
  };

  if (!me.data)
    return (
      <div className="flex min-h-dvh items-center justify-center p-4 text-muted">
        {me.error && !(me.error instanceof ApiError && me.error.status === 401) ? (
          <div className="flex max-w-md flex-col gap-3">
            <ProblemNote error={me.error} />
            <button className="text-link" onClick={() => void me.refetch()}>
              {tc('retry')}
            </button>
          </div>
        ) : (
          <Spinner label={tc('loading')} />
        )}
      </div>
    );

  const active = (href: string) =>
    href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);

  const nav = (
    <nav aria-label={t('menu')} className="flex flex-1 flex-col gap-1">
      {ITEMS.map((n) => (
        <Link
          key={n.href}
          href={n.href}
          aria-current={active(n.href) ? 'page' : undefined}
          className={cn(
            'px-nav-link flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium',
            !active(n.href) && 'text-rail-fg',
          )}
        >
          <Icon3D icon={n.icon} tone={n.tone} size="sm" />
          {t(n.label)}
        </Link>
      ))}
      {ib.data?.brokers.length ? (
        <div className="mt-4 flex flex-col gap-2 rounded-2xl border border-accent/40 bg-accent/10 p-3 text-text shadow-[0_0_24px_-12px_var(--fd-accent)]">
          <p className="text-xs text-muted">{t('ibSide')}</p>
          {ib.data.brokers.map((b) => (
            <IbButton key={b.link} ib={b} />
          ))}
        </div>
      ) : null}
      <button
        onClick={() => void signOut()}
        className="px-nav-link mt-auto flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-rail-fg"
      >
        <span className="grid size-8 place-items-center">
          <LogOut className="size-5 rtl:-scale-x-100" aria-hidden />
        </span>
        {tc('signOut')}
      </button>
    </nav>
  );

  return (
    <PortalMeContext.Provider value={me.data}>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:start-2 focus:top-2 focus:z-50 focus:rounded focus:bg-surface focus:p-2"
      >
        {tc('skipToContent')}
      </a>
      <div className="flex min-h-dvh">
        <aside className="px-side sticky top-0 hidden h-dvh w-64 shrink-0 flex-col gap-5 overflow-y-auto border-e p-4 md:flex">
          <Link
            href="/"
            className="px-orbit mx-auto grid w-28 place-items-center transition-transform hover:scale-105"
            aria-label={t('home')}
          >
            <span className="px-glow" aria-hidden />
            <Logo className="w-16" />
          </Link>
          {nav}
        </aside>

        {open ? (
          <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal="true">
            <button
              className="px-fade absolute inset-0 bg-black/50 backdrop-blur-sm"
              aria-label={tc('close')}
              onClick={() => {
                setOpen(false);
              }}
            />
            <aside className="px-side px-drawer absolute inset-y-0 start-0 flex w-72 max-w-[85%] flex-col gap-4 overflow-y-auto border-e p-4 pb-24 shadow-2xl">
              <div className="flex items-center justify-between">
                <Logo className="w-14" />
                <button
                  className="rounded-md p-2 text-rail-fg"
                  aria-label={tc('close')}
                  onClick={() => {
                    setOpen(false);
                  }}
                >
                  <X className="size-5" aria-hidden />
                </button>
              </div>
              {nav}
            </aside>
          </div>
        ) : null}

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="px-head sticky top-0 z-20 flex h-14 items-center gap-2 border-b px-3 md:px-6">
            <button
              className="rounded-md p-2 text-muted hover:bg-surface2 md:hidden"
              aria-label={t('menu')}
              aria-expanded={open}
              onClick={() => {
                setOpen(true);
              }}
            >
              <Menu className="size-5" aria-hidden />
            </button>
            <Link href="/" className="md:hidden" aria-label={t('home')}>
              <Logo className="w-9" />
            </Link>
            {ib.data?.brokers.length ? (
              <Link
                href="/#ib"
                className="rounded-full bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg md:hidden"
              >
                {t('freeEa')}
              </Link>
            ) : null}
            <div className="ms-auto flex items-center gap-1">
              <span className="hidden items-center gap-2 px-2 text-sm text-muted sm:flex">
                <span
                  className="grid size-8 place-items-center rounded-full bg-gradient-to-br from-emerald-500 via-sky-500 to-amber-400 text-xs font-bold text-white shadow-[0_0_16px_-4px_#10b981]"
                  aria-hidden
                >
                  {me.data.displayName.trim().charAt(0).toUpperCase()}
                </span>
                {me.data.displayName}
              </span>
              <ThemeToggle />
              <LanguageToggle />
            </div>
          </header>
          <main id="main" className="mx-auto w-full max-w-6xl flex-1 p-4 pb-28 md:p-6 md:pb-10">
            <div key={pathname} className="px-page flex flex-col">
              {children}
            </div>
          </main>
        </div>
      </div>

      {/* Phones: the main pages one thumb away at the bottom. */}
      <nav
        aria-label={t('menu')}
        className="px-tabbar fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t md:hidden"
      >
        {ITEMS.map((n) => (
          <Link
            key={n.href}
            href={n.href}
            aria-current={active(n.href) ? 'page' : undefined}
            className="px-tab flex min-w-0 flex-col items-center gap-1 px-1 pt-2 pb-2 text-[0.65rem] font-medium text-muted"
          >
            <Icon3D icon={n.icon} tone={n.tone} size="sm" />
            <span className="w-full truncate text-center">{t(n.label)}</span>
          </Link>
        ))}
      </nav>
    </PortalMeContext.Provider>
  );
}

export { QueryState } from '../ui/query-state';
