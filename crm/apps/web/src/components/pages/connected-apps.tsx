'use client';

import {
  API_ACCESS,
  type ApiAccess,
  type ApiKeyCreated,
  type ApiKeySetup,
  type ApiKeyView,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Copy, KeyRound, Plus } from 'lucide-react';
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
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

const KEY = ['api-keys'];

/** next-intl reads a dot as nesting; the colon is swapped only to keep the message keys plain. */
const accessKey = (a: ApiAccess) => a.replace(':', '_') as 'leads_read';

/** Settings > Connected apps: API keys for outside programs (ADR 0072). */
export function ConnectedAppsPage() {
  const t = useTranslations('connectedApps');
  const ts = useTranslations('settings');
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<ApiKeyView | null>(null);
  const setup = useQuery({ queryKey: KEY, queryFn: () => api<ApiKeySetup>('/api-keys') });
  return (
    <Page title={t('title')} permission="api_key.manage">
      <Link href="/settings" className="-mt-3 flex w-fit items-center gap-1 text-sm text-link">
        <ArrowLeft className="size-4 rtl:-scale-x-100" aria-hidden />
        {ts('title')}
      </Link>
      {setup.isPending ? (
        <Spinner />
      ) : setup.error ? (
        <ProblemNote error={setup.error} />
      ) : (
        <div className="flex max-w-3xl flex-col gap-5">
          <Card className="flex flex-col gap-3">
            <p className="text-sm">{t('help')}</p>
            <p className="text-sm font-medium text-warning">{t('warning')}</p>
            <div>
              <p className="text-sm font-medium">{t('baseUrl')}</p>
              <CopyRow value={setup.data.baseUrl} />
            </div>
          </Card>
          <Card className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold">{t('keys')}</h2>
              <Button
                onClick={() => {
                  setAdding(true);
                }}
              >
                <Plus className="size-4" aria-hidden />
                {t('add')}
              </Button>
            </div>
            {setup.data.keys.length === 0 ? (
              <p className="text-sm text-muted">{t('empty')}</p>
            ) : (
              <ul className="divide-y divide-line">
                {setup.data.keys.map((k) => (
                  <KeyRow
                    key={k.id}
                    item={k}
                    onRemove={() => {
                      setRemoving(k);
                    }}
                  />
                ))}
              </ul>
            )}
          </Card>
          {adding ? (
            <AddDialog
              staff={setup.data.staff}
              onClose={() => {
                setAdding(false);
              }}
            />
          ) : null}
          {removing ? (
            <RemoveDialog
              item={removing}
              onClose={() => {
                setRemoving(null);
              }}
            />
          ) : null}
        </div>
      )}
    </Page>
  );
}

function CopyRow({ value }: { value: string }) {
  const t = useTranslations('common');
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-1 flex items-center gap-2">
      <code
        dir="ltr"
        className="min-w-0 flex-1 rounded-lg border border-line bg-surface2 px-3 py-2 text-sm break-all"
      >
        {value}
      </code>
      <Button
        variant="secondary"
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => {
            setCopied(true);
          });
        }}
      >
        {copied ? (
          <Check className="size-4" aria-hidden />
        ) : (
          <Copy className="size-4" aria-hidden />
        )}
        {copied ? t('copied') : t('copy')}
      </Button>
    </div>
  );
}

function KeyRow({ item, onRemove }: { item: ApiKeyView; onRemove: () => void }) {
  const t = useTranslations('connectedApps');
  const dates = useDates();
  return (
    <li className="flex flex-wrap items-center gap-3 py-3">
      <KeyRound className="size-5 text-muted" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">
          {item.name}{' '}
          <code dir="ltr" className="text-xs text-muted">
            {item.hint}…
          </code>
        </p>
        <p className="text-xs text-muted">
          {t('worksAs', { name: item.actsAs.name })}
          {' · '}
          {item.lastUsedAt
            ? t('lastUsed', { when: dates.relative(item.lastUsedAt) })
            : t('neverUsed')}
        </p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {item.actsAs.active ? null : <Badge tone="danger">{t('personInactive')}</Badge>}
          {item.access.map((a) => (
            <Badge key={a}>{t(`access.${accessKey(a)}`)}</Badge>
          ))}
        </div>
      </div>
      <Button size="sm" variant="secondary" onClick={onRemove}>
        {t('revoke')}
      </Button>
    </li>
  );
}

function AddDialog({ staff, onClose }: { staff: ApiKeySetup['staff']; onClose: () => void }) {
  const t = useTranslations('connectedApps');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [person, setPerson] = useState('');
  const [access, setAccess] = useState<ApiAccess[]>(['leads:read', 'chats:read']);
  const create = useMutation({
    // The key lives only in this dialog's state: never in the query cache.
    gcTime: 0,
    mutationFn: () =>
      api<ApiKeyCreated>('/api-keys', { body: { name, actsAsUserId: person, access } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  const fields = create.error instanceof ApiError ? create.error.fieldErrors() : {};

  if (create.data)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        title={t('createdTitle')}
        description={t('createdHelp')}
      >
        <CopyRow value={create.data.key} />
        <div className="mt-5 flex justify-end">
          <Button onClick={onClose}>{t('done')}</Button>
        </div>
      </Dialog>
    );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('add')}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <Field label={t('name')} hint={t('nameHint')} error={fields.name}>
          {(fp) => (
            <Input
              {...fp}
              value={name}
              maxLength={80}
              required
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('person')} hint={t('personHint')} error={fields.actsAsUserId}>
          {(fp) => (
            <Select
              {...fp}
              value={person}
              required
              onChange={(e) => {
                setPerson(e.target.value);
              }}
            >
              <option value="">{t('choosePerson')}</option>
              {staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.role ? `${s.name} (${s.role})` : s.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium">{t('may')}</legend>
          <div className="flex flex-col gap-2">
            {API_ACCESS.map((a) => (
              <label key={a} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={access.includes(a)}
                  onChange={(e) => {
                    setAccess(e.target.checked ? [...access, a] : access.filter((x) => x !== a));
                  }}
                />
                {t(`access.${accessKey(a)}`)}
              </label>
            ))}
          </div>
        </fieldset>
        {Object.keys(fields).length ? null : <ProblemNote error={create.error} />}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {tc('cancel')}
          </Button>
          <Button
            type="submit"
            busy={create.isPending}
            disabled={!name.trim() || !person || access.length === 0}
          >
            {t('create')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RemoveDialog({ item, onClose }: { item: ApiKeyView; onClose: () => void }) {
  const t = useTranslations('connectedApps');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const toast = useToast();
  const revoke = useMutation({
    mutationFn: () => api(`/api-keys/${item.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast(t('revoked'), 'success');
      void qc.invalidateQueries({ queryKey: KEY });
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('revokeTitle', { name: item.name })}
      description={t('revokeHelp')}
    >
      <ProblemNote error={revoke.error} />
      <div className="mt-2 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          {tc('cancel')}
        </Button>
        <Button
          variant="danger"
          busy={revoke.isPending}
          onClick={() => {
            revoke.mutate();
          }}
        >
          {t('revoke')}
        </Button>
      </div>
    </Dialog>
  );
}
