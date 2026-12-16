'use client';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useMe } from '@/lib/me';
import { ChatDashboard } from '../inbox/dashboard';
import { type NavItem, navFor } from '../staff-shell';
import { WorkSummary } from '../workspace/summary';
import { Badge } from '../ui/badge';
import { Card } from '../ui/card';

/** One line under each shortcut; every menu item needs one, so a new page cannot show a blank. */
const CARD_TEXT = {
  inbox: 'inboxCard',
  clients: 'clientsCard',
  board: 'boardCard',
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
  const cards = navFor(me).filter((n) => n.label !== 'home' && n.label !== 'dashboard');
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('greeting', { name: me.displayName })}</h1>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">
          <span>{t('yourRoles')}:</span>
          {me.roles.map((r) => (
            <Badge key={r.key} tone="primary">
              {r.name}
            </Badge>
          ))}
        </div>
      </div>
      {me.can('task.read') ? <WorkSummary /> : null}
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
              <Card className="flex h-full items-start gap-3 transition group-hover:border-primary">
                <n.icon className="mt-0.5 size-5 text-link" aria-hidden />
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
