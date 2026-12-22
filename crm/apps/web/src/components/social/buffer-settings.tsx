'use client';

import {
  BUFFER_FREE_PLAN,
  BUFFER_PLATFORMS,
  type SocialBufferChannelView,
  type SocialBufferLimits,
  type SocialBufferTestView,
  type SocialBufferView,
  type StaffOption,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ListChecks, Link2Off, Pause, Play, PlugZap, RefreshCw, Save } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { Switch } from '../ui/switch';
import { PlatformIcon } from './platform';

export const BUFFER_KEY = ['social', 'buffer'] as const;

function fieldError(error: unknown, path: string): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  return error.problem.errors?.find((e) => e.path === path || e.path.startsWith(`${path}.`))
    ?.message;
}

const HEALTH_DOT = { green: 'bg-success', amber: 'bg-warning', red: 'bg-danger' } as const;
const HEALTH_TONE = { green: 'success', amber: 'warning', red: 'danger' } as const;

/** Limits the admin may change; Free Plan Protection keeps the Free plan's caps on top. */
const LIMIT_KEYS = [
  'postsPerDay',
  'pendingPerChannel',
  'requestsPerChannel30d',
  'requestsCap30d',
  'requestsPer24h',
  'requestsPer15m',
  'reservePercent',
  'pauseOptionalAtPercent',
  'lookaheadMinutes',
  'minGapMinutes',
  'duplicateWindowHours',
] as const satisfies readonly (keyof SocialBufferLimits)[];

/** A green, amber or red dot with its words, for the connection's health. */
export function BufferHealth({ view }: { view: SocialBufferView }) {
  const t = useTranslations('socialBuffer');
  return (
    <span className="inline-flex items-center gap-2">
      <span className={cn('size-2.5 rounded-full', HEALTH_DOT[view.health])} aria-hidden />
      <Badge tone={HEALTH_TONE[view.health]}>
        {view.paused ? t('status.paused') : t(`status.${view.status}`)}
      </Badge>
    </span>
  );
}

/**
 * Settings > Social media > Publishing through Buffer (ADR 0070, 0071): the business's own Buffer API key
 * (kept encrypted, never shown again), its Buffer organization, the X, TikTok and Pinterest channels it may post to and
 * which CRM account each one is, how each X account publishes (Buffer or the direct X API, never
 * both), the limits that keep the Free plan's allowance, and pause, test and disconnect.
 */
export function BufferSettingsCard() {
  const t = useTranslations('socialBuffer');
  const q = useQuery({
    queryKey: BUFFER_KEY,
    queryFn: () => api<SocialBufferView>('/social/buffer'),
  });
  if (q.isPending)
    return (
      <Card>
        <Spinner label={t('loading')} />
      </Card>
    );
  if (q.error)
    return (
      <Card>
        <ProblemNote error={q.error} />
      </Card>
    );
  return <BufferSettingsForm key={q.data.version} view={q.data} />;
}

function BufferSettingsForm({ view }: { view: SocialBufferView }) {
  const t = useTranslations('socialBuffer');
  const d = useDates();
  const qc = useQueryClient();
  const toast = useToast();
  const manage = view.can.manage;
  const [enabled, setEnabled] = useState(view.enabled);
  const [apiKey, setApiKey] = useState('');
  const [expires, setExpires] = useState(view.keyExpiresAt?.slice(0, 10) ?? '');
  const [orgId, setOrgId] = useState(view.bufferOrgId ?? '');
  const [freePlan, setFreePlan] = useState(view.freePlanProtection);
  const [limits, setLimits] = useState<SocialBufferLimits>(view.limits);
  const [orgs, setOrgs] = useState<{ id: string; name: string }[]>(
    view.bufferOrgId
      ? [{ id: view.bufferOrgId, name: view.bufferOrgName ?? view.bufferOrgId }]
      : [],
  );
  const [leaving, setLeaving] = useState(false);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['social'] });
  };
  const after = (v: SocialBufferView) => {
    qc.setQueryData(BUFFER_KEY, v);
    refresh();
  };

  const test = useMutation({
    mutationFn: () =>
      api<SocialBufferTestView>('/social/buffer/test', {
        body: apiKey.trim() ? { apiKey: apiKey.trim() } : {},
      }),
    onSuccess: (r) => {
      if (r.organizations.length) {
        setOrgs(r.organizations);
        if (!r.organizations.some((o) => o.id === orgId) && r.organizations[0])
          setOrgId(r.organizations[0].id);
      }
    },
  });
  const save = useMutation({
    mutationFn: () =>
      api<SocialBufferView>('/social/buffer', {
        method: 'PUT',
        body: {
          enabled,
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          keyExpiresAt: expires ? new Date(`${expires}T00:00:00Z`).toISOString() : null,
          bufferOrgId: orgId || null,
          limits,
          freePlanProtection: freePlan,
          version: view.version,
        },
      }),
    onSuccess: (v) => {
      setApiKey('');
      toast(t('saved'), 'success');
      after(v);
    },
  });
  const fetchChannels = useMutation({
    mutationFn: () => api<SocialBufferView>('/social/buffer/channels/refresh', { method: 'POST' }),
    onSuccess: after,
  });
  const pause = useMutation({
    mutationFn: (paused: boolean) =>
      api<SocialBufferView>(`/social/buffer/${paused ? 'pause' : 'resume'}`, {
        method: 'POST',
        body: paused ? { reason: null } : {},
      }),
    onSuccess: after,
  });
  const disconnect = useMutation({
    mutationFn: () => api<SocialBufferView>('/social/buffer', { method: 'DELETE' }),
    onSuccess: (v) => {
      setLeaving(false);
      after(v);
    },
  });
  const provider = useMutation({
    mutationFn: ({ id, via }: { id: string; via: 'direct' | 'buffer' }) =>
      api<SocialBufferView>(`/social/buffer/accounts/${id}/provider`, {
        method: 'PUT',
        body: { publishVia: via },
      }),
    onSuccess: after,
  });
  const channels = view.channels.filter((c) => c.platform);
  const otherChannels = view.channels.length - channels.length;
  const xAccounts = view.accounts.filter((a) => a.platform === 'x');

  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex flex-1 gap-1 sm:flex-none">
          {BUFFER_PLATFORMS.map((p) => (
            <PlatformIcon key={p} platform={p} className="size-8 text-xs" />
          ))}
        </div>
        <div className="order-last min-w-0 basis-full sm:order-none sm:flex-1 sm:basis-0">
          <h2 className="text-lg font-semibold">{t('title')}</h2>
          <p className="text-sm text-muted">{t('help')}</p>
        </div>
        <BufferHealth view={view} />
      </div>

      {view.statusMessage ? (
        <p className="text-sm text-warning" dir="auto" role="status">
          {view.statusMessage}
        </p>
      ) : null}
      {view.blockedUntil ? (
        <p className="text-sm text-warning" role="status">
          {t('blockedUntil', { when: d.dateTime(view.blockedUntil) })}
        </p>
      ) : null}
      {view.keyExpiresInDays !== null && view.keyExpiresInDays <= 14 ? (
        <p className={cn('text-sm', view.keyExpiresInDays <= 0 ? 'text-danger' : 'text-warning')}>
          {view.keyExpiresInDays <= 0
            ? t('keyExpired')
            : t('keyExpiresSoon', { days: view.keyExpiresInDays })}
        </p>
      ) : null}

      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted">{t('account')}</dt>
          <dd dir="auto">{view.bufferAccountName ?? t('none')}</dd>
        </div>
        <div>
          <dt className="text-muted">{t('organization')}</dt>
          <dd dir="auto">{view.bufferOrgName ?? t('none')}</dd>
        </div>
        <div>
          <dt className="text-muted">{t('key')}</dt>
          <dd dir="ltr" className="font-mono text-start">
            {view.keyHint ? `••••••${view.keyHint}` : t('none')}
          </dd>
        </div>
        <div>
          <dt className="text-muted">{t('lastTested')}</dt>
          <dd>{view.lastTestedAt ? d.dateTime(view.lastTestedAt) : t('never')}</dd>
        </div>
      </dl>

      {manage ? (
        <form
          className="flex flex-col gap-4"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Switch checked={enabled} onCheckedChange={setEnabled} label={t('enabled')} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t('apiKey')}
              hint={view.configured ? t('apiKeySaved') : t('apiKeyHint')}
              error={fieldError(save.error, 'apiKey')}
            >
              {(p) => (
                <Input
                  {...p}
                  type="password"
                  dir="ltr"
                  autoComplete="new-password"
                  data-1p-ignore
                  data-lpignore="true"
                  value={apiKey}
                  onChange={(e) => {
                    setApiKey(e.target.value);
                    test.reset();
                  }}
                />
              )}
            </Field>
            <Field
              label={t('keyExpiresAt')}
              hint={t('keyExpiresHint')}
              error={fieldError(save.error, 'keyExpiresAt')}
            >
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  dir="ltr"
                  value={expires}
                  onChange={(e) => {
                    setExpires(e.target.value);
                  }}
                />
              )}
            </Field>
            <Field
              label={t('organization')}
              hint={t('organizationHint')}
              error={fieldError(save.error, 'bufferOrgId')}
            >
              {(p) => (
                <Select
                  {...p}
                  value={orgId}
                  onChange={(e) => {
                    setOrgId(e.target.value);
                  }}
                >
                  <option value="">{t('organizationAuto')}</option>
                  {orgs.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>

          {test.data ? (
            <p
              role="status"
              className={cn('text-sm', test.data.ok ? 'text-success' : 'text-danger')}
              dir="auto"
            >
              {test.data.ok
                ? t('testOk', { name: test.data.accountName ?? '' })
                : t('testFailed', { message: test.data.message })}
            </p>
          ) : null}
          <ProblemNote error={test.error} />

          <div className="flex flex-col gap-3 rounded-lg border border-line p-3">
            <Switch
              checked={freePlan}
              onCheckedChange={setFreePlan}
              label={t('freePlanProtection')}
            />
            <p className="text-xs text-muted">
              {t('freePlanHelp', {
                channels: BUFFER_FREE_PLAN.channels,
                perChannel: BUFFER_FREE_PLAN.requestsPerChannel30d,
                cap: BUFFER_FREE_PLAN.requestsCap30d,
                pending: BUFFER_FREE_PLAN.pendingPerChannel,
              })}
            </p>
            <details>
              <summary className="cursor-pointer text-sm font-medium">{t('limitsTitle')}</summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {LIMIT_KEYS.map((k) => (
                  <Field
                    key={k}
                    label={t(`limits.${k}`)}
                    hint={
                      view.effectiveLimits[k] !== limits[k]
                        ? t('inForce', { n: view.effectiveLimits[k] })
                        : undefined
                    }
                    error={fieldError(save.error, `limits.${k}`)}
                  >
                    {(p) => (
                      <Input
                        {...p}
                        type="number"
                        inputMode="numeric"
                        min={0}
                        dir="ltr"
                        value={limits[k]}
                        onChange={(e) => {
                          setLimits((l) => ({ ...l, [k]: Number(e.target.value) }));
                        }}
                      />
                    )}
                  </Field>
                ))}
              </div>
            </details>
          </div>

          <ProblemNote error={save.error} />
          <ProblemDetails error={save.error} />
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              busy={test.isPending}
              disabled={!apiKey.trim() && !view.configured}
              onClick={() => {
                test.mutate();
              }}
            >
              <PlugZap className="size-4" aria-hidden />
              {t('test')}
            </Button>
            <Button type="submit" busy={save.isPending}>
              <Save className="size-4" aria-hidden />
              {t('save')}
            </Button>
            {view.configured ? (
              <>
                <Button
                  variant="secondary"
                  busy={fetchChannels.isPending}
                  onClick={() => {
                    fetchChannels.mutate();
                  }}
                >
                  <RefreshCw className="size-4" aria-hidden />
                  {t('fetchAccounts')}
                </Button>
                <Button
                  variant="secondary"
                  busy={pause.isPending}
                  onClick={() => {
                    pause.mutate(!view.paused);
                  }}
                >
                  {view.paused ? (
                    <Play className="size-4" aria-hidden />
                  ) : (
                    <Pause className="size-4" aria-hidden />
                  )}
                  {view.paused ? t('resume') : t('pause')}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setLeaving(true);
                  }}
                >
                  <Link2Off className="size-4" aria-hidden />
                  {t('disconnect')}
                </Button>
              </>
            ) : null}
            <Link
              href="/social/buffer"
              className="inline-flex h-10 items-center gap-2 rounded-lg px-4 text-sm font-medium text-link hover:bg-surface2"
            >
              <ListChecks className="size-4" aria-hidden />
              {t('openQueue')}
            </Link>
          </div>
          <ProblemNote error={fetchChannels.error ?? pause.error} />
        </form>
      ) : (
        <Link href="/social/buffer" className="text-sm text-link hover:underline">
          {t('openQueue')}
        </Link>
      )}

      {view.configured ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t('channelsTitle')}</h3>
          <p className="text-xs text-muted">
            {view.channelsFetchedAt
              ? t('channelsFetched', { when: d.dateTime(view.channelsFetchedAt) })
              : t('channelsNever')}
            {otherChannels ? ` ${t('otherChannels', { n: otherChannels })}` : ''}
          </p>
          {channels.length === 0 ? (
            <p className="text-sm text-muted">{t('noChannels')}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {channels.map((c) => (
                <ChannelRow key={c.id} channel={c} view={view} manage={manage} onSaved={after} />
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {xAccounts.length ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t('providerTitle')}</h3>
          <p className="text-xs text-muted">{t('providerHelp')}</p>
          <ul className="flex flex-col gap-2">
            {xAccounts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate font-medium" dir="auto">
                  {a.name}
                  {a.handle ? <span className="ms-1 text-muted">{a.handle}</span> : null}
                </span>
                {manage ? (
                  <Select
                    aria-label={t('providerFor', { name: a.name })}
                    className="w-auto"
                    value={a.publishVia}
                    disabled={provider.isPending}
                    onChange={(e) => {
                      provider.mutate({ id: a.id, via: e.target.value as 'direct' | 'buffer' });
                    }}
                  >
                    <option value="buffer">{t('via.buffer')}</option>
                    <option value="direct" disabled={!a.hasDirectToken}>
                      {a.hasDirectToken ? t('via.direct') : t('via.directMissing')}
                    </option>
                  </Select>
                ) : (
                  <Badge tone="neutral">{t(`via.${a.publishVia}`)}</Badge>
                )}
              </li>
            ))}
          </ul>
          <ProblemNote error={provider.error} />
        </section>
      ) : null}

      {leaving ? (
        <Dialog
          open
          title={t('disconnectTitle')}
          onOpenChange={(o) => {
            if (!o) setLeaving(false);
          }}
        >
          <p className="text-sm">{t('disconnectBody')}</p>
          <ProblemNote error={disconnect.error} />
          <div className="mt-4 flex justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => {
                setLeaving(false);
              }}
            >
              {t('cancel')}
            </Button>
            <Button
              variant="danger"
              busy={disconnect.isPending}
              onClick={() => {
                disconnect.mutate();
              }}
            >
              {t('disconnect')}
            </Button>
          </div>
        </Dialog>
      ) : null}
    </Card>
  );
}

/** Every field the API refused, so a refusal never shows without its reason. */
function ProblemDetails({ error }: { error: unknown }) {
  if (!(error instanceof ApiError) || !error.problem.errors?.length) return null;
  return (
    <ul className="list-inside list-disc text-sm text-danger">
      {error.problem.errors.map((e) => (
        <li key={`${e.path}-${e.message}`} dir="auto">
          {e.message}
        </li>
      ))}
    </ul>
  );
}

const NEW_ACCOUNT = '__new__';

/**
 * One channel in Buffer: allow it, say which CRM account it is, who may post to it and, for
 * Pinterest, the board Pins go to.
 */
function ChannelRow({
  channel,
  view,
  manage,
  onSaved,
}: {
  channel: SocialBufferChannelView;
  view: SocialBufferView;
  manage: boolean;
  onSaved: (v: SocialBufferView) => void;
}) {
  const t = useTranslations('socialBuffer');
  const [people, setPeople] = useState(false);
  const save = useMutation({
    mutationFn: (body: {
      authorized: boolean;
      accountId: string | null;
      allowedUserIds: string[];
      defaultBoardId?: string | null;
    }) => api<SocialBufferView>(`/social/buffer/channels/${channel.id}`, { method: 'PUT', body }),
    onSuccess: onSaved,
  });
  const current = {
    authorized: channel.authorized,
    accountId: channel.accountId,
    allowedUserIds: channel.allowedUserIds,
  };
  const taken = new Set(
    view.channels.filter((c) => c.id !== channel.id && c.accountId).map((c) => c.accountId),
  );
  const trouble = channel.isDisconnected || channel.isLocked;
  return (
    <li className="flex flex-col gap-2 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        {channel.platform ? <PlatformIcon platform={channel.platform} className="size-7" /> : null}
        {channel.avatar ? (
          <img
            src={channel.avatar}
            alt=""
            className="size-8 rounded-full border border-line"
            referrerPolicy="no-referrer"
          />
        ) : null}
        <span className="min-w-0 flex-1 truncate font-medium" dir="auto">
          {channel.displayName ?? channel.name}
          <span className="ms-1 text-muted">@{channel.name}</span>
        </span>
        {channel.isDisconnected ? <Badge tone="danger">{t('channel.disconnected')}</Badge> : null}
        {channel.isLocked ? <Badge tone="danger">{t('channel.locked')}</Badge> : null}
        {channel.isQueuePaused ? <Badge tone="warning">{t('channel.queuePaused')}</Badge> : null}
        {channel.remotePending ? (
          <Badge tone="neutral">{t('channel.remotePending', { n: channel.remotePending })}</Badge>
        ) : null}
        {manage ? (
          <Switch
            checked={channel.authorized}
            disabled={save.isPending || (trouble && !channel.authorized)}
            onCheckedChange={(v) => {
              save.mutate({ ...current, authorized: v });
            }}
            label={t('channel.authorized')}
          />
        ) : (
          <Badge tone={channel.authorized ? 'success' : 'neutral'}>
            {channel.authorized ? t('channel.authorized') : t('channel.notAuthorized')}
          </Badge>
        )}
      </div>
      {channel.authorized ? (
        <div className="flex flex-wrap items-center gap-2">
          {manage ? (
            <Select
              aria-label={t('channel.account')}
              className="w-full sm:w-72"
              value={channel.accountId ?? NEW_ACCOUNT}
              disabled={save.isPending}
              onChange={(e) => {
                const v = e.target.value;
                save.mutate({ ...current, accountId: v === NEW_ACCOUNT ? null : v });
              }}
            >
              <option value={NEW_ACCOUNT}>
                {channel.accountId ? t('channel.account') : t('channel.newAccount')}
              </option>
              {view.accounts
                .filter((a) => a.platform === channel.platform)
                .map((a) => (
                  <option key={a.id} value={a.id} disabled={taken.has(a.id)}>
                    {a.name}
                  </option>
                ))}
            </Select>
          ) : (
            <span className="text-muted" dir="auto">
              {channel.accountName ?? t('none')}
            </span>
          )}
          <span className="text-xs text-muted">
            {channel.allowedUserIds.length
              ? t('channel.someStaff', { n: channel.allowedUserIds.length })
              : t('channel.allStaff')}
          </span>
          {manage ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setPeople(true);
              }}
            >
              {t('channel.who')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {channel.authorized && channel.platform === 'pinterest' ? (
        channel.boards.length === 0 ? (
          <p className="text-xs text-warning">{t('channel.noBoards')}</p>
        ) : (
          <div className="flex flex-col gap-1">
            {manage ? (
              <Select
                aria-label={t('channel.board')}
                className="w-full sm:w-72"
                value={channel.defaultBoardId ?? ''}
                disabled={save.isPending}
                onChange={(e) => {
                  save.mutate({ ...current, defaultBoardId: e.target.value || null });
                }}
              >
                <option value="">{t('channel.chooseBoard')}</option>
                {channel.boards.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            ) : null}
            <p className={cn('text-xs', channel.defaultBoardId ? 'text-muted' : 'text-warning')}>
              {channel.defaultBoardId
                ? t('channel.boardHelp', {
                    name:
                      channel.boards.find((b) => b.id === channel.defaultBoardId)?.name ??
                      t('none'),
                  })
                : t('channel.boardNeeded')}
            </p>
          </div>
        )
      ) : null}
      <ProblemNote error={save.error} />
      {people ? (
        <AllowedStaffDialog
          picked={channel.allowedUserIds}
          busy={save.isPending}
          onClose={() => {
            setPeople(false);
          }}
          onSave={(ids) => {
            save.mutate(
              { ...current, allowedUserIds: ids },
              {
                onSuccess: () => {
                  setPeople(false);
                },
              },
            );
          }}
        />
      ) : null}
    </li>
  );
}

/** Who may post to one account: nobody picked means everyone allowed to post. */
function AllowedStaffDialog({
  picked: initial,
  busy,
  onClose,
  onSave,
}: {
  picked: string[];
  busy: boolean;
  onClose: () => void;
  onSave: (ids: string[]) => void;
}) {
  const t = useTranslations('socialBuffer');
  const [picked, setPicked] = useState(initial);
  const staff = useQuery({
    queryKey: ['social', 'staff'],
    queryFn: () => api<StaffOption[]>('/social/threads/staff'),
  });
  return (
    <Dialog
      open
      title={t('channel.whoTitle')}
      description={t('channel.whoHelp')}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      {staff.isPending ? (
        <Spinner label={t('loading')} />
      ) : staff.error ? (
        <ProblemNote error={staff.error} />
      ) : (
        <fieldset className="flex max-h-72 flex-col gap-1 overflow-y-auto">
          <legend className="sr-only">{t('channel.whoTitle')}</legend>
          {staff.data.map((s) => (
            <label
              key={s.id}
              className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-surface2"
            >
              <input
                type="checkbox"
                checked={picked.includes(s.id)}
                onChange={(e) => {
                  setPicked((p) =>
                    e.target.checked ? [...new Set([...p, s.id])] : p.filter((x) => x !== s.id),
                  );
                }}
              />
              <span dir="auto">{s.name}</span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          {t('cancel')}
        </Button>
        <Button
          busy={busy}
          onClick={() => {
            onSave(picked);
          }}
        >
          {t('save')}
        </Button>
      </div>
    </Dialog>
  );
}
