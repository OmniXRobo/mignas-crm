'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Card } from '../ui/card';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { Switch } from '../ui/switch';

interface Flag {
  key: string;
  enabled: boolean;
  description: string;
  updatedAt: string;
}

export function FeaturesPage() {
  const t = useTranslations('flags');
  const me = useMe();
  const dates = useDates();
  const qc = useQueryClient();
  const toast = useToast();
  const flags = useQuery({
    queryKey: ['flags'],
    queryFn: () => api<Flag[]>('/feature-flags'),
    enabled: me.can('feature_flag.read'),
  });
  const toggle = useMutation({
    mutationFn: (v: { key: string; enabled: boolean }) =>
      api(`/feature-flags/${encodeURIComponent(v.key)}`, {
        method: 'PATCH',
        body: { enabled: v.enabled },
      }),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['flags'] }),
    onError: (e) => {
      toast(e.message, 'danger');
    },
  });
  const canManage = me.can('feature_flag.manage');

  return (
    <Page title={t('title')} permission="feature_flag.read">
      <p className="text-sm text-muted">{t('help')}</p>
      {flags.isPending ? (
        <Spinner />
      ) : flags.error ? (
        <ProblemNote error={flags.error} />
      ) : (
        <Card className="divide-y divide-line p-0">
          {flags.data.map((f) => (
            <div key={f.key} className="flex items-center justify-between gap-4 p-4">
              <div className="min-w-0">
                <p className="font-medium">{f.description}</p>
                <p className="text-xs text-muted">
                  <code dir="ltr">{f.key}</code> ·{' '}
                  {t('updated', { when: dates.relative(f.updatedAt) })}
                </p>
              </div>
              <div className="flex items-center gap-2 text-sm text-muted">
                <span>{f.enabled ? t('enabled') : t('disabled')}</span>
                <Switch
                  label={f.description}
                  checked={f.enabled}
                  disabled={!canManage || toggle.isPending}
                  onCheckedChange={(enabled) => {
                    toggle.mutate({ key: f.key, enabled });
                  }}
                />
              </div>
            </div>
          ))}
        </Card>
      )}
    </Page>
  );
}
