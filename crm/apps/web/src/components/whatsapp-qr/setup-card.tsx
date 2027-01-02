'use client';

import {
  QR_HISTORY_DAYS,
  QR_MAX_DAILY_CAP,
  type QrNumberView,
  type QrSettingsInput,
  type QrSetupView,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QrCode } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { Switch } from '../ui/switch';
import { isLinked, pollEvery, QR_KEY, useQrLink } from './hooks';
import { QrNumberCard } from './number-card';
import { ScanDialog } from './scan-dialog';
import { SendLog } from './send-log';
import { QrWarning } from './warning';

/** Settings > WhatsApp > Consultant WhatsApp (QR), ADR 0073: next to Meta's sections, not instead. */
export function QrSetupCard() {
  const t = useTranslations('whatsappQr');
  const q = useQuery({
    queryKey: [...QR_KEY, 'setup'],
    queryFn: () => api<QrSetupView>('/whatsapp/qr/setup'),
    refetchInterval: (query) => pollEvery(query.state.data?.numbers),
  });
  return (
    <Card className="flex flex-col gap-4">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <QrCode className="size-5" aria-hidden />
          {t('title')}
        </h2>
        <p className="mt-1 text-sm text-muted">{t('help')}</p>
      </div>
      <QrWarning copyHistory={q.data?.copyHistory ?? true} />
      {q.error ? <ProblemNote error={q.error} /> : q.data ? <Setup view={q.data} /> : <Spinner />}
    </Card>
  );
}

function Setup({ view: v }: { view: QrSetupView }) {
  const t = useTranslations('whatsappQr');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const notify = useToast();
  const [accepted, setAccepted] = useState(false);
  const [cap, setCap] = useState(String(v.defaultDailyCap));
  const [owner, setOwner] = useState('');
  const [scanning, setScanning] = useState<QrNumberView | null>(null);
  const link = useQrLink(setScanning);
  const save = useMutation({
    mutationFn: (body: QrSettingsInput) => api('/whatsapp/qr/settings', { method: 'PUT', body }),
    onSuccess: async (_r, body) => {
      if (body.enabled !== v.enabled) notify(t(body.enabled ? 'enabledToast' : 'disabledToast'));
      else notify(tc('saved'));
      setAccepted(false);
      await qc.invalidateQueries({ queryKey: QR_KEY });
    },
  });
  const errors = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  return (
    <>
      {!v.enabled ? (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 size-4 accent-primary"
            checked={accepted}
            onChange={(e) => {
              setAccepted(e.target.checked);
            }}
          />
          {t('accept')}
        </label>
      ) : null}
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium">{t('enable')}</span>
        <Switch
          label={t('enable')}
          checked={v.enabled}
          disabled={save.isPending || (!v.enabled && !accepted)}
          onCheckedChange={(enabled) => {
            save.mutate({
              enabled,
              defaultDailyCap: v.defaultDailyCap,
              ...(enabled ? { acceptRisk: accepted } : {}),
            });
          }}
        />
      </div>
      {v.enabled ? (
        <>
          {!v.running ? (
            <p role="status" className="rounded-lg bg-surface2 p-3 text-sm text-danger">
              {t('notRunning')}
            </p>
          ) : null}
          <form
            className="flex flex-col gap-2 sm:flex-row sm:items-start"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate({ enabled: true, defaultDailyCap: Number(cap) });
            }}
          >
            <div className="flex-1">
              <Field
                label={t('defaultCap')}
                hint={t('defaultCapHelp')}
                error={errors.defaultDailyCap}
              >
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    min={1}
                    max={QR_MAX_DAILY_CAP}
                    required
                    value={cap}
                    onChange={(e) => {
                      setCap(e.target.value);
                    }}
                  />
                )}
              </Field>
            </div>
            <Button
              type="submit"
              variant="secondary"
              className="sm:mt-[26px]"
              busy={save.isPending}
            >
              {t('capSave')}
            </Button>
          </form>
          <p className="text-sm text-muted">{t('limits')}</p>
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm font-medium">{t('copyHistory')}</p>
              <p className="text-sm text-muted">
                {t('copyHistoryHelp', { days: QR_HISTORY_DAYS })}
              </p>
            </div>
            <Switch
              label={t('copyHistory')}
              checked={v.copyHistory}
              disabled={save.isPending}
              onCheckedChange={(copyHistory) => {
                save.mutate({ enabled: true, defaultDailyCap: v.defaultDailyCap, copyHistory });
              }}
            />
          </div>
          <form
            className="flex flex-col gap-2 sm:flex-row sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              link.mutate({ ownerUserId: owner });
            }}
          >
            <div className="flex-1">
              <Field label={t('forWhom')}>
                {(p) => (
                  <Select
                    {...p}
                    value={owner}
                    onChange={(e) => {
                      setOwner(e.target.value);
                    }}
                  >
                    <option value="">{t('choose')}</option>
                    {v.staff.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            <Button
              type="submit"
              disabled={!owner}
              busy={link.isPending && !link.variables.accountId}
            >
              <QrCode className="size-4" aria-hidden />
              {t('link')}
            </Button>
          </form>
        </>
      ) : null}
      {Object.keys(errors).length ? null : <ProblemNote error={save.error} />}
      <ProblemNote error={link.error} />
      {v.enabled && !v.numbers.length ? <p className="text-sm text-muted">{t('none')}</p> : null}
      {v.numbers.map((n) => (
        <QrNumberCard
          key={n.id}
          number={n}
          scanBusy={link.isPending && link.variables.accountId === n.id}
          onScan={
            v.enabled
              ? () => {
                  link.mutate({ accountId: n.id });
                }
              : null
          }
        >
          <NumberControls number={n} view={v} />
        </QrNumberCard>
      ))}
      {v.numbers.length ? <SendLog /> : null}
      {scanning ? (
        <ScanDialog
          number={scanning}
          copyHistory={v.copyHistory}
          onClose={() => {
            setScanning(null);
          }}
        />
      ) : null}
    </>
  );
}

/** Its own daily limit and, once unlinked, who takes over its chats. */
function NumberControls({ number: n, view: v }: { number: QrNumberView; view: QrSetupView }) {
  const t = useTranslations('whatsappQr');
  const qc = useQueryClient();
  const notify = useToast();
  const tc = useTranslations('common');
  const [cap, setCap] = useState(n.ownCap ? String(n.dailyCap) : '');
  const refresh = () => qc.invalidateQueries({ queryKey: QR_KEY });
  const saveCap = useMutation({
    mutationFn: () =>
      api<QrNumberView>(`/whatsapp/qr/${n.id}/cap`, {
        method: 'PUT',
        body: { dailyCap: cap ? Number(cap) : null },
      }),
    onSuccess: async () => {
      notify(tc('saved'));
      await refresh();
    },
  });
  const move = useMutation({
    mutationFn: (userId: string) =>
      api(`/whatsapp/accounts/${n.id}/owner`, { method: 'PUT', body: { userId } }),
    onSuccess: async (_r, userId) => {
      notify(t('moved', { name: v.staff.find((s) => s.id === userId)?.name ?? '' }));
      await refresh();
    },
  });
  const settled = !isLinked(n) && !n.unlinking && !['connecting', 'qr'].includes(n.status);
  return (
    <div className="grid gap-3 border-t border-line pt-3 sm:grid-cols-2">
      <form
        className="flex items-start gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          saveCap.mutate();
        }}
      >
        <Field label={t('cap')} hint={t('capDefault', { cap: v.defaultDailyCap })}>
          {(p) => (
            <Input
              {...p}
              type="number"
              min={1}
              max={QR_MAX_DAILY_CAP}
              value={cap}
              onChange={(e) => {
                setCap(e.target.value);
              }}
            />
          )}
        </Field>
        <Button type="submit" variant="secondary" className="mt-[26px]" busy={saveCap.isPending}>
          {t('capSave')}
        </Button>
      </form>
      {settled && n.chats > 0 ? (
        <Field label={t('moveTo')}>
          {(p) => (
            <Select
              {...p}
              value={n.owner?.id ?? ''}
              disabled={move.isPending}
              onChange={(e) => {
                move.mutate(e.target.value);
              }}
            >
              {n.owner ? null : <option value="">{t('choose')}</option>}
              {v.staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      ) : null}
      <ProblemNote error={saveCap.error ?? move.error} />
    </div>
  );
}
