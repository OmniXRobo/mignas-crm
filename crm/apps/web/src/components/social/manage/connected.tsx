'use client';

import {
  type HoldView,
  SOCIAL_PLATFORMS,
  type SocialLibraryOptions,
  type SocialSetupView,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck, Sparkles } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Card } from '../../ui/card';
import { Dialog } from '../../ui/dialog';
import { ProblemNote } from '../../ui/problem';
import { QueryState } from '../../ui/query-state';
import { AiSettingsCard } from '../ai-settings';
import { PLATFORM_LABEL, PlatformIcon } from '../platform';
import { RulesCard } from './accounts';
import { PlatformCard } from '../settings';
import { SignInNote } from '../sign-in-note';
import { DestinationsCard } from './accounts';
import { GroupsCard } from './groups-simple';
import { HoldsCard } from './group-library';

const SETUP_KEY = ['social', 'setup'] as const;

/** Where each kind of destination is published: automatically (official API) or prepared. */
const SUPPORT: { key: string; auto: boolean }[] = [
  { key: 'facebookPages', auto: true },
  { key: 'instagram', auto: true },
  { key: 'linkedinPages', auto: true },
  // With the personal-profile app (ADR 0069).
  { key: 'linkedinProfiles', auto: true },
  { key: 'x', auto: true },
  { key: 'facebookGroups', auto: false },
  { key: 'linkedinGroups', auto: false },
  { key: 'xCommunities', auto: false },
  // Videos and Shorts on the connected channel (ADR 0068).
  { key: 'youtube', auto: true },
  // Through the business's own Buffer account (ADR 0071).
  { key: 'tiktok', auto: true },
  { key: 'pinterest', auto: true },
  { key: 'snapchat', auto: false },
];

/**
 * Connected Accounts (ADR 0061): every connected account with its status and a Check Connection
 * button, the groups imported from the platforms, places that are posted by hand, paused
 * publishing, and the AI settings.
 */
export function ConnectedAccountsTab({ options }: { options: SocialLibraryOptions }) {
  const t = useTranslations('socialSimple');
  const params = useSearchParams();
  const connected = params.get('connected');
  const error = params.get('error');
  const manage = options.can.manage;
  const holds = useQuery({
    queryKey: ['social', 'group-library', 'holds', 'open'],
    queryFn: () => api<HoldView[]>('/social/group-library/holds?status=open'),
  });
  const [aiOpen, setAiOpen] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      {connected ? (
        <p
          role="status"
          className="rounded-lg border border-line bg-surface2 p-3 text-sm text-success"
        >
          {t('accounts.connected', {
            platform:
              (PLATFORM_LABEL as Record<string, string | undefined>)[connected] ?? connected,
          })}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-lg border border-danger p-3 text-sm text-danger">
          {t('accounts.connectError', { reason: error })}
        </p>
      ) : null}
      {(holds.data ?? []).filter((h) => !h.resolvedAt).length ? (
        <HoldsCard holds={(holds.data ?? []).filter((h) => !h.resolvedAt)} canManage={manage} />
      ) : null}
      {manage ? <AccountsCard /> : <ReadOnlyAccounts options={options} />}
      <GroupsCard options={options} />
      <Card className="flex flex-col gap-2">
        <h2 className="font-semibold">{t('support.title')}</h2>
        <p className="text-sm text-muted">{t('support.help')}</p>
        <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          {SUPPORT.map((s) => (
            <li
              key={s.key}
              className="flex items-center justify-between gap-2 border-b border-line py-1"
            >
              <span>{t(`support.kind.${s.key}`)}</span>
              <Badge tone={s.auto ? 'success' : 'warning'}>
                {s.auto ? t('support.auto') : t('support.prepared')}
              </Badge>
            </li>
          ))}
        </ul>
      </Card>
      <DestinationsCard options={options} />
      {manage ? (
        <Card className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-semibold">
              <Sparkles className="size-5" aria-hidden />
              {t('ai.title')}
            </h2>
            <p className="text-sm text-muted">{t('ai.cardHelp')}</p>
          </div>
          <Button
            variant="secondary"
            onClick={() => {
              setAiOpen(true);
            }}
          >
            {t('ai.open')}
          </Button>
        </Card>
      ) : null}
      {options.can.manage ? <RulesCard settings={options.settings} /> : null}
      {aiOpen ? (
        <Dialog
          open
          onOpenChange={(o) => {
            if (!o) setAiOpen(false);
          }}
          title={t('ai.title')}
          wide
        >
          <AiSettingsDialogBody />
        </Dialog>
      ) : null}
    </div>
  );
}

function AiSettingsDialogBody() {
  const setup = useQuery({
    queryKey: SETUP_KEY,
    queryFn: () => api<SocialSetupView>('/social/setup'),
  });
  return (
    <QueryState query={setup}>
      {setup.data ? <AiSettingsCard ai={setup.data.ai} bare /> : null}
    </QueryState>
  );
}

function ReadOnlyAccounts({ options }: { options: SocialLibraryOptions }) {
  const t = useTranslations('socialSimple');
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-semibold">{t('accounts.title')}</h2>
      {options.accounts.length === 0 ? (
        <p className="text-sm text-muted">{t('accounts.none')}</p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {options.accounts.map((a) => (
            <li key={a.id} className="flex items-center gap-2 text-sm">
              <PlatformIcon platform={a.platform} className="size-7" />
              <span className="min-w-0 flex-1 truncate">{a.name}</span>
              <Badge tone={a.publish ? 'success' : 'warning'}>
                {a.publish ? t('support.auto') : t('support.prepared')}
              </Badge>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted">{t('accounts.askAdmin')}</p>
    </Card>
  );
}

/** Every connected account, its status and Check Connection; connecting more below. */
function AccountsCard() {
  const t = useTranslations('socialSimple');
  const setup = useQuery({
    queryKey: SETUP_KEY,
    queryFn: () => api<SocialSetupView>('/social/setup'),
  });
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-semibold">{t('accounts.title')}</h2>
      <p className="text-sm text-muted">{t('accounts.help')}</p>
      <QueryState query={setup}>
        {setup.data ? (
          <>
            {setup.data.accounts.length === 0 ? (
              <p className="text-sm text-muted">{t('accounts.none')}</p>
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {setup.data.accounts.map((a) => (
                  <AccountLine key={a.id} account={a} />
                ))}
              </ul>
            )}
            <details className="rounded-lg border border-line p-3">
              <summary className="cursor-pointer text-sm font-medium">
                {t('accounts.connectMore')}
              </summary>
              <div className="mt-3 grid gap-4 lg:grid-cols-2">
                {SOCIAL_PLATFORMS.map((p) => (
                  <PlatformCard key={p} platform={p} setup={setup.data} />
                ))}
              </div>
            </details>
          </>
        ) : null}
      </QueryState>
    </Card>
  );
}

function AccountLine({ account }: { account: SocialSetupView['accounts'][number] }) {
  const t = useTranslations('socialSimple');
  const d = useDates();
  const qc = useQueryClient();
  const check = useMutation({
    mutationFn: () =>
      api<{ ok: boolean; message: string }>(`/social/setup/accounts/${account.id}/verify`, {
        method: 'POST',
      }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: SETUP_KEY });
    },
  });
  const status = !account.enabled
    ? { tone: 'neutral' as const, label: t('accounts.status.off') }
    : account.signIn.state === 'expired'
      ? { tone: 'danger' as const, label: t('accounts.status.expired') }
      : account.signIn.state === 'expiring'
        ? { tone: 'warning' as const, label: t('accounts.status.expiring') }
        : account.authFailed || account.lastError
          ? { tone: 'danger' as const, label: t('accounts.status.problem') }
          : { tone: 'success' as const, label: t('accounts.status.connected') };
  return (
    <li className="flex flex-col gap-1 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <PlatformIcon platform={account.platform} className="size-7" />
        <span className="min-w-0 flex-1 truncate font-medium" dir="auto">
          {account.name}
          {account.handle ? <span className="ms-1 text-muted">{account.handle}</span> : null}
          <span className="ms-1 text-xs text-muted">· {PLATFORM_LABEL[account.platform]}</span>
        </span>
        <Badge tone={status.tone}>{status.label}</Badge>
        <Button
          size="sm"
          variant="secondary"
          busy={check.isPending}
          onClick={() => {
            check.mutate();
          }}
        >
          <ShieldCheck className="size-4" aria-hidden />
          {t('accounts.check')}
        </Button>
      </div>
      {check.data ? (
        <p className={check.data.ok ? 'text-xs text-success' : 'text-xs text-danger'} role="status">
          {check.data.message}
        </p>
      ) : account.lastError ? (
        <p className="text-xs text-danger">{account.lastError}</p>
      ) : account.verifiedAt ? (
        <p className="text-xs text-muted">
          {t('accounts.checkedAt', { at: d.dateTime(account.verifiedAt) })}
        </p>
      ) : null}
      <SignInNote account={account} />
      <ProblemNote error={check.error} />
    </li>
  );
}
