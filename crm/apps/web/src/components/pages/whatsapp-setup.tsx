'use client';

import type {
  BusinessAppStatus,
  ChannelAccountView,
  ChannelCheck,
  WhatsAppSetupView,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Copy, Plus, Smartphone, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { runEmbeddedSignup, SignupError } from '@/lib/embedded-signup';
import { useDates } from '@/lib/format';
import { CatalogSetupCard } from '../inbox/catalog-setup';
import { QrSetupCard } from '../whatsapp-qr/setup-card';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Field, Input, Select } from '../ui/field';
import { PasswordInput } from '../ui/password-input';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { Switch } from '../ui/switch';

const KEY = ['whatsapp', 'setup'];

function fieldError(error: unknown, path: string): string | undefined {
  return error instanceof ApiError ? error.fieldErrors()[path] : undefined;
}

function onlyFieldErrors(error: unknown): boolean {
  return error instanceof ApiError && Object.keys(error.fieldErrors()).length > 0;
}

export function WhatsAppSetupPage() {
  const t = useTranslations('whatsapp');
  const tc = useTranslations('settings');
  const setup = useQuery({
    queryKey: KEY,
    queryFn: () => api<WhatsAppSetupView>('/whatsapp/setup'),
  });
  return (
    <Page title={t('title')} permission="integration.manage">
      <Link href="/settings" className="-mt-3 flex w-fit items-center gap-1 text-sm text-link">
        <ArrowLeft className="size-4 rtl:-scale-x-100" aria-hidden />
        {tc('title')}
      </Link>
      {setup.isPending ? (
        <Spinner />
      ) : setup.error ? (
        <ProblemNote error={setup.error} />
      ) : (
        <div className="flex max-w-3xl flex-col gap-5">
          <AppCard view={setup.data} />
          <PasteCard view={setup.data} />
          <NumbersCard view={setup.data} />
          <CatalogSetupCard accounts={setup.data.accounts} />
          <PhoneAppCard view={setup.data} />
          <QrSetupCard />
        </div>
      )}
    </Page>
  );
}

function AppCard({ view }: { view: WhatsAppSetupView }) {
  const t = useTranslations('whatsapp');
  const qc = useQueryClient();
  const notify = useToast();
  const [appId, setAppId] = useState(view.app?.appId ?? '');
  const [appSecret, setAppSecret] = useState('');
  const [signupConfigId, setSignupConfigId] = useState(view.app?.signupConfigId ?? '');
  const save = useMutation({
    mutationFn: () =>
      api('/whatsapp/app', {
        method: 'PUT',
        body: { appId, signupConfigId, ...(appSecret ? { appSecret } : {}) },
      }),
    onSuccess: async () => {
      setAppSecret('');
      await qc.invalidateQueries({ queryKey: KEY });
      notify(t('saved'));
    },
  });
  return (
    <Card className="flex flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold">{t('step1')}</h2>
        <p className="mt-1 text-sm text-muted">{t('step1Help')}</p>
      </div>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
        noValidate
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('appId')} error={fieldError(save.error, 'appId')}>
            {(p) => (
              <Input
                {...p}
                dir="ltr"
                inputMode="numeric"
                autoComplete="off"
                value={appId}
                onChange={(e) => {
                  setAppId(e.target.value);
                }}
              />
            )}
          </Field>
          <Field
            label={t('appSecret')}
            error={fieldError(save.error, 'appSecret')}
            hint={view.app?.secretSet ? t('secretKept') : undefined}
          >
            {(p) => (
              <PasswordInput
                {...p}
                dir="ltr"
                autoComplete="off"
                value={appSecret}
                onChange={(e) => {
                  setAppSecret(e.target.value);
                }}
              />
            )}
          </Field>
          <Field
            label={t('signupConfigId')}
            error={fieldError(save.error, 'signupConfigId')}
            hint={t('signupConfigHelp')}
          >
            {(p) => (
              <Input
                {...p}
                dir="ltr"
                inputMode="numeric"
                autoComplete="off"
                value={signupConfigId}
                onChange={(e) => {
                  setSignupConfigId(e.target.value);
                }}
              />
            )}
          </Field>
        </div>
        {save.error && !onlyFieldErrors(save.error) ? <ProblemNote error={save.error} /> : null}
        <div>
          <Button type="submit" busy={save.isPending}>
            {t('saveApp')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function CopyRow({ label, value }: { label: string; value: string }) {
  const t = useTranslations('whatsapp');
  const tc = useTranslations('common');
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-sm font-medium">{label}</span>
      <div className="flex items-center gap-2">
        <code
          dir="ltr"
          className="min-w-0 flex-1 rounded-lg border border-line bg-surface2 px-3 py-2 text-sm break-all"
        >
          {value}
        </code>
        <Button
          variant="secondary"
          size="sm"
          aria-label={t('copyValue', { what: label })}
          onClick={() => {
            void navigator.clipboard.writeText(value).then(() => {
              setCopied(true);
              setTimeout(() => {
                setCopied(false);
              }, 2000);
            });
          }}
        >
          {copied ? (
            <Check className="size-4" aria-hidden />
          ) : (
            <Copy className="size-4" aria-hidden />
          )}
          {copied ? tc('copied') : tc('copy')}
        </Button>
      </div>
    </div>
  );
}

function PasteCard({ view }: { view: WhatsAppSetupView }) {
  const t = useTranslations('whatsapp');
  return (
    <Card className="flex flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold">{t('step2')}</h2>
        <p className="mt-1 text-sm text-muted">{t('step2Help')}</p>
      </div>
      {view.verifyToken ? (
        <>
          <CopyRow label={t('callbackUrl')} value={view.callbackUrl} />
          <CopyRow label={t('verifyToken')} value={view.verifyToken} />
        </>
      ) : (
        <p className="text-sm text-muted">{t('step2Wait')}</p>
      )}
    </Card>
  );
}

function CheckResult({ check }: { check: ChannelCheck }) {
  const t = useTranslations('whatsapp');
  return (
    <div role="status" className="rounded-lg border border-line bg-surface2 p-3 text-sm">
      <p className={check.ok ? 'font-medium text-success' : 'font-medium text-danger'}>
        {check.ok ? t('allGood') : t('someFailed')}
      </p>
      <ul className="mt-2 flex flex-col gap-1">
        {check.steps.map((s) => (
          <li key={s.key} className="flex items-start gap-2">
            {s.ok ? (
              <Check className="mt-0.5 size-4 shrink-0 text-success" aria-label={t('stepOk')} />
            ) : (
              <X className="mt-0.5 size-4 shrink-0 text-danger" aria-label={t('stepFailed')} />
            )}
            <span>
              <span className="font-medium">{t(`step_${s.key}`)}:</span> {s.detail}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function NumbersCard({ view }: { view: WhatsAppSetupView }) {
  const t = useTranslations('whatsapp');
  const accounts = view.accounts.filter((a) => !a.businessApp);
  const [editing, setEditing] = useState<ChannelAccountView | 'new' | null>(
    accounts.length === 0 && view.app ? 'new' : null,
  );
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{t('step3')}</h2>
          <p className="mt-1 text-sm text-muted">{t('step3Help')}</p>
        </div>
        {editing === null ? (
          <Button
            variant="secondary"
            onClick={() => {
              setEditing('new');
            }}
          >
            <Plus className="size-4" aria-hidden />
            {t('addNumber')}
          </Button>
        ) : null}
      </div>
      {accounts.length === 0 && editing === null ? (
        <p className="text-sm text-muted">{t('noNumbers')}</p>
      ) : null}
      {accounts.map((a) =>
        editing !== 'new' && editing?.id === a.id ? null : (
          <NumberRow
            key={a.id}
            account={a}
            onEdit={() => {
              setEditing(a);
            }}
          />
        ),
      )}
      {editing ? (
        <NumberForm
          account={editing === 'new' ? null : editing}
          departments={view.departments}
          onDone={() => {
            setEditing(null);
          }}
        />
      ) : null}
    </Card>
  );
}

function NumberRow({
  account,
  onEdit,
}: {
  account: ChannelAccountView;
  onEdit: (() => void) | null;
}) {
  const t = useTranslations('whatsapp');
  const dates = useDates();
  const qc = useQueryClient();
  const [result, setResult] = useState<ChannelCheck | null>(null);
  const check = useMutation({
    mutationFn: () =>
      api<ChannelCheck>(`/whatsapp/accounts/${account.id}/check`, { method: 'POST' }),
    onSuccess: async (r) => {
      setResult(r);
      await qc.invalidateQueries({ queryKey: KEY });
    },
  });
  const toggle = useMutation({
    mutationFn: () =>
      api(`/whatsapp/accounts/${account.id}`, {
        method: 'PATCH',
        body: { enabled: !account.enabled },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  const calling = useMutation({
    mutationFn: (enabled: boolean) =>
      api(`/whatsapp/accounts/${account.id}/calling`, { method: 'PUT', body: { enabled } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="flex items-center gap-2 font-medium">
            {account.name}
            <Badge tone={account.enabled ? 'success' : 'neutral'}>
              {account.enabled ? t('active') : t('paused')}
            </Badge>
            {account.businessApp ? <Badge tone="neutral">{t('phoneAppBadge')}</Badge> : null}
          </p>
          <p className="text-sm" dir="ltr">
            {account.displayPhone ?? account.phoneNumberId}
          </p>
          <p className="text-xs text-muted">
            {[
              account.department?.name,
              account.lastWebhookAt
                ? t('lastMessage', { when: dates.relative(account.lastWebhookAt) })
                : t('noMessageYet'),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            busy={check.isPending}
            onClick={() => {
              check.mutate();
            }}
          >
            {t('check')}
          </Button>
          {onEdit ? (
            <Button size="sm" variant="ghost" onClick={onEdit}>
              {t('editNumber')}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            busy={toggle.isPending}
            onClick={() => {
              toggle.mutate();
            }}
          >
            {account.enabled ? t('pause') : t('resume')}
          </Button>
        </div>
      </div>
      {account.businessApp ? null : (
        <div className="flex items-start gap-3 border-t border-line pt-3">
          <Switch
            checked={account.callingEnabled}
            disabled={calling.isPending || !account.tokenSet}
            onCheckedChange={(v) => {
              calling.mutate(v);
            }}
            label={t('callingSwitch')}
          />
          <div className="text-sm">
            <p className="font-medium">{t('callingSwitch')}</p>
            <p className="text-muted">{t('callingHelp')}</p>
          </div>
        </div>
      )}
      {check.isPending ? <p className="text-sm text-muted">{t('checking')}</p> : null}
      {result ? <CheckResult check={result} /> : null}
      <ProblemNote error={check.error ?? toggle.error ?? calling.error} />
    </div>
  );
}

function NumberForm({
  account,
  departments,
  onDone,
}: {
  account: ChannelAccountView | null;
  departments: WhatsAppSetupView['departments'];
  onDone: () => void;
}) {
  const t = useTranslations('whatsapp');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [form, setForm] = useState({
    name: account?.name ?? 'Mignas WhatsApp',
    wabaId: account?.wabaId ?? '',
    phoneNumberId: account?.phoneNumberId ?? '',
    accessToken: '',
    departmentKey: account?.department?.key ?? 'sales',
  });
  const [result, setResult] = useState<ChannelCheck | null>(null);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: form.name,
        wabaId: form.wabaId,
        phoneNumberId: form.phoneNumberId,
        ...(form.accessToken ? { accessToken: form.accessToken } : {}),
        ...(form.departmentKey ? { departmentKey: form.departmentKey } : {}),
      };
      return account
        ? api<{ id: string; check: ChannelCheck }>(`/whatsapp/accounts/${account.id}`, {
            method: 'PUT',
            body,
          })
        : api<{ id: string; check: ChannelCheck }>('/whatsapp/accounts', { body });
    },
    onSuccess: async (r) => {
      setResult(r.check);
      await qc.invalidateQueries({ queryKey: KEY });
      if (r.check.ok) onDone();
    },
  });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
  };
  const err = (k: string) => fieldError(save.error, k);
  return (
    <form
      className="flex flex-col gap-4 rounded-lg border border-line p-3"
      onSubmit={(e) => {
        e.preventDefault();
        setResult(null);
        save.mutate();
      }}
      noValidate
    >
      <h3 className="font-medium">{account ? t('editNumber') : t('addNumber')}</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('name')} error={err('name')}>
          {(p) => <Input {...p} value={form.name} onChange={set('name')} />}
        </Field>
        <Field label={t('department')} error={err('departmentKey')}>
          {(p) => (
            <Select {...p} value={form.departmentKey} onChange={set('departmentKey')}>
              <option value="">{t('noDepartment')}</option>
              {departments.map((d) => (
                <option key={d.key} value={d.key}>
                  {d.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('wabaId')} error={err('wabaId')}>
          {(p) => (
            <Input
              {...p}
              dir="ltr"
              inputMode="numeric"
              autoComplete="off"
              value={form.wabaId}
              onChange={set('wabaId')}
            />
          )}
        </Field>
        <Field label={t('phoneNumberId')} error={err('phoneNumberId')}>
          {(p) => (
            <Input
              {...p}
              dir="ltr"
              inputMode="numeric"
              autoComplete="off"
              value={form.phoneNumberId}
              onChange={set('phoneNumberId')}
            />
          )}
        </Field>
      </div>
      <Field
        label={t('accessToken')}
        error={err('accessToken')}
        hint={account?.tokenSet ? t('tokenKept') : undefined}
      >
        {(p) => (
          <PasswordInput
            {...p}
            dir="ltr"
            autoComplete="off"
            value={form.accessToken}
            onChange={set('accessToken')}
          />
        )}
      </Field>
      {save.error && !onlyFieldErrors(save.error) ? <ProblemNote error={save.error} /> : null}
      {save.isPending ? <p className="text-sm text-muted">{t('checking')}</p> : null}
      {result ? <CheckResult check={result} /> : null}
      <div className="flex gap-2">
        <Button type="submit" busy={save.isPending}>
          {t('saveNumber')}
        </Button>
        <Button variant="secondary" onClick={onDone}>
          {tc('close')}
        </Button>
      </div>
    </form>
  );
}

// ───────────── WhatsApp Business app numbers (ADR 0034) ─────────────

function PhoneAppCard({ view }: { view: WhatsAppSetupView }) {
  const t = useTranslations('whatsapp');
  const accounts = view.accounts.filter((a) => a.businessApp);
  const [linking, setLinking] = useState(false);
  const ready = Boolean(view.app?.signupConfigId);
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <Smartphone className="size-5" aria-hidden />
            {t('phoneAppTitle')}
          </h2>
          <p className="mt-1 text-sm text-muted">{t('phoneAppHelp')}</p>
        </div>
        {!linking && ready ? (
          <Button
            variant="secondary"
            onClick={() => {
              setLinking(true);
            }}
          >
            <Plus className="size-4" aria-hidden />
            {t('linkPhone')}
          </Button>
        ) : null}
      </div>
      {!ready ? (
        <p role="status" className="rounded-lg bg-surface2 p-3 text-sm">
          <span className="font-medium">{t('notConfigured')}</span> {t('phoneAppNeedsConfig')}
        </p>
      ) : null}
      <ul className="list-disc ps-5 text-sm text-muted">
        <li>{t('phoneAppLimitHistory')}</li>
        <li>{t('phoneAppLimitGroups')}</li>
        <li>{t('phoneAppLimitOpen')}</li>
      </ul>
      {accounts.length === 0 && !linking ? (
        <p className="text-sm text-muted">{t('noPhoneApps')}</p>
      ) : null}
      {accounts.map((a) => (
        <div key={a.id} className="flex flex-col gap-0">
          <NumberRow account={a} onEdit={null} />
          {a.businessApp ? <PhoneAppStatus account={a} status={a.businessApp} view={view} /> : null}
        </div>
      ))}
      {linking && view.app ? (
        <LinkPhoneForm
          view={view}
          onDone={() => {
            setLinking(false);
          }}
        />
      ) : null}
    </Card>
  );
}

function LinkPhoneForm({ view, onDone }: { view: WhatsAppSetupView; onDone: () => void }) {
  const t = useTranslations('whatsapp');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const notify = useToast();
  const [name, setName] = useState('');
  const [ownerUserId, setOwner] = useState('');
  const [result, setResult] = useState<ChannelCheck | null>(null);
  const link = useMutation({
    mutationFn: async () => {
      if (!view.app?.signupConfigId) throw new SignupError('sdk');
      const r = await runEmbeddedSignup({
        appId: view.app.appId,
        configId: view.app.signupConfigId,
        graphVersion: view.graphVersion,
      });
      return api<{ id: string; check: ChannelCheck }>('/whatsapp/business-app', {
        body: { ...r, name, ownerUserId },
      });
    },
    onSuccess: async (r) => {
      setResult(r.check);
      await qc.invalidateQueries({ queryKey: KEY });
      notify(t('phoneLinked'));
      if (r.check.ok) onDone();
    },
  });
  const signupError = link.error instanceof SignupError ? t(`signup_${link.error.reason}`) : null;
  return (
    <form
      className="flex flex-col gap-4 rounded-lg border border-line p-3"
      onSubmit={(e) => {
        e.preventDefault();
        setResult(null);
        link.mutate();
      }}
      noValidate
    >
      <h3 className="font-medium">{t('linkPhone')}</h3>
      <p className="text-sm text-muted">{t('linkPhoneHelp')}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('name')} error={fieldError(link.error, 'name')}>
          {(p) => (
            <Input
              {...p}
              value={name}
              placeholder={t('phoneNamePlaceholder')}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('owner')} error={fieldError(link.error, 'ownerUserId')}>
          {(p) => (
            <Select
              {...p}
              value={ownerUserId}
              onChange={(e) => {
                setOwner(e.target.value);
              }}
            >
              <option value="">{t('pickOwner')}</option>
              {view.staff.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {signupError ? (
        <p role="alert" className="text-sm text-danger">
          {signupError}
        </p>
      ) : link.error && !onlyFieldErrors(link.error) ? (
        <ProblemNote error={link.error} />
      ) : null}
      {link.isPending ? <p className="text-sm text-muted">{t('linking')}</p> : null}
      {result ? <CheckResult check={result} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={link.isPending} disabled={!name.trim() || !ownerUserId}>
          {t('linkWithFacebook')}
        </Button>
        <Button variant="secondary" onClick={onDone}>
          {tc('close')}
        </Button>
      </div>
    </form>
  );
}

function PhoneAppStatus({
  account,
  status,
  view,
}: {
  account: ChannelAccountView;
  status: BusinessAppStatus;
  view: WhatsAppSetupView;
}) {
  const t = useTranslations('whatsapp');
  const qc = useQueryClient();
  const notify = useToast();
  const sync = useMutation({
    mutationFn: () =>
      api<BusinessAppStatus>(`/whatsapp/accounts/${account.id}/business-app-sync`, {
        method: 'POST',
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  const owner = useMutation({
    mutationFn: (userId: string) =>
      api(`/whatsapp/accounts/${account.id}/owner`, { method: 'PUT', body: { userId } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: KEY });
      notify(t('ownerChanged'));
    },
  });
  const history =
    status.historyProgress === 100
      ? t('historyDone')
      : status.historyProgress !== null
        ? t('historyProgress', { percent: status.historyProgress })
        : status.historySyncAt
          ? t('historyRequested')
          : t('historyNotRequested');
  return (
    <div className="-mt-px flex flex-col gap-3 rounded-b-lg border border-t-0 border-line bg-surface2 p-3 text-sm">
      {status.disconnectedAt ? (
        <p role="alert" className="font-medium text-danger">
          {t('phoneDisconnected', { reason: status.disconnectReason ?? '' })}
        </p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('owner')}>
          {(p) => (
            <Select
              {...p}
              value={status.owner?.id ?? ''}
              disabled={owner.isPending}
              onChange={(e) => {
                if (e.target.value) owner.mutate(e.target.value);
              }}
            >
              {status.owner ? null : <option value="">{t('pickOwner')}</option>}
              {view.staff.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="flex flex-col gap-1">
          <span className="font-medium">{t('pastChats')}</span>
          <span>{history}</span>
          <span className="text-muted">
            {status.contactsSyncAt ? t('contactsRequested') : t('contactsNotRequested')}
          </span>
        </div>
      </div>
      {status.syncError ? <p className="text-danger">{status.syncError}</p> : null}
      {status.canSync ? (
        <div>
          <Button
            size="sm"
            variant="secondary"
            busy={sync.isPending}
            onClick={() => {
              sync.mutate();
            }}
          >
            {t('syncAgain')}
          </Button>
        </div>
      ) : null}
      <ProblemNote error={sync.error ?? owner.error} />
    </div>
  );
}
