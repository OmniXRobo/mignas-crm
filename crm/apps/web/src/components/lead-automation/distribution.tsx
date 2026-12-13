'use client';

import {
  DISTRIBUTION_METHODS,
  ROUTING_STAGES,
  type DistributionMethod,
  type IntakeKeyView,
  type LeadAutomationOptions,
  type PoolMember,
  type PoolView,
  type RoutingSettings,
  type RoutingStage,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, KeyRound, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { QueryState } from '../ui/query-state';
import { Check } from '../ui/tabs';
import { LEAD_OPTIONS_KEY, csv, fieldError } from './common';

export function DistributionTab({ options }: { options: LeadAutomationOptions }) {
  return (
    <div className="flex flex-col gap-4">
      <PoolsCard options={options} />
      {options.can.manage ? <SettingsCard options={options} /> : null}
      {options.can.manage ? <KeysCard /> : null}
    </div>
  );
}

function PoolsCard({ options }: { options: LeadAutomationOptions }) {
  const t = useTranslations('leadAuto');
  const qc = useQueryClient();
  const [editing, setEditing] = useState<PoolView | 'new' | null>(null);
  const pools = useQuery({
    queryKey: ['lead-automation', 'pools'],
    queryFn: () => api<PoolView[]>('/lead-automation/pools'),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/lead-automation/pools/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['lead-automation'] });
    },
  });
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{t('teams')}</h2>
        {options.can.manage ? (
          <Button
            size="sm"
            onClick={() => {
              setEditing('new');
            }}
          >
            <Plus className="size-4" aria-hidden />
            {t('newTeam')}
          </Button>
        ) : null}
      </div>
      <p className="text-sm text-muted">{t('teamsHelp')}</p>
      <ProblemNote error={remove.error} />
      <QueryState
        query={pools}
        empty={
          pools.data?.length === 0 ? (
            <p className="text-sm text-muted">{t('noTeams')}</p>
          ) : undefined
        }
      >
        <ul className="flex flex-col gap-3">
          {pools.data?.map((p) => (
            <li key={p.id} className="flex flex-col gap-2 rounded-lg border border-line p-3">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="min-w-0 flex-1 truncate font-medium">{p.name}</h3>
                <Badge tone="primary">{t(`dist.${p.method}`)}</Badge>
                {p.departmentName ? <Badge>{p.departmentName}</Badge> : null}
                {!p.enabled ? <Badge>{t('off')}</Badge> : null}
              </div>
              <ul className="flex flex-wrap gap-2">
                {p.members.map((m) => (
                  <li
                    key={m.userId}
                    className="rounded-full border border-line px-2.5 py-1 text-xs"
                    title={[...m.languages, ...m.countries, ...m.services].join(', ')}
                  >
                    {m.name}
                    {p.method === 'weighted_round_robin' ? ` ×${String(m.weight)}` : ''}
                    {' · '}
                    {t('openLeads', { n: m.openLeads })}
                    {m.capacity ? `/${String(m.capacity)}` : ''}
                    {m.onLeave ? ` · ${t('onLeave')}` : ''}
                    {!m.active ? ` · ${t('inactive')}` : ''}
                  </li>
                ))}
              </ul>
              {options.can.manage ? (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setEditing(p);
                    }}
                  >
                    <Pencil className="size-4" aria-hidden />
                    {t('edit')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      if (window.confirm(t('deleteTeamConfirm'))) remove.mutate(p.id);
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                    {t('delete')}
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </QueryState>
      {editing ? (
        <PoolDialog
          pool={editing === 'new' ? null : editing}
          options={options}
          onClose={() => {
            setEditing(null);
          }}
        />
      ) : null}
    </Card>
  );
}

function PoolDialog({
  pool,
  options,
  onClose,
}: {
  pool: PoolView | null;
  options: LeadAutomationOptions;
  onClose: () => void;
}) {
  const t = useTranslations('leadAuto');
  const qc = useQueryClient();
  const [name, setName] = useState(pool?.name ?? '');
  const [departmentId, setDepartmentId] = useState(pool?.departmentId ?? '');
  const [method, setMethod] = useState<DistributionMethod>(pool?.method ?? 'round_robin');
  const [onlyAvailable, setOnlyAvailable] = useState(pool?.onlyAvailable ?? true);
  const [requireSignedIn, setRequireSignedIn] = useState(pool?.requireSignedIn ?? false);
  const [enabled, setEnabled] = useState(pool?.enabled ?? true);
  const [members, setMembers] = useState<PoolMember[]>(
    pool?.members.map(({ userId, weight, capacity, languages, countries, services }) => ({
      userId,
      weight,
      capacity,
      languages,
      countries,
      services,
    })) ?? [],
  );
  const [adding, setAdding] = useState('');
  const setMember = (i: number, m: Partial<PoolMember>) => {
    setMembers((ms) => ms.map((x, j) => (j === i ? { ...x, ...m } : x)));
  };
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name,
        departmentId: departmentId || null,
        method,
        members,
        onlyAvailable,
        requireSignedIn,
        enabled,
      };
      return pool
        ? api(`/lead-automation/pools/${pool.id}`, {
            method: 'PATCH',
            body: { ...body, version: pool.version },
          })
        : api('/lead-automation/pools', { body });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['lead-automation'] });
      onClose();
    },
  });
  const userName = (id: string) => options.users.find((u) => u.id === id)?.name ?? id;
  const skills = method === 'skill_based';
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={pool ? t('editTeam') : t('newTeam')}
    >
      <div className="flex flex-col gap-3">
        <Field label={t('teamName')} error={fieldError(save.error, 'name')}>
          {(p) => (
            <Input
              {...p}
              value={name}
              maxLength={120}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          )}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('department')}>
            {(p) => (
              <Select
                {...p}
                value={departmentId}
                onChange={(e) => {
                  setDepartmentId(e.target.value);
                }}
              >
                <option value="">{t('none')}</option>
                {options.departments.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('method')} hint={t(`distHelp.${method}`)}>
            {(p) => (
              <Select
                {...p}
                value={method}
                onChange={(e) => {
                  setMethod(e.target.value as DistributionMethod);
                }}
              >
                {DISTRIBUTION_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {t(`dist.${m}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <div className="flex flex-col gap-1">
          <Check checked={onlyAvailable} onChange={setOnlyAvailable} label={t('onlyAvailable')} />
          <Check
            checked={requireSignedIn}
            onChange={setRequireSignedIn}
            label={t('requireSignedIn')}
          />
          <Check checked={enabled} onChange={setEnabled} label={t('enabled')} />
        </div>
        <fieldset className="flex flex-col gap-2 rounded-lg border border-line p-3">
          <legend className="px-1 text-sm font-medium">{t('members')}</legend>
          {members.map((m, i) => (
            <div key={m.userId} className="flex flex-col gap-2 rounded-md bg-surface2 p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{userName(m.userId)}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t('removeMember')}
                  onClick={() => {
                    setMembers(members.filter((_, j) => j !== i));
                  }}
                >
                  <X className="size-4" aria-hidden />
                </Button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {method === 'weighted_round_robin' ? (
                  <Field label={t('weight')}>
                    {(p) => (
                      <Input
                        {...p}
                        type="number"
                        min={1}
                        max={100}
                        value={m.weight}
                        onChange={(e) => {
                          setMember(i, { weight: Math.max(1, Number(e.target.value) || 1) });
                        }}
                      />
                    )}
                  </Field>
                ) : null}
                <Field label={t('capacity')} hint={t('capacityHint')}>
                  {(p) => (
                    <Input
                      {...p}
                      type="number"
                      min={1}
                      value={m.capacity ?? ''}
                      onChange={(e) => {
                        setMember(i, { capacity: e.target.value ? Number(e.target.value) : null });
                      }}
                    />
                  )}
                </Field>
                {skills ? (
                  <>
                    <Field label={t('languages')} hint="en, ar, hi">
                      {(p) => (
                        <Input
                          {...p}
                          defaultValue={m.languages.join(', ')}
                          onBlur={(e) => {
                            setMember(i, { languages: csv(e.target.value) });
                          }}
                        />
                      )}
                    </Field>
                    <Field label={t('countries')} hint="AE, IN, GB">
                      {(p) => (
                        <Input
                          {...p}
                          defaultValue={m.countries.join(', ')}
                          onBlur={(e) => {
                            setMember(i, {
                              countries: csv(e.target.value).map((c) => c.toUpperCase()),
                            });
                          }}
                        />
                      )}
                    </Field>
                    <Field label={t('services')}>
                      {(p) => (
                        <Input
                          {...p}
                          defaultValue={m.services.join(', ')}
                          onBlur={(e) => {
                            setMember(i, { services: csv(e.target.value) });
                          }}
                        />
                      )}
                    </Field>
                  </>
                ) : null}
              </div>
            </div>
          ))}
          <div className="flex gap-2">
            <Select
              aria-label={t('addMember')}
              value={adding}
              onChange={(e) => {
                setAdding(e.target.value);
              }}
            >
              <option value="">{t('addMember')}</option>
              {options.users
                .filter((u) => !members.some((m) => m.userId === u.id))
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
            </Select>
            <Button
              variant="secondary"
              disabled={!adding}
              onClick={() => {
                setMembers([
                  ...members,
                  {
                    userId: adding,
                    weight: 1,
                    capacity: null,
                    languages: [],
                    countries: [],
                    services: [],
                  },
                ]);
                setAdding('');
              }}
            >
              <Plus className="size-4" aria-hidden />
            </Button>
          </div>
          {fieldError(save.error, 'members') ? (
            <p className="text-sm text-danger">{fieldError(save.error, 'members')}</p>
          ) : null}
        </fieldset>
        <ProblemNote error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('close')}
          </Button>
          <Button
            busy={save.isPending}
            onClick={() => {
              save.mutate();
            }}
          >
            {t('save')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

const DAYS = [0, 1, 2, 3, 4, 5, 6] as const;

function SettingsCard({ options }: { options: LeadAutomationOptions }) {
  const t = useTranslations('leadAuto');
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState<RoutingSettings>(options.settings);
  const save = useMutation({
    mutationFn: () => api('/lead-automation/settings', { method: 'PUT', body: v }),
    onSuccess: () => {
      toast(t('saved'));
      void qc.invalidateQueries({ queryKey: LEAD_OPTIONS_KEY });
    },
  });
  const used = new Set(v.precedence);
  const moveStage = (i: number, by: number) => {
    const p = [...v.precedence];
    const j = i + by;
    const a = p[i];
    const b = p[j];
    if (!a || !b) return;
    p[i] = b;
    p[j] = a;
    setV({ ...v, precedence: p });
  };
  const toggleStage = (s: RoutingStage, on: boolean) => {
    setV({ ...v, precedence: on ? [...v.precedence, s] : v.precedence.filter((x) => x !== s) });
  };
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-semibold">{t('settings')}</h2>
      <Check
        checked={v.enabled}
        onChange={(b) => {
          setV({ ...v, enabled: b });
        }}
        label={t('routingOn')}
      />
      <p className="text-xs text-muted">{t('routingOnHint')}</p>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-sm font-medium">{t('precedence')}</legend>
        <p className="text-xs text-muted">{t('precedenceHint')}</p>
        <ol className="flex flex-col gap-1">
          {v.precedence.map((s, i) => (
            <li
              key={s}
              className="flex items-center gap-2 rounded-md bg-surface2 px-2 py-1 text-sm"
            >
              <span className="w-5 text-muted tabular-nums">{i + 1}</span>
              <span className="flex-1">{t(`stage.${s}`)}</span>
              <button
                type="button"
                aria-label={t('moveUp')}
                disabled={i === 0}
                className="rounded p-1 disabled:opacity-40"
                onClick={() => {
                  moveStage(i, -1);
                }}
              >
                <ArrowUp className="size-4" aria-hidden />
              </button>
              <button
                type="button"
                aria-label={t('moveDown')}
                disabled={i === v.precedence.length - 1}
                className="rounded p-1 disabled:opacity-40"
                onClick={() => {
                  moveStage(i, 1);
                }}
              >
                <ArrowDown className="size-4" aria-hidden />
              </button>
              <button
                type="button"
                aria-label={t('removeStage')}
                disabled={v.precedence.length === 1}
                className="rounded p-1 disabled:opacity-40"
                onClick={() => {
                  toggleStage(s, false);
                }}
              >
                <X className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ol>
        {ROUTING_STAGES.filter((s) => !used.has(s)).length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {ROUTING_STAGES.filter((s) => !used.has(s)).map((s) => (
              <Button
                key={s}
                size="sm"
                variant="secondary"
                onClick={() => {
                  toggleStage(s, true);
                }}
              >
                <Plus className="size-4" aria-hidden />
                {t(`stage.${s}`)}
              </Button>
            ))}
          </div>
        ) : null}
      </fieldset>
      <Check
        checked={v.keepExistingOwner}
        onChange={(b) => {
          setV({ ...v, keepExistingOwner: b });
        }}
        label={t('keepOwner')}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('defaultTeam')} hint={t('defaultTeamHint')}>
          {(p) => (
            <Select
              {...p}
              value={v.defaultPoolId ?? ''}
              onChange={(e) => {
                setV({ ...v, defaultPoolId: e.target.value || null });
              }}
            >
              <option value="">{t('unassignedQueue')}</option>
              {options.pools.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('outsideHours')}>
          {(p) => (
            <Select
              {...p}
              value={v.outsideHours}
              onChange={(e) => {
                setV({ ...v, outsideHours: e.target.value as 'assign' | 'queue' });
              }}
            >
              <option value="assign">{t('outside.assign')}</option>
              <option value="queue">{t('outside.queue')}</option>
            </Select>
          )}
        </Field>
        <Field label={t('workStart')} hint={t('workHoursHint')}>
          {(p) => (
            <Input
              {...p}
              type="time"
              value={v.workStart ?? ''}
              onChange={(e) => {
                setV({ ...v, workStart: e.target.value || null });
              }}
            />
          )}
        </Field>
        <Field label={t('workEnd')}>
          {(p) => (
            <Input
              {...p}
              type="time"
              value={v.workEnd ?? ''}
              onChange={(e) => {
                setV({ ...v, workEnd: e.target.value || null });
              }}
            />
          )}
        </Field>
        <Field label={t('duplicateWindow')} hint={t('duplicateWindowHint')}>
          {(p) => (
            <Input
              {...p}
              type="number"
              min={0}
              value={v.duplicateWindowDays}
              onChange={(e) => {
                setV({ ...v, duplicateWindowDays: Number(e.target.value) || 0 });
              }}
            />
          )}
        </Field>
      </div>
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-sm font-medium">{t('workDays')}</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {DAYS.map((dd) => (
            <Check
              key={dd}
              checked={(v.workDays ?? []).includes(dd)}
              onChange={(on) => {
                const cur = (v.workDays ?? []).filter((x) => x !== dd);
                const next = on ? [...cur, dd].sort() : cur;
                setV({ ...v, workDays: next.length ? next : null });
              }}
              label={t(`weekday.${String(dd)}`)}
            />
          ))}
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-sm font-medium">{t('wonStatuses')}</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {options.statuses.map((s) => (
            <Check
              key={s.id}
              checked={v.wonStatusIds.includes(s.id)}
              onChange={(on) => {
                const cur = v.wonStatusIds.filter((x) => x !== s.id);
                setV({ ...v, wonStatusIds: on ? [...cur, s.id] : cur });
              }}
              label={s.name}
            />
          ))}
        </div>
      </fieldset>
      <ProblemNote error={save.error} />
      <Button
        className="self-end"
        busy={save.isPending}
        onClick={() => {
          save.mutate();
        }}
      >
        {t('save')}
      </Button>
    </Card>
  );
}

/** Keys for websites, landing pages and other systems that send leads to the intake API. */
function KeysCard() {
  const t = useTranslations('leadAuto');
  const d = useDates();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const keys = useQuery({
    queryKey: ['lead-automation', 'keys'],
    queryFn: () => api<IntakeKeyView[]>('/lead-automation/keys'),
  });
  const create = useMutation({
    mutationFn: () => api<{ id: string; key: string }>('/lead-automation/keys', { body: { name } }),
    onSuccess: (r) => {
      setShown(r.key);
      setName('');
      void qc.invalidateQueries({ queryKey: ['lead-automation', 'keys'] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/lead-automation/keys/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['lead-automation', 'keys'] });
    },
  });
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-semibold">{t('intakeKeys')}</h2>
      <p className="text-sm text-muted">{t('intakeKeysHelp')}</p>
      <code className="rounded bg-surface2 p-2 text-xs" dir="ltr">
        POST /api/v1/webhooks/leads · Authorization: Bearer fdl_…
      </code>
      {shown ? (
        <div className="flex flex-col gap-1 rounded-lg border border-warning p-3">
          <p className="text-sm font-medium">{t('keyOnce')}</p>
          <code className="text-sm break-all" dir="ltr">
            {shown}
          </code>
        </div>
      ) : null}
      <div className="flex flex-wrap items-end gap-2">
        <Field label={t('keyName')} error={fieldError(create.error, 'name')}>
          {(p) => (
            <Input
              {...p}
              value={name}
              maxLength={80}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          )}
        </Field>
        <Button
          busy={create.isPending}
          disabled={!name.trim()}
          onClick={() => {
            create.mutate();
          }}
        >
          <KeyRound className="size-4" aria-hidden />
          {t('newKey')}
        </Button>
      </div>
      <ProblemNote error={revoke.error} />
      <QueryState query={keys}>
        <ul className="flex flex-col divide-y divide-line">
          {keys.data?.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <span className="flex-1">
                {k.name}{' '}
                <code className="text-xs text-muted" dir="ltr">
                  {k.prefix}…
                </code>
              </span>
              <span className="text-xs text-muted">
                {k.lastUsedAt ? t('keyUsed', { at: d.relative(k.lastUsedAt) }) : t('keyUnused')}
              </span>
              {k.revokedAt ? (
                <Badge>{t('revoked')}</Badge>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    if (window.confirm(t('revokeConfirm'))) revoke.mutate(k.id);
                  }}
                >
                  {t('revoke')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </QueryState>
    </Card>
  );
}
