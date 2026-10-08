'use client';

import type { PermissionKey } from '@flydesk/shared';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useMe } from '@/lib/me';
import { cn } from '../ui/cn';

const TABS: {
  href: string;
  label: 'eas' | 'payments' | 'licences' | 'accounts' | 'settings';
  permission: PermissionKey[];
}[] = [
  { href: '/store', label: 'eas', permission: ['product.read'] },
  { href: '/store/payments', label: 'payments', permission: ['payment.read'] },
  { href: '/store/licences', label: 'licences', permission: ['license.read'] },
  { href: '/store/accounts', label: 'accounts', permission: ['trading_account.read'] },
  {
    href: '/store/settings',
    label: 'settings',
    permission: ['product.manage', 'payment.read', 'integration.manage'],
  },
];

/** The store's sections, each shown only to people who may open it. */
export function StoreTabs() {
  const t = useTranslations('storeTabs');
  const me = useMe();
  const pathname = usePathname();
  const tabs = TABS.filter((tab) => tab.permission.some((p) => me.can(p)));
  return (
    <nav aria-label={t('label')} className="-mt-2 overflow-x-auto border-b border-line">
      <ul className="flex min-w-max gap-1">
        {tabs.map((tab) => {
          const active =
            tab.href === '/store' ? pathname === '/store' : pathname.startsWith(tab.href);
          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'inline-block border-b-2 px-3 py-2 text-sm font-medium',
                  active
                    ? 'border-primary text-text'
                    : 'border-transparent text-muted hover:text-text',
                )}
              >
                {t(tab.label)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
