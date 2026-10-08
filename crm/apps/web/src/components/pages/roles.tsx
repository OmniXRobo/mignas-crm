'use client';

import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';
import { Page } from '../staff-shell';
import { Badge } from '../ui/badge';
import { Card } from '../ui/card';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

interface RoleView {
  id: string;
  key: string;
  name: string;
  level: number;
  department: string | null;
  hrDomain: boolean;
  userCount: number;
  permissions: {
    key: string;
    scope: 'own' | 'team' | 'department' | 'branch' | 'all';
    approval: boolean;
  }[];
}

export function RolesPage() {
  const t = useTranslations('roles');
  const me = useMe();
  const roles = useQuery({
    queryKey: ['roles'],
    queryFn: () => api<RoleView[]>('/roles'),
    enabled: me.can('role.read'),
  });
  return (
    <Page title={t('title')} permission="role.read">
      {roles.isPending ? (
        <Spinner />
      ) : roles.error ? (
        <ProblemNote error={roles.error} />
      ) : (
        <div className="flex flex-col gap-3">
          {roles.data.map((r) => (
            <Card key={r.id} className="p-0">
              <details>
                <summary className="flex cursor-pointer flex-wrap items-center gap-3 p-4">
                  <span className="font-medium">{r.name}</span>
                  <Badge>{t('level', { level: r.level })}</Badge>
                  {r.hrDomain ? <Badge tone="warning">{t('hr')}</Badge> : null}
                  <span className="ms-auto text-sm text-muted">
                    {t('members', { count: r.userCount })} ·{' '}
                    {t('permissions', { count: r.permissions.length })}
                  </span>
                </summary>
                <ul className="grid gap-x-6 gap-y-1 border-t border-line p-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
                  {r.permissions.map((p) => (
                    <li key={`${p.key}:${p.scope}`} className="flex flex-wrap items-center gap-2">
                      <code dir="ltr" className="text-xs">
                        {p.key}
                      </code>
                      <span className="text-xs text-muted">{t(`scope_${p.scope}`)}</span>
                      {p.approval ? (
                        <span className="text-xs text-warning">{t('needsApproval')}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </details>
            </Card>
          ))}
        </div>
      )}
    </Page>
  );
}
