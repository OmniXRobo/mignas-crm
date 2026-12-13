'use client';

import type { EscalationRuleView, LeadAutomationOptions } from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { QueryState } from '../ui/query-state';
import { Check } from '../ui/tabs';
import { fieldError } from './common';

type Action = EscalationRuleView['action'];

/** No reply within n minutes: move the lead to someone else, tell a supervisor, or both. */
export function EscalationTab({ options }: { options: LeadAutomationOptions }) {
  const t = useTranslations('leadAuto');
  const qc = useQueryClient();
  const [editing, setEditing] = useState<EscalationRuleView | 'new' | null>(null);
  const list = useQuery({
    queryKey: ['lead-automation', 'escalations'],
    queryFn: () => api<EscalationRuleView[]>('/lead-automation/escalations'),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/lead-automation/escalations/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['lead-automation', 'escalations'] });
    },
  });
  const pool = (id: string | null) =>
    id ? (options.pools.find((p) => p.id === id)?.name ?? '') : t('allTeams');
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">{t('escalationHelp')}</p>
        {options.can.manage ? (
          <Button
            onClick={() => {
              setEditing('new');
            }}
          >
            <Plus className="size-4" aria-hidden />
            {t('newEscalation')}
          </Button>
        ) : null}
      </div>
      <ProblemNote error={remove.error} />
      <QueryState
        query={list}
        empty={
          list.data?.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted">{t('noEscalations')}</p>
          ) : undefined
        }
      >
        <ul className="flex flex-col gap-3">
          {list.data?.map((r) => (
            <li key={r.id}>
              <Card className="flex flex-col gap-2 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="min-w-0 flex-1 truncate font-semibold">{r.name}</h3>
                  <Badge tone={r.enabled ? 'success' : 'neutral'}>
                    {r.enabled ? t('on') : t('off')}
                  </Badge>
                </div>
                <p className="text-sm">
                  {t('escalationSummary', {
                    team: pool(r.poolId),
                    minutes: r.responseMinutes,
                    action: t(`escAction.${r.action}`),
                  })}
                </p>
                <p className="text-xs text-muted">
                  {t('maxReassign', { n: r.maxReassignments })}
                  {r.workingHoursOnly ? ` · ${t('workingHoursOnly')}` : ''}
                </p>
                {options.can.manage ? (
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setEditing(r);
                      }}
                    >
                      <Pencil className="size-4" aria-hidden />
                      {t('edit')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        if (window.confirm(t('deleteEscalationConfirm'))) remove.mutate(r.id);
                      }}
                    >
                      <Trash2 className="size-4" aria-hidden />
                      {t('delete')}
                    </Button>
                  </div>
                ) : null}
              </Card>
            </li>
          ))}
        </ul>
      </QueryState>
      {editing ? (
        <EscalationDialog
          rule={editing === 'new' ? null : editing}
          options={options}
          onClose={() => {
            setEditing(null);
          }}
        />
      ) : null}
    </div>
  );
}

function EscalationDialog({
  rule,
  options,
  onClose,
}: {
  rule: EscalationRuleView | null;
  options: LeadAutomationOptions;
  onClose: () => void;
}) {
  const t = useTranslations('leadAuto');
  const qc = useQueryClient();
  const [name, setName] = useState(rule?.name ?? '');
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [poolId, setPoolId] = useState(rule?.poolId ?? '');
  const [responseMinutes, setResponseMinutes] = useState(rule?.responseMinutes ?? 15);
  const [action, setAction] = useState<Action>(rule?.action ?? 'reassign_and_notify');
  const [supervisorIds, setSupervisorIds] = useState<string[]>(rule?.supervisorIds ?? []);
  const [maxReassignments, setMax] = useState(rule?.maxReassignments ?? 2);
  const [workingHoursOnly, setWho] = useState(rule?.workingHoursOnly ?? false);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name,
        enabled,
        poolId: poolId || null,
        responseMinutes,
        action,
        supervisorIds,
        maxReassignments,
        workingHoursOnly,
      };
      return rule
        ? api(`/lead-automation/escalations/${rule.id}`, {
            method: 'PATCH',
            body: { ...body, version: rule.version },
          })
        : api('/lead-automation/escalations', { body });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['lead-automation', 'escalations'] });
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={rule ? t('editEscalation') : t('newEscalation')}
    >
      <div className="flex flex-col gap-3">
        <Field label={t('ruleName')} error={fieldError(save.error, 'name')}>
          {(p) => (
            <Input
              {...p}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          )}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('team')}>
            {(p) => (
              <Select
                {...p}
                value={poolId}
                onChange={(e) => {
                  setPoolId(e.target.value);
                }}
              >
                <option value="">{t('allTeams')}</option>
                {options.pools.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('responseMinutes')} error={fieldError(save.error, 'responseMinutes')}>
            {(p) => (
              <Input
                {...p}
                type="number"
                min={1}
                value={responseMinutes}
                onChange={(e) => {
                  setResponseMinutes(Number(e.target.value) || 1);
                }}
              />
            )}
          </Field>
          <Field label={t('escalationAction')}>
            {(p) => (
              <Select
                {...p}
                value={action}
                onChange={(e) => {
                  setAction(e.target.value as Action);
                }}
              >
                {(['reassign', 'notify', 'reassign_and_notify'] as const).map((a) => (
                  <option key={a} value={a}>
                    {t(`escAction.${a}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('maxReassignments')}>
            {(p) => (
              <Input
                {...p}
                type="number"
                min={0}
                max={20}
                value={maxReassignments}
                onChange={(e) => {
                  setMax(Number(e.target.value) || 0);
                }}
              />
            )}
          </Field>
        </div>
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-medium">{t('supervisors')}</legend>
          <div className="flex max-h-32 flex-wrap gap-x-4 gap-y-1 overflow-y-auto">
            {options.users.map((u) => (
              <Check
                key={u.id}
                checked={supervisorIds.includes(u.id)}
                onChange={(on) => {
                  const cur = supervisorIds.filter((x) => x !== u.id);
                  setSupervisorIds(on ? [...cur, u.id] : cur);
                }}
                label={u.name}
              />
            ))}
          </div>
        </fieldset>
        <Check checked={workingHoursOnly} onChange={setWho} label={t('workingHoursOnly')} />
        <Check checked={enabled} onChange={setEnabled} label={t('enabled')} />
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
