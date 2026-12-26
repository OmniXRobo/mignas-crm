'use client';

import type { MeResponse, PermissionKey } from '@flydesk/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bot,
  CalendarClock,
  CalendarCheck,
  ClipboardList,
  Contact,
  Flag,
  FolderOpen,
  LayoutGrid,
  Mail,
  LayoutTemplate,
  House,
  KeyRound,
  LogOut,
  MapPinCheck,
  Megaphone,
  Menu,
  MessageCircle,
  MessagesSquare,
  type LucideIcon,
  ScrollText,
  ShoppingBag,
  ServerCog,
  Settings,
  ShieldCheck,
  Smartphone,
  SquareCheckBig,
  UserRound,
  UserRoundSearch,
  Users,
  TrendingUp,
  Wallet,
  Workflow,
  X,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useContext, useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { MeContext } from '@/lib/me';
import { applyPrefs } from '@/lib/prefs';
import { ChangePasswordForm } from './auth/change-password';
import { NoticeBell } from './workspace/notices';
import { LanguageToggle } from './language-toggle';
import { useChatAlerts } from './inbox/alerts';
import { AppointmentAlarm } from './appointments/appointments';
import { AttendanceIndicator } from './attendance/tracker';
import { CallCenter } from './inbox/calls';
import { useLiveUpdates } from '@/lib/live';
import { Logo } from './logo';
import { ThemeToggle } from './theme-toggle';
import { cn } from './ui/cn';
import { ProblemNote } from './ui/problem';
import { Spinner } from './ui/spinner';

export interface NavItem {
  href: string;
  label:
    | 'home'
    | 'dashboard'
    | 'myLeads'
    | 'myCustomers'
    | 'myWhatsapp'
    | 'email'
    | 'followUps'
    | 'tasks'
    | 'myProfile'
    | 'inbox'
    | 'clients'
    | 'board'
    | 'reports'
    | 'myPerformance'
    | 'appointments'
    | 'attendance'
    | 'files'
    | 'templates'
    | 'catalogue'
    | 'leads'
    | 'social'
    | 'socialPosts'
    | 'socialManage'
    | 'leadAutomation'
    | 'store'
    | 'payments'
    | 'licences'
    | 'accounts'
    | 'users'
    | 'roles'
    | 'audit'
    | 'flags'
    | 'settings';
  icon: LucideIcon;
  /** Shown when the user holds any of these. */
  permission?: PermissionKey | PermissionKey[];
  /** Other pages that light this item (My WhatsApp is the chats and the number page). */
  also?: string[];
}

const BOTTOM_BAR: ReadonlySet<NavItem['label']> = new Set([
  'home',
  'inbox',
  'clients',
  'board',
  'store',
  'settings',
]);
const CONSULTANT_BOTTOM_BAR: ReadonlySet<NavItem['label']> = new Set([
  'dashboard',
  'myWhatsapp',
  'myLeads',
  'myCustomers',
  'followUps',
]);
const BOTTOM_BAR_MAX = 5;

/** The phone's bottom bar: the main items, with Files filling a free place (no EA store). */
function bottomBar(items: readonly NavItem[], consultant: boolean): NavItem[] {
  if (consultant) return items.filter((n) => CONSULTANT_BOTTOM_BAR.has(n.label));
  const main = items.filter((n) => BOTTOM_BAR.has(n.label));
  const files = items.find((n) => n.label === 'files');
  if (!files || main.length >= BOTTOM_BAR_MAX) return main;
  const at = main.findIndex((n) => n.label === 'settings');
  return at < 0 ? [...main, files] : [...main.slice(0, at), files, ...main.slice(at)];
}

export function navAllowed(n: NavItem, permissions: readonly string[]): boolean {
  if (!n.permission) return true;
  const keys: PermissionKey[] = Array.isArray(n.permission) ? n.permission : [n.permission];
  return keys.some((k) => permissions.includes(k));
}

/** Only modules that have shipped appear here; each is hidden without its read permission. */
export const NAV: NavItem[] = [
  { href: '/', label: 'home', icon: House },
  { href: '/inbox', label: 'inbox', icon: MessageCircle, permission: 'conversation.read' },
  { href: '/clients', label: 'clients', icon: Contact, permission: 'conversation.read' },
  { href: '/board', label: 'board', icon: LayoutGrid, permission: 'conversation.read' },
  { href: '/reports', label: 'reports', icon: TrendingUp, permission: 'conversation.read' },
  {
    href: '/appointments',
    label: 'appointments',
    icon: CalendarClock,
    permission: 'conversation.read',
  },
  {
    href: '/attendance',
    label: 'attendance',
    icon: MapPinCheck,
    permission: ['attendance.record', 'attendance.read'],
  },
  { href: '/files', label: 'files', icon: FolderOpen, permission: 'conversation.read' },
  { href: '/my-leads', label: 'myLeads', icon: UserRoundSearch, permission: 'conversation.read' },
  { href: '/leads', label: 'leads', icon: ClipboardList, permission: 'conversation.assign' },
  { href: '/email', label: 'email', icon: Mail, permission: 'email.use' },
  { href: '/follow-ups', label: 'followUps', icon: CalendarCheck, permission: 'task.read' },
  { href: '/tasks', label: 'tasks', icon: SquareCheckBig, permission: 'task.read' },
  {
    href: '/my-whatsapp',
    label: 'myWhatsapp',
    icon: Smartphone,
    permission: 'conversation.reply',
  },
  { href: '/templates', label: 'templates', icon: LayoutTemplate, permission: 'template.submit' },
  { href: '/catalogue', label: 'catalogue', icon: ShoppingBag, permission: 'catalog.manage' },
  {
    href: '/lead-automation',
    label: 'leadAutomation',
    icon: Workflow,
    permission: 'lead_routing.read',
  },
  { href: '/social', label: 'social', icon: MessagesSquare, permission: 'social_inbox.read' },
  // The older AI posts page (/social/posts) stays reachable by address; Social media management
  // covers creating, scheduling and results in one place (ADR 0061).
  {
    href: '/social/manage',
    label: 'socialManage',
    icon: Megaphone,
    permission: ['social_post.create', 'social_post.approve', 'social_account.manage'],
  },
  { href: '/store', label: 'store', icon: Bot, permission: 'product.read' },
  { href: '/store/payments', label: 'payments', icon: Wallet, permission: 'payment.read' },
  { href: '/store/licences', label: 'licences', icon: KeyRound, permission: 'license.read' },
  {
    href: '/store/accounts',
    label: 'accounts',
    icon: ServerCog,
    permission: 'trading_account.read',
  },
  { href: '/users', label: 'users', icon: Users, permission: 'user.read' },
  { href: '/roles', label: 'roles', icon: ShieldCheck, permission: 'role.read' },
  { href: '/audit', label: 'audit', icon: ScrollText, permission: 'audit_log.read' },
  { href: '/features', label: 'flags', icon: Flag, permission: 'feature_flag.read' },
  { href: '/settings', label: 'settings', icon: Settings },
];

/**
 * The consultant's menu (ADR 0062): only the everyday work. Lead automation, assignment rules,
 * users, roles, features and the other admin screens stay with Admins and managers; the API
 * refuses them on its own as well.
 */
export const CONSULTANT_NAV: NavItem[] = [
  { href: '/', label: 'dashboard', icon: House },
  { href: '/my-leads', label: 'myLeads', icon: UserRoundSearch, permission: 'conversation.read' },
  { href: '/clients', label: 'myCustomers', icon: Contact, permission: 'conversation.read' },
  {
    href: '/reports',
    label: 'myPerformance',
    icon: TrendingUp,
    permission: 'conversation.read',
  },
  {
    href: '/inbox',
    label: 'myWhatsapp',
    icon: MessageCircle,
    permission: 'conversation.read',
    also: ['/my-whatsapp'],
  },
  { href: '/email', label: 'email', icon: Mail, permission: 'email.use' },
  { href: '/follow-ups', label: 'followUps', icon: CalendarCheck, permission: 'task.read' },
  { href: '/tasks', label: 'tasks', icon: SquareCheckBig, permission: 'task.read' },
  {
    href: '/appointments',
    label: 'appointments',
    icon: CalendarClock,
    permission: 'conversation.read',
  },
  { href: '/attendance', label: 'attendance', icon: MapPinCheck, permission: 'attendance.record' },
  { href: '/files', label: 'files', icon: FolderOpen, permission: 'conversation.read' },
  { href: '/social', label: 'social', icon: MessagesSquare, permission: 'social_inbox.read' },
  {
    href: '/social/manage',
    label: 'socialManage',
    icon: Megaphone,
    permission: ['social_post.create', 'social_post.approve', 'social_account.manage'],
  },
  // The EA store screens for their own clients, where the business has that module (ADR 0036).
  { href: '/store', label: 'store', icon: Bot, permission: 'product.read' },
  { href: '/store/payments', label: 'payments', icon: Wallet, permission: 'payment.read' },
  { href: '/store/licences', label: 'licences', icon: KeyRound, permission: 'license.read' },
  {
    href: '/store/accounts',
    label: 'accounts',
    icon: ServerCog,
    permission: 'trading_account.read',
  },
  { href: '/settings', label: 'myProfile', icon: UserRound },
];

/** Admin screens a consultant never opens, even by address. */
const ADMIN_PATHS = [
  '/users',
  '/roles',
  '/audit',
  '/features',
  '/lead-automation',
  '/leads',
  '/templates',
  '/catalogue',
  '/settings/whatsapp',
  '/settings/apps',
];

/**
 * A consultant: a front-line role (level 3 and below) that does not hand out chats. Admins,
 * owners and managers keep the full menu.
 */
export function isConsultant(me: Pick<MeResponse, 'level' | 'permissions'>): boolean {
  return me.level >= 3 && !me.permissions.includes('conversation.assign');
}

/** The menu this person sees. */
export function navFor(me: Pick<MeResponse, 'level' | 'permissions'>): NavItem[] {
  return (isConsultant(me) ? CONSULTANT_NAV : NAV).filter(
    (n) =>
      navAllowed(n, me.permissions) &&
      // The Founder is never given chats, leads or numbers (ADR 0015).
      !(me.level === 0 && (n.label === 'myWhatsapp' || n.label === 'myLeads')),
  );
}

/** Counts for the social menu items, refreshed by live updates (topic `social`). */
function useSocialBadges(permissions: readonly string[]): { threads: number; posts: number } {
  const inbox = permissions.includes('social_inbox.read');
  const approve = permissions.includes('social_post.approve');
  const threads = useQuery({
    queryKey: ['social', 'badge', 'threads'],
    queryFn: () => api<{ threads: number }>('/social/threads/unread'),
    enabled: inbox,
    refetchInterval: 120_000,
  });
  const posts = useQuery({
    queryKey: ['social', 'badge', 'posts'],
    queryFn: () => api<{ posts: number }>('/social/posts/waiting'),
    enabled: approve,
    refetchInterval: 120_000,
  });
  return { threads: threads.data?.threads ?? 0, posts: posts.data?.posts ?? 0 };
}

/** Unread mail in the person's own inbox (ADR 0065); nothing until a mailbox is connected. */
function useMailBadge(enabled: boolean): number {
  const q = useQuery({
    queryKey: ['email', 'unread'],
    queryFn: () => api<{ unread: number | null }>('/email/unread'),
    enabled,
    refetchInterval: 120_000,
    retry: false,
  });
  return q.data?.unread ?? 0;
}

export function StaffShell({ children }: { children: ReactNode }) {
  const t = useTranslations('nav');
  const tc = useTranslations('common');
  const tp = useTranslations('password');
  const router = useRouter();
  const pathname = usePathname();
  const locale = useLocale();
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<MeResponse>('/auth/me') });
  useLiveUpdates(Boolean(me.data));
  const unreadChats = useChatAlerts(Boolean(me.data?.permissions.includes('conversation.read')));
  const social = useSocialBadges(me.data?.permissions ?? []);
  const unreadMail = useMailBadge(Boolean(me.data?.permissions.includes('email.use')));
  /** Unread chats on Chats; unread social threads and posts waiting for approval on theirs. */
  const badge = (label: NavItem['label']): number =>
    label === 'inbox' || label === 'myWhatsapp'
      ? unreadChats
      : label === 'email'
        ? unreadMail
        : label === 'social'
          ? social.threads
          : label === 'socialPosts'
            ? social.posts
            : 0;
  const ta = useTranslations('alerts');
  const [drawer, setDrawer] = useState(false);
  useEffect(() => {
    setDrawer(false);
  }, [pathname]);

  useEffect(() => {
    if (me.error instanceof ApiError && me.error.status === 401)
      router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [me.error, router, pathname]);

  // Keep the render-time cookies in step with the profile (e.g. after signing in elsewhere).
  useEffect(() => {
    if (!me.data) return;
    applyPrefs(me.data.preferences);
    if (me.data.preferences.locale !== locale) router.refresh();
  }, [me.data, locale, router]);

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

  // Signed in with a one-time password: the API blocks everything else until it is replaced.
  if (me.data.passwordMustChange)
    return (
      <main className="fd-wall flex min-h-dvh items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 shadow-lg sm:p-8">
          <div className="mb-6 flex items-center justify-between gap-4">
            <Logo className="w-16" />
            <LanguageToggle />
          </div>
          <h1 className="mb-1 text-xl font-semibold">{tp('firstTitle')}</h1>
          <p className="mb-4 text-sm text-muted">{tp('firstHelp')}</p>
          <ChangePasswordForm onDone={() => void qc.invalidateQueries({ queryKey: ['me'] })} />
        </div>
      </main>
    );

  const consultant = isConsultant(me.data);
  const items = navFor(me.data);
  const matches = (href: string) =>
    href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
  // The most specific item wins, so "/store/payments" lights Payments, not Store.
  const current = items
    .flatMap((n) => [n.href, ...(n.also ?? [])].map((h) => ({ h, n })))
    .filter((x) => matches(x.h))
    .sort((a, b) => b.h.length - a.h.length)[0]?.n.href;
  const blocked = consultant && ADMIN_PATHS.some((p) => matches(p));
  const active = (href: string) => href === current;
  const savedMode = (theme: 'light' | 'dark') => {
    void api('/auth/me/preferences', { method: 'PATCH', body: { theme } })
      .then(() => qc.invalidateQueries({ queryKey: ['me'] }))
      .catch(() => undefined);
  };

  const signOut = async () => {
    await api('/auth/logout', { method: 'POST', noRefresh: true }).catch(() => undefined);
    qc.clear();
    router.replace('/login');
  };

  return (
    <MeContext.Provider value={me.data}>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:start-2 focus:top-2 focus:z-50 focus:rounded focus:bg-surface focus:p-2"
      >
        {tc('skipToContent')}
      </a>
      <div className="flex min-h-dvh">
        {/* Left rail, as in WhatsApp desktop */}
        <nav
          aria-label={t('menu')}
          className="sticky top-0 hidden h-dvh w-20 shrink-0 flex-col items-center gap-1 overflow-y-auto border-e border-line bg-rail py-3 md:flex"
        >
          <Link href="/" className="mb-3 block w-12" aria-label={tc('appName')}>
            <Logo className="w-12" />
          </Link>
          {items.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              aria-current={active(n.href) ? 'page' : undefined}
              className={cn(
                'flex w-16 flex-col items-center gap-1 rounded-xl py-2 text-[11px] leading-tight',
                active(n.href)
                  ? 'bg-rail-active text-rail-active-fg'
                  : 'text-rail-fg hover:bg-surface2/40',
              )}
            >
              <span className="relative">
                <n.icon className="size-5" aria-hidden />
                {badge(n.label) ? (
                  <>
                    <span
                      aria-hidden
                      className="absolute -end-2 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-accent-fg"
                    >
                      {badge(n.label) > 99 ? '99+' : badge(n.label)}
                    </span>
                    <span className="sr-only">{ta('badge', { count: badge(n.label) })}</span>
                  </>
                ) : null}
              </span>
              <span className="text-center">{t(n.label)}</span>
            </Link>
          ))}
          <button
            onClick={() => void signOut()}
            className="mt-auto flex w-16 flex-col items-center gap-1 rounded-xl py-2 text-[11px] text-rail-fg hover:bg-surface2/40"
          >
            <LogOut className="size-5 rtl:-scale-x-100" aria-hidden />
            <span>{tc('signOut')}</span>
          </button>
        </nav>

        <div className="flex min-w-0 flex-1 flex-col pb-16 md:pb-0">
          <header className="flex h-14 items-center justify-between gap-3 border-b border-line bg-surface px-4">
            <button
              className="rounded-md p-2 text-muted hover:bg-surface2 md:hidden"
              aria-label={t('menu')}
              aria-expanded={drawer}
              onClick={() => {
                setDrawer(true);
              }}
            >
              <Menu className="size-5" aria-hidden />
            </button>
            <Link href="/" className="md:hidden" aria-label={tc('appName')}>
              <Logo className="w-10" />
            </Link>
            <div className="ms-auto flex items-center gap-1 text-sm">
              <AttendanceIndicator enabled={me.data.permissions.includes('attendance.record')} />
              <NoticeBell />
              <span className="hidden px-2 text-muted sm:inline">{me.data.displayName}</span>
              <ThemeToggle onChange={savedMode} />
            </div>
          </header>
          <main
            id="main"
            className={cn(
              'w-full flex-1',
              // The inbox fills the screen edge to edge, like WhatsApp.
              pathname === '/inbox' || pathname.startsWith('/inbox/')
                ? 'min-h-0'
                : 'mx-auto max-w-6xl p-4 md:p-6',
            )}
          >
            {blocked ? (
              <p className="text-muted">{tc('notAllowed')}</p>
            ) : (
              <CallCenter>{children}</CallCenter>
            )}
            <AppointmentAlarm />
          </main>
        </div>

        {/* Side drawer on phones with every module (item 19). */}
        {drawer ? (
          <div
            className="fixed inset-0 z-40 md:hidden"
            role="dialog"
            aria-modal="true"
            aria-label={t('menu')}
          >
            <button
              className="absolute inset-0 bg-black/40"
              aria-label={tc('close')}
              onClick={() => {
                setDrawer(false);
              }}
            />
            <nav className="absolute inset-y-0 start-0 flex w-72 max-w-[85%] flex-col gap-1 overflow-y-auto bg-rail p-4 shadow-xl">
              <div className="mb-3 flex items-center justify-between">
                <Logo className="w-12" />
                <button
                  className="rounded-md p-2 text-rail-fg"
                  aria-label={tc('close')}
                  onClick={() => {
                    setDrawer(false);
                  }}
                >
                  <X className="size-5" aria-hidden />
                </button>
              </div>
              {items.map((n) => (
                <Link
                  key={n.href}
                  href={n.href}
                  aria-current={active(n.href) ? 'page' : undefined}
                  className={cn(
                    'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium',
                    active(n.href)
                      ? 'bg-rail-active text-rail-active-fg'
                      : 'text-rail-fg hover:bg-surface2/40',
                  )}
                >
                  <n.icon className="size-5 shrink-0" aria-hidden />
                  {t(n.label)}
                  {badge(n.label) ? (
                    <span className="ms-auto rounded-full bg-accent px-1.5 text-[11px] font-semibold text-accent-fg">
                      {badge(n.label) > 99 ? '99+' : badge(n.label)}
                    </span>
                  ) : null}
                </Link>
              ))}
              <button
                onClick={() => void signOut()}
                className="mt-auto flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-rail-fg hover:bg-surface2/40"
              >
                <LogOut className="size-5 rtl:-scale-x-100" aria-hidden />
                {tc('signOut')}
              </button>
            </nav>
          </div>
        ) : null}

        {/* Bottom bar on phones: the everyday modules; the menu has the rest. */}
        <nav
          aria-label={t('menu')}
          className="fixed inset-x-0 bottom-0 z-30 flex h-16 border-t border-line bg-surface md:hidden"
        >
          {bottomBar(items, consultant).map((n) => (
            <Link
              key={n.href}
              href={n.href}
              aria-current={active(n.href) ? 'page' : undefined}
              className={cn(
                'flex flex-1 flex-col items-center justify-center gap-0.5 text-[10px]',
                active(n.href) ? 'text-link' : 'text-muted',
              )}
            >
              <span className="relative">
                <n.icon className="size-5" aria-hidden />
                {badge(n.label) ? (
                  <>
                    <span
                      aria-hidden
                      className="absolute -end-2 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-accent-fg"
                    >
                      {badge(n.label) > 99 ? '99+' : badge(n.label)}
                    </span>
                    <span className="sr-only">{ta('badge', { count: badge(n.label) })}</span>
                  </>
                ) : null}
              </span>
              <span>{t(n.label)}</span>
            </Link>
          ))}
        </nav>
      </div>
    </MeContext.Provider>
  );
}

/** Page wrapper: title plus a permission gate. */
export function Page({
  title,
  permission,
  actions,
  children,
}: {
  title: string;
  permission?: PermissionKey | PermissionKey[];
  actions?: ReactNode;
  children: ReactNode;
}) {
  const tc = useTranslations('common');
  const me = useContext(MeContext);
  const allowed =
    !permission ||
    navAllowed({ href: '', label: 'home', icon: House, permission }, me?.permissions ?? []);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{title}</h1>
        {allowed ? actions : null}
      </div>
      {allowed ? children : <p className="text-muted">{tc('notAllowed')}</p>}
    </div>
  );
}
