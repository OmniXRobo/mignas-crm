'use client';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { ChatDashboard } from '../inbox/dashboard';
import { YesterdaySocial } from '../social/report/widget';
import { type NavItem, navFor } from '../staff-shell';
import { WorkSummary } from '../workspace/summary';
import { Badge } from '../ui/badge';
import { Card } from '../ui/card';

/** One line under each shortcut; every menu item needs one, so a new page cannot show a blank. */
const CARD_TEXT = {
  inbox: 'inboxCard',
  clients: 'clientsCard',
  board: 'boardCard',
  reports: 'reportsCard',
  myPerformance: 'myPerformanceCard',
  appointments: 'appointmentsCard',
  attendance: 'attendanceCard',
  files: 'filesCard',
  templates: 'templatesCard',
  catalogue: 'catalogueCard',
  leads: 'leadsCard',
  social: 'socialCard',
  socialPosts: 'socialPostsCard',
  store: 'storeCard',
  payments: 'paymentsCard',
  licences: 'licencesCard',
  accounts: 'accountsCard',
  users: 'usersCard',
  roles: 'rolesCard',
  audit: 'auditCard',
  flags: 'flagsCard',
  settings: 'settingsCard',
  socialManage: 'socialManageCard',
  leadAutomation: 'leadAutomationCard',
  myLeads: 'myLeadsCard',
  myCustomers: 'clientsCard',
  myWhatsapp: 'myWhatsappCard',
  email: 'emailCard',
  followUps: 'followUpsCard',
  tasks: 'tasksCard',
  myProfile: 'settingsCard',
} as const satisfies Record<Exclude<NavItem['label'], 'home' | 'dashboard'>, string>;

export function HomePage() {
  const t = useTranslations('home');
  const tn = useTranslations('nav');
  const me = useMe();
  const dates = useDates();
  const cards = navFor(me).filter((n) => n.label !== 'home' && n.label !== 'dashboard');
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-muted">{dates.day(new Date().toISOString())}</p>
          <h1 className="text-2xl font-semibold sm:text-3xl">
            {t('greeting', { name: me.displayName })}
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
          <span>{t('yourRoles')}:</span>
          {me.roles.map((r) => (
            <Badge key={r.key} tone="primary">
              {r.name}
            </Badge>
          ))}
        </div>
      </div>
      {me.can('task.read') ? <WorkSummary /> : null}
      {me.can('social_report.read') ? <YesterdaySocial /> : null}
      {me.can('conversation.read') ? (
        <ChatDashboard />
      ) : (
        <Card className="fd-wall border-none">
          <p className="max-w-2xl rounded-lg bg-bubble-out p-3 text-sm text-text shadow-sm">
            {t('phase')}
          </p>
        </Card>
      )}
      <section aria-labelledby="shortcuts">
        <h2 id="shortcuts" className="mb-3 text-sm font-medium text-muted">
          {t('shortcuts')}
        </h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {cards.map((n) => (
            <Link key={n.href} href={n.href} className="group">
              <Card className="flex h-full items-start gap-3 rounded-2xl p-4 transition group-hover:-translate-y-0.5 group-hover:border-primary group-hover:shadow-md motion-reduce:transform-none">
                <span
                  aria-hidden
                  className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-surface2 text-link"
                >
                  <n.icon className="size-5" />
                </span>
                <div>
                  <p className="font-medium">{tn(n.label)}</p>
                  <p className="mt-1 text-sm text-muted">
                    {n.label !== 'home' && n.label !== 'dashboard' && t(CARD_TEXT[n.label])}
                  </p>
                </div>
              </Card>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
