'use client';

import type {
  ColorTheme,
  Locale,
  MeResponse,
  Preferences,
  SessionSummary,
  TrustedDevice,
} from '@flydesk/shared';
import { THEMES } from '@flydesk/ui/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Laptop } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { applyPrefs, COLOR_THEMES } from '@/lib/prefs';
import { ChangePasswordForm } from '../auth/change-password';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { Field, Select } from '../ui/field';
import {
  AppointmentSettingsCard,
  MeetingLinksCard,
  MyWhatsAppCard,
} from '../appointments/settings';
import { MailServerCard, MyMailboxCard } from '../email/settings';
import { AlertsCard } from '../inbox/alerts';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

export function SettingsPage() {
  const t = useTranslations('settings');
  const me = useMe();
  return (
    <Page title={t('title')}>
      {me.can('integration.manage') ? <WhatsAppCard /> : null}
      {me.can('social_account.manage') ? <SocialCard /> : null}
      {me.can('email.manage') ? <MailServerCard /> : null}
      {me.can('api_key.manage') ? <ConnectedAppsCard /> : null}
      <PreferencesCard />
      {me.can('conversation.read') ? <AlertsCard /> : null}
      {me.can('conversation.reply') ? <AppointmentSettingsCard /> : null}
      {me.can('conversation.reply') ? <MeetingLinksCard /> : null}
      <MyWhatsAppCard />
      {me.can('email.use') ? (
        <div id="email" className="scroll-mt-20">
          <MyMailboxCard />
        </div>
      ) : null}
      <PasswordCard />
      {me.authenticatorRequired ? <DevicesCard /> : null}
      <SessionsCard />
    </Page>
  );
}

function SocialCard() {
  const t = useTranslations('socialSettings');
  return (
    <Card className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold">{t('title')}</h2>
        <p className="mt-1 text-sm text-muted">{t('card')}</p>
      </div>
      <Link
        href="/settings/social"
        className="inline-flex h-10 items-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-fg hover:brightness-90"
      >
        {t('open')}
      </Link>
    </Card>
  );
}

function ConnectedAppsCard() {
  const t = useTranslations('connectedApps');
  return (
    <Card className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold">{t('title')}</h2>
        <p className="mt-1 text-sm text-muted">{t('card')}</p>
      </div>
      <Link
        href="/settings/apps"
        className="inline-flex h-10 items-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-fg hover:brightness-90"
      >
        {t('open')}
      </Link>
    </Card>
  );
}

function WhatsAppCard() {
  const t = useTranslations('whatsapp');
  return (
    <Card className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold">{t('title')}</h2>
        <p className="mt-1 text-sm text-muted">{t('card')}</p>
      </div>
      <Link
        href="/settings/whatsapp"
        className="inline-flex h-10 items-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-fg hover:brightness-90"
      >
        {t('open')}
      </Link>
    </Card>
  );
}

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">{label}</legend>
      <div className="inline-flex flex-wrap rounded-lg border border-line bg-surface2 p-1">
        {options.map((o) => (
          <label
            key={o.value}
            className={cn(
              'cursor-pointer rounded-md px-3 py-1.5 text-sm has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring',
              value === o.value ? 'bg-surface font-medium shadow-sm' : 'text-muted',
            )}
          >
            <input
              type="radio"
              className="sr-only"
              name={label}
              checked={value === o.value}
              onChange={() => {
                onChange(o.value);
              }}
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function PreferencesCard() {
  const t = useTranslations('settings');
  const me = useMe();
  const qc = useQueryClient();
  const router = useRouter();
  const p = me.preferences;
  const zones = useMemo(() => Intl.supportedValuesOf('timeZone'), []);
  const save = useMutation({
    mutationFn: (patch: Partial<Preferences>) =>
      api('/auth/me/preferences', { method: 'PATCH', body: patch }),
    onMutate: (patch) => {
      applyPrefs(patch);
      qc.setQueryData<MeResponse>(['me'], (old) =>
        old ? { ...old, preferences: { ...old.preferences, ...patch } } : old,
      );
      if (patch.locale) router.refresh();
    },
    onError: () => void qc.invalidateQueries({ queryKey: ['me'] }),
  });

  return (
    <Card className="flex flex-col gap-5">
      <h2 className="text-lg font-semibold">{t('preferences')}</h2>
      <Segmented<Locale>
        label={t('language')}
        value={p.locale}
        options={[
          { value: 'en', label: 'English' },
          { value: 'ar', label: 'العربية' },
        ]}
        onChange={(locale) => {
          save.mutate({ locale });
        }}
      />
      <Segmented<Preferences['theme']>
        label={t('mode')}
        value={p.theme}
        options={(['light', 'dark', 'system'] as const).map((v) => ({
          value: v,
          label: t(`mode_${v}`),
        }))}
        onChange={(theme) => {
          save.mutate({ theme });
        }}
      />
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium">{t('colorTheme')}</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {COLOR_THEMES.map((c: ColorTheme) => {
            const pal = THEMES[c].light;
            const selected = p.colorTheme === c;
            return (
              <label
                key={c}
                className={cn(
                  'relative cursor-pointer rounded-xl border p-3 text-sm has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring',
                  selected ? 'border-primary ring-1 ring-primary' : 'border-line',
                )}
              >
                <input
                  type="radio"
                  name="colorTheme"
                  className="sr-only"
                  checked={selected}
                  onChange={() => {
                    save.mutate({ colorTheme: c });
                  }}
                />
                <span className="mb-2 flex gap-1" aria-hidden>
                  {[pal.rail, pal.primary, pal.accent, pal.bubbleOut].map((col) => (
                    <span
                      key={col}
                      className="size-5 rounded-full border border-line"
                      style={{ background: col }}
                    />
                  ))}
                </span>
                {t(`theme_${c}`)}
                {selected ? (
                  <Check className="absolute end-2 top-2 size-4 text-link" aria-hidden />
                ) : null}
              </label>
            );
          })}
        </div>
      </fieldset>
      <Segmented<Preferences['fontScale']>
        label={t('fontScale')}
        value={p.fontScale}
        options={(['small', 'default', 'large'] as const).map((v) => ({
          value: v,
          label: t(`scale_${v}`),
        }))}
        onChange={(fontScale) => {
          save.mutate({ fontScale });
        }}
      />
      <div className="max-w-xs">
        <Field label={t('timezone')}>
          {(fp) => (
            <Select
              {...fp}
              value={p.timezone}
              onChange={(e) => {
                save.mutate({ timezone: e.target.value });
              }}
              dir="ltr"
            >
              {zones.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <ProblemNote error={save.error} />
    </Card>
  );
}

function describeAgent(ua: string | null): string {
  if (!ua) return '—';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua)
      ? 'Chrome'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /iPhone|iPad/.test(ua)
      ? 'iOS'
      : /Android/.test(ua)
        ? 'Android'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  return os ? `${browser} · ${os}` : browser;
}

function PasswordCard() {
  const t = useTranslations('password');
  const toast = useToast();
  const qc = useQueryClient();
  return (
    <Card className="flex flex-col gap-3">
      <div>
        <h2 className="text-lg font-semibold">{t('title')}</h2>
        <p className="text-sm text-muted">{t('help')}</p>
      </div>
      <div className="max-w-md">
        <ChangePasswordForm
          onDone={() => {
            toast(t('changed'), 'success');
            void qc.invalidateQueries({ queryKey: ['sessions'] });
          }}
        />
      </div>
    </Card>
  );
}

function DevicesCard() {
  const t = useTranslations('settings');
  const dates = useDates();
  const qc = useQueryClient();
  const toast = useToast();
  const devices = useQuery({
    queryKey: ['devices'],
    queryFn: () => api<TrustedDevice[]>('/auth/devices'),
  });
  const forget = useMutation({
    mutationFn: (id: string) => api(`/auth/devices/${id}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['devices'] }),
    onError: (e) => {
      toast(e.message, 'danger');
    },
  });
  return (
    <Card className="flex flex-col gap-3">
      <div>
        <h2 className="text-lg font-semibold">{t('devices')}</h2>
        <p className="text-sm text-muted">{t('devicesHelp')}</p>
      </div>
      {devices.isPending ? (
        <Spinner />
      ) : devices.error ? (
        <ProblemNote error={devices.error} />
      ) : devices.data.length === 0 ? (
        <p className="text-sm text-muted">{t('noDevices')}</p>
      ) : (
        <ul className="divide-y divide-line">
          {devices.data.map((d) => (
            <li key={d.id} className="flex items-center gap-3 py-3">
              <Laptop className="size-5 text-muted" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">
                  {describeAgent(d.userAgent)}{' '}
                  {d.current ? <Badge tone="success">{t('thisDevice')}</Badge> : null}
                </p>
                <p className="text-xs text-muted">
                  {t('lastUsed', { when: dates.relative(d.lastUsedAt) })}
                  {d.ip ? (
                    <>
                      {' · '}
                      <span dir="ltr">{d.ip}</span>
                    </>
                  ) : null}
                </p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  forget.mutate(d.id);
                }}
                busy={forget.isPending && forget.variables === d.id}
              >
                {t('forget')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function SessionsCard() {
  const t = useTranslations('settings');
  const dates = useDates();
  const qc = useQueryClient();
  const toast = useToast();
  const sessions = useQuery({
    queryKey: ['sessions'],
    queryFn: () => api<SessionSummary[]>('/auth/sessions'),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/auth/sessions/${id}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['sessions'] }),
    onError: (e) => {
      toast(e.message, 'danger');
    },
  });
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">{t('sessions')}</h2>
      {sessions.isPending ? (
        <Spinner />
      ) : sessions.error ? (
        <ProblemNote error={sessions.error} />
      ) : (
        <ul className="divide-y divide-line">
          {sessions.data.map((s) => (
            <li key={s.id} className="flex items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">
                  {describeAgent(s.userAgent)}{' '}
                  {s.current ? <Badge tone="success">{t('thisSession')}</Badge> : null}
                </p>
                <p className="text-xs text-muted">
                  {t('started', { when: dates.relative(s.createdAt) })}
                  {s.ip ? (
                    <>
                      {' · '}
                      <span dir="ltr">{s.ip}</span>
                    </>
                  ) : null}
                </p>
              </div>
              {s.current ? null : (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    revoke.mutate(s.id);
                  }}
                  busy={revoke.isPending && revoke.variables === s.id}
                >
                  {t('signOutSession')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
