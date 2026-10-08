'use client';

import type { ChannelAccountView, ChannelCheck, WhatsAppSetupView } from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Copy, Plus, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useDates } from '@/lib/format';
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
  const save = useMutation({
    mutationFn: () =>
      api('/whatsapp/app', {
        method: 'PUT',
        body: { appId, ...(appSecret ? { appSecret } : {}) },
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
  const [editing, setEditing] = useState<ChannelAccountView | 'new' | null>(
    view.accounts.length === 0 && view.app ? 'new' : null,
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
      {view.accounts.length === 0 && editing === null ? (
        <p className="text-sm text-muted">{t('noNumbers')}</p>
      ) : null}
      {view.accounts.map((a) =>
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

function NumberRow({ account, onEdit }: { account: ChannelAccountView; onEdit: () => void }) {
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
          <Button size="sm" variant="ghost" onClick={onEdit}>
            {t('editNumber')}
          </Button>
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
    name: account?.name ?? 'OmniX Global Ai WhatsApp',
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
