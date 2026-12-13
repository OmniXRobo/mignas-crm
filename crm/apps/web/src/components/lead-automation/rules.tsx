'use client';

import {
  CONDITION_FIELDS,
  CONDITION_OPERATORS,
  LEAD_PRIORITIES,
  LEAD_SOURCES,
  type Condition,
  type ConditionField,
  type ConditionGroup,
  type ConditionOperator,
  type LeadAutomationOptions,
  type RoutingRuleView,
  type RoutingTestResult,
  type RuleActions,
  type RuleKind,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FlaskConical, Pencil, Plus, Trash2, X } from 'lucide-react';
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
import { Switch } from '../ui/switch';
import { Check } from '../ui/tabs';
import { csv, fieldError } from './common';

const BOOLEAN_FIELDS: ReadonlySet<ConditionField> = new Set(['existing_customer', 'working_hours']);
const MULTI: ReadonlySet<ConditionOperator> = new Set(['any_of', 'contains_any']);
const NO_VALUE: ReadonlySet<ConditionOperator> = new Set(['is_true', 'is_false', 'exists']);

/** Fields offered first for each kind of rule. */
const FIELDS_FOR: Record<RuleKind, readonly ConditionField[]> = {
  campaign: [
    'campaign_id',
    'adset_id',
    'ad_id',
    'form_id',
    'ad_account_id',
    'campaign_name',
    'adset_name',
    'ad_name',
    'form_name',
    'utm_source',
    'utm_medium',
    'utm_campaign',
    'source',
  ],
  whatsapp: [
    'whatsapp_number',
    'referral',
    'ad_id',
    'message',
    'service',
    'country',
    'language',
    'existing_customer',
    'working_hours',
  ],
  rule: CONDITION_FIELDS,
};

export interface RuleDraft {
  kind: RuleKind;
  name: string;
  description: string;
  enabled: boolean;
  priority: number;
  conditions: ConditionGroup;
  actions: RuleActions;
}

const NO_ACTIONS: RuleActions = {
  departmentId: null,
  poolId: null,
  userId: null,
  category: null,
  priority: null,
  labelIds: [],
  statusId: null,
  notifyUserIds: [],
  followUpMinutes: null,
};

export function newRule(kind: RuleKind, condition?: Condition, name = ''): RuleDraft {
  const field = FIELDS_FOR[kind][0] ?? 'source';
  return {
    kind,
    name,
    description: '',
    enabled: false,
    priority: 100,
    conditions: {
      match: 'all',
      conditions: [condition ?? { field, operator: 'equals', values: [] }],
    },
    actions: NO_ACTIONS,
  };
}

export function RulesTab({ kind, options }: { kind: RuleKind; options: LeadAutomationOptions }) {
  const t = useTranslations('leadAuto');
  const [editing, setEditing] = useState<RoutingRuleView | RuleDraft | null>(null);
  const [testing, setTesting] = useState<string | null | false>(false);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">{t(`rulesHelp.${kind}`)}</p>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              setTesting(null);
            }}
          >
            <FlaskConical className="size-4" aria-hidden />
            {t('testAll')}
          </Button>
          {options.can.manage ? (
            <Button
              onClick={() => {
                setEditing(newRule(kind));
              }}
            >
              <Plus className="size-4" aria-hidden />
              {t('newRule')}
            </Button>
          ) : null}
        </div>
      </div>
      <RuleList
        kind={kind}
        options={options}
        onEdit={setEditing}
        onTest={(id) => {
          setTesting(id);
        }}
      />
      {editing ? (
        <RuleDialog
          rule={editing}
          options={options}
          onClose={() => {
            setEditing(null);
          }}
        />
      ) : null}
      {testing !== false ? (
        <TestDialog
          ruleId={testing}
          options={options}
          onClose={() => {
            setTesting(false);
          }}
        />
      ) : null}
    </div>
  );
}

export function RuleList({
  kind,
  options,
  onEdit,
  onTest,
}: {
  kind: RuleKind;
  options: LeadAutomationOptions;
  onEdit: (r: RoutingRuleView) => void;
  onTest: (id: string) => void;
}) {
  const t = useTranslations('leadAuto');
  const d = useDates();
  const qc = useQueryClient();
  const rules = useQuery({
    queryKey: ['lead-automation', 'rules', kind],
    queryFn: () => api<RoutingRuleView[]>(`/lead-automation/rules?kind=${kind}`),
  });
  const toggle = useMutation({
    mutationFn: (r: RoutingRuleView) =>
      api(`/lead-automation/rules/${r.id}`, {
        method: 'PATCH',
        body: { version: r.version, enabled: !r.enabled },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['lead-automation', 'rules'] });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/lead-automation/rules/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['lead-automation', 'rules'] });
    },
  });
  const target = (a: RuleActions) =>
    [
      a.userId ? options.users.find((u) => u.id === a.userId)?.name : null,
      a.poolId ? options.pools.find((p) => p.id === a.poolId)?.name : null,
      a.departmentId ? options.departments.find((x) => x.id === a.departmentId)?.name : null,
      a.category,
      a.priority ? t(`priority.${a.priority}`) : null,
    ]
      .filter(Boolean)
      .join(' · ');
  return (
    <QueryState
      query={rules}
      empty={
        rules.data?.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted">{t('noRules')}</p>
        ) : undefined
      }
    >
      <ProblemNote error={toggle.error ?? remove.error} />
      <ul className="flex flex-col gap-3">
        {rules.data?.map((r) => (
          <li key={r.id}>
            <Card className="flex flex-col gap-2 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="min-w-0 flex-1 truncate font-semibold">{r.name}</h3>
                <Badge tone="neutral">{t(`stage.${r.stage}`)}</Badge>
                <Badge tone="neutral">{t('priorityN', { n: r.priority })}</Badge>
                {options.can.manage ? (
                  <Switch
                    checked={r.enabled}
                    label={t('enabled')}
                    disabled={toggle.isPending}
                    onCheckedChange={() => {
                      toggle.mutate(r);
                    }}
                  />
                ) : (
                  <Badge tone={r.enabled ? 'success' : 'neutral'}>
                    {r.enabled ? t('on') : t('off')}
                  </Badge>
                )}
              </div>
              <p className="text-sm">
                <span className="text-muted">{t('when')} </span>
                {r.conditions.conditions
                  .map(
                    (c) =>
                      `${t(`field.${c.field}`)} ${t(`op.${c.operator}`)} ${c.values.join(', ')}`,
                  )
                  .join(r.conditions.match === 'all' ? ` ${t('and')} ` : ` ${t('or')} `)}
              </p>
              <p className="text-sm">
                <span className="text-muted">{t('then')} </span>
                {target(r.actions) || t('noAction')}
              </p>
              <p className="text-xs text-muted">
                {t('matched', { n: r.matchCount })}
                {r.lastMatchedAt ? ` · ${d.relative(r.lastMatchedAt)}` : ''}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    onTest(r.id);
                  }}
                >
                  <FlaskConical className="size-4" aria-hidden />
                  {t('test')}
                </Button>
                {options.can.manage ? (
                  <>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        onEdit(r);
                      }}
                    >
                      <Pencil className="size-4" aria-hidden />
                      {t('edit')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        if (window.confirm(t('deleteRuleConfirm'))) remove.mutate(r.id);
                      }}
                    >
                      <Trash2 className="size-4" aria-hidden />
                      {t('delete')}
                    </Button>
                  </>
                ) : null}
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </QueryState>
  );
}

function ValueInput({
  condition: c,
  options,
  onChange,
}: {
  condition: Condition;
  options: LeadAutomationOptions;
  onChange: (values: string[]) => void;
}) {
  const t = useTranslations('leadAuto');
  if (NO_VALUE.has(c.operator)) return null;
  if (c.field === 'whatsapp_number' && !MULTI.has(c.operator))
    return (
      <Select
        aria-label={t('value')}
        value={c.values[0] ?? ''}
        onChange={(e) => {
          onChange(e.target.value ? [e.target.value] : []);
        }}
      >
        <option value="">{t('choose')}</option>
        {options.numbers.map((n) => (
          <option key={n.id} value={n.id}>
            {n.name}
            {n.phone ? ` (${n.phone})` : ''}
          </option>
        ))}
      </Select>
    );
  if (c.field === 'source' && !MULTI.has(c.operator))
    return (
      <Select
        aria-label={t('value')}
        value={c.values[0] ?? ''}
        onChange={(e) => {
          onChange(e.target.value ? [e.target.value] : []);
        }}
      >
        <option value="">{t('choose')}</option>
        {LEAD_SOURCES.map((s) => (
          <option key={s} value={s}>
            {t(`source.${s}`)}
          </option>
        ))}
      </Select>
    );
  return (
    <Input
      aria-label={t('value')}
      placeholder={MULTI.has(c.operator) ? t('valuesHint') : ''}
      defaultValue={MULTI.has(c.operator) ? c.values.join(', ') : (c.values[0] ?? '')}
      onBlur={(e) => {
        onChange(
          MULTI.has(c.operator)
            ? csv(e.target.value)
            : e.target.value.trim()
              ? [e.target.value.trim()]
              : [],
        );
      }}
    />
  );
}

export function RuleDialog({
  rule,
  options,
  onClose,
}: {
  rule: RoutingRuleView | RuleDraft;
  options: LeadAutomationOptions;
  onClose: () => void;
}) {
  const t = useTranslations('leadAuto');
  const qc = useQueryClient();
  const toast = useToast();
  const existing = 'id' in rule ? rule : null;
  const [draft, setDraft] = useState<RuleDraft>({
    kind: rule.kind,
    name: rule.name,
    description: rule.description ?? '',
    enabled: rule.enabled,
    priority: rule.priority,
    conditions: rule.conditions,
    actions: rule.actions,
  });
  const fields = FIELDS_FOR[draft.kind];
  const setCond = (i: number, c: Partial<Condition>) => {
    setDraft((d) => ({
      ...d,
      conditions: {
        ...d.conditions,
        conditions: d.conditions.conditions.map((x, j) => (j === i ? { ...x, ...c } : x)),
      },
    }));
  };
  const setAct = <K extends keyof RuleActions>(k: K, v: RuleActions[K]) => {
    setDraft((d) => ({ ...d, actions: { ...d.actions, [k]: v } }));
  };
  const toggleIn = (k: 'labelIds' | 'notifyUserIds', id: string, on: boolean) => {
    const list = draft.actions[k].filter((x) => x !== id);
    setAct(k, on ? [...list, id] : list);
  };
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: draft.name,
        description: draft.description.trim() || null,
        enabled: draft.enabled,
        priority: draft.priority,
        conditions: draft.conditions,
        actions: draft.actions,
      };
      return existing
        ? api(`/lead-automation/rules/${existing.id}`, {
            method: 'PATCH',
            body: { ...body, version: existing.version },
          })
        : api('/lead-automation/rules', { body: { ...body, kind: draft.kind } });
    },
    onSuccess: () => {
      toast(t('saved'));
      void qc.invalidateQueries({ queryKey: ['lead-automation'] });
      onClose();
    },
  });
  const err = save.error;
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={existing ? t('editRule') : t('newRule')}
      description={t(`rulesHelp.${draft.kind}`)}
    >
      <div className="flex flex-col gap-3">
        <Field label={t('ruleName')} error={fieldError(err, 'name')}>
          {(p) => (
            <Input
              {...p}
              value={draft.name}
              maxLength={120}
              onChange={(e) => {
                setDraft({ ...draft, name: e.target.value });
              }}
            />
          )}
        </Field>
        <Field label={t('description')}>
          {(p) => (
            <Input
              {...p}
              value={draft.description}
              maxLength={500}
              onChange={(e) => {
                setDraft({ ...draft, description: e.target.value });
              }}
            />
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('priorityField')} hint={t('priorityHint')}>
            {(p) => (
              <Input
                {...p}
                type="number"
                min={0}
                max={10000}
                value={draft.priority}
                onChange={(e) => {
                  setDraft({ ...draft, priority: Number(e.target.value) || 0 });
                }}
              />
            )}
          </Field>
          <div className="flex items-end pb-2">
            <Check
              checked={draft.enabled}
              onChange={(v) => {
                setDraft({ ...draft, enabled: v });
              }}
              label={t('enabled')}
            />
          </div>
        </div>

        <fieldset className="flex flex-col gap-2 rounded-lg border border-line p-3">
          <legend className="px-1 text-sm font-medium">{t('conditions')}</legend>
          <Select
            aria-label={t('matchLabel')}
            value={draft.conditions.match}
            onChange={(e) => {
              setDraft({
                ...draft,
                conditions: { ...draft.conditions, match: e.target.value as 'all' | 'any' },
              });
            }}
          >
            <option value="all">{t('matchAll')}</option>
            <option value="any">{t('matchAny')}</option>
          </Select>
          {draft.conditions.conditions.map((c, i) => (
            <div
              key={i}
              className="grid gap-2 rounded-md bg-surface2 p-2 sm:grid-cols-[1fr_1fr_1.4fr_auto]"
            >
              <Select
                aria-label={t('fieldLabel')}
                value={c.field}
                onChange={(e) => {
                  const field = e.target.value as ConditionField;
                  setCond(i, {
                    field,
                    operator: BOOLEAN_FIELDS.has(field) ? 'is_true' : 'equals',
                    values: [],
                  });
                }}
              >
                {[...new Set([...fields, c.field])].map((f) => (
                  <option key={f} value={f}>
                    {t(`field.${f}`)}
                  </option>
                ))}
              </Select>
              <Select
                aria-label={t('operatorLabel')}
                value={c.operator}
                onChange={(e) => {
                  setCond(i, { operator: e.target.value as ConditionOperator });
                }}
              >
                {CONDITION_OPERATORS.filter((o) =>
                  BOOLEAN_FIELDS.has(c.field)
                    ? o === 'is_true' || o === 'is_false'
                    : o !== 'is_true' && o !== 'is_false',
                ).map((o) => (
                  <option key={o} value={o}>
                    {t(`op.${o}`)}
                  </option>
                ))}
              </Select>
              <ValueInput
                key={`${String(i)}-${c.field}-${c.operator}`}
                condition={c}
                options={options}
                onChange={(values) => {
                  setCond(i, { values });
                }}
              />
              <Button
                size="sm"
                variant="ghost"
                aria-label={t('removeCondition')}
                disabled={draft.conditions.conditions.length === 1}
                onClick={() => {
                  setDraft({
                    ...draft,
                    conditions: {
                      ...draft.conditions,
                      conditions: draft.conditions.conditions.filter((_, j) => j !== i),
                    },
                  });
                }}
              >
                <X className="size-4" aria-hidden />
              </Button>
            </div>
          ))}
          <Button
            size="sm"
            variant="secondary"
            className="self-start"
            onClick={() => {
              setDraft({
                ...draft,
                conditions: {
                  ...draft.conditions,
                  conditions: [
                    ...draft.conditions.conditions,
                    { field: fields[0] ?? 'source', operator: 'equals', values: [] },
                  ],
                },
              });
            }}
          >
            <Plus className="size-4" aria-hidden />
            {t('addCondition')}
          </Button>
          <p className="text-xs text-muted">{t('idsFirst')}</p>
          {fieldError(err, 'conditions') ? (
            <p className="text-sm text-danger">{fieldError(err, 'conditions')}</p>
          ) : null}
        </fieldset>

        <fieldset className="flex flex-col gap-3 rounded-lg border border-line p-3">
          <legend className="px-1 text-sm font-medium">{t('actions')}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('assignTeam')} error={fieldError(err, 'actions.poolId')}>
              {(p) => (
                <Select
                  {...p}
                  value={draft.actions.poolId ?? ''}
                  onChange={(e) => {
                    setAct('poolId', e.target.value || null);
                  }}
                >
                  <option value="">{t('none')}</option>
                  {options.pools.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('assignConsultant')} hint={t('assignConsultantHint')}>
              {(p) => (
                <Select
                  {...p}
                  value={draft.actions.userId ?? ''}
                  onChange={(e) => {
                    setAct('userId', e.target.value || null);
                  }}
                >
                  <option value="">{t('none')}</option>
                  {options.users.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('department')}>
              {(p) => (
                <Select
                  {...p}
                  value={draft.actions.departmentId ?? ''}
                  onChange={(e) => {
                    setAct('departmentId', e.target.value || null);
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
            <Field label={t('clientStatus')}>
              {(p) => (
                <Select
                  {...p}
                  value={draft.actions.statusId ?? ''}
                  onChange={(e) => {
                    setAct('statusId', e.target.value || null);
                  }}
                >
                  <option value="">{t('none')}</option>
                  {options.statuses.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('category')}>
              {(p) => (
                <Input
                  {...p}
                  value={draft.actions.category ?? ''}
                  maxLength={80}
                  onChange={(e) => {
                    setAct('category', e.target.value || null);
                  }}
                />
              )}
            </Field>
            <Field label={t('priorityLabel')}>
              {(p) => (
                <Select
                  {...p}
                  value={draft.actions.priority ?? ''}
                  onChange={(e) => {
                    setAct('priority', (e.target.value || null) as RuleActions['priority']);
                  }}
                >
                  <option value="">{t('none')}</option>
                  {LEAD_PRIORITIES.map((x) => (
                    <option key={x} value={x}>
                      {t(`priority.${x}`)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('followUp')} hint={t('followUpHint')}>
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={5}
                  value={draft.actions.followUpMinutes ?? ''}
                  onChange={(e) => {
                    setAct('followUpMinutes', e.target.value ? Number(e.target.value) : null);
                  }}
                />
              )}
            </Field>
          </div>
          {options.labels.length > 0 ? (
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium">{t('labels')}</span>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {options.labels.map((l) => (
                  <Check
                    key={l.id}
                    checked={draft.actions.labelIds.includes(l.id)}
                    onChange={(on) => {
                      toggleIn('labelIds', l.id, on);
                    }}
                    label={l.name}
                  />
                ))}
              </div>
            </div>
          ) : null}
          <div className="flex flex-col gap-1">
            <span className="text-sm font-medium">{t('notify')}</span>
            <div className="flex max-h-32 flex-wrap gap-x-4 gap-y-1 overflow-y-auto">
              {options.users.map((u) => (
                <Check
                  key={u.id}
                  checked={draft.actions.notifyUserIds.includes(u.id)}
                  onChange={(on) => {
                    toggleIn('notifyUserIds', u.id, on);
                  }}
                  label={u.name}
                />
              ))}
            </div>
          </div>
          {fieldError(err, 'actions') ? (
            <p className="text-sm text-danger">{fieldError(err, 'actions')}</p>
          ) : null}
        </fieldset>
        <ProblemNote error={err} />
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

interface Facts {
  source: (typeof LEAD_SOURCES)[number];
  campaignId: string;
  campaignName: string;
  adsetId: string;
  adId: string;
  adName: string;
  formId: string;
  channelAccountId: string;
  referralHeadline: string;
  message: string;
  country: string;
  language: string;
  service: string;
  utmCampaign: string;
  existingCustomer: boolean;
  inWorkingHours: boolean;
}

const TEXT_FACTS = [
  'campaignId',
  'campaignName',
  'adsetId',
  'adId',
  'adName',
  'formId',
  'referralHeadline',
  'message',
  'service',
  'country',
  'language',
  'utmCampaign',
] as const;

/** Try a sample lead against one rule or all active rules, without assigning anyone. */
export function TestDialog({
  ruleId,
  options,
  onClose,
}: {
  ruleId: string | null;
  options: LeadAutomationOptions;
  onClose: () => void;
}) {
  const t = useTranslations('leadAuto');
  const [f, setF] = useState<Facts>({
    source: 'whatsapp',
    campaignId: '',
    campaignName: '',
    adsetId: '',
    adId: '',
    adName: '',
    formId: '',
    channelAccountId: '',
    referralHeadline: '',
    message: '',
    country: '',
    language: '',
    service: '',
    utmCampaign: '',
    existingCustomer: false,
    inWorkingHours: true,
  });
  const run = useMutation({
    mutationFn: () => {
      const facts: Record<string, unknown> = {
        source: f.source,
        existingCustomer: f.existingCustomer,
        inWorkingHours: f.inWorkingHours,
        channelAccountId: f.channelAccountId || null,
      };
      for (const k of TEXT_FACTS) facts[k] = f[k].trim() || null;
      return api<RoutingTestResult>('/lead-automation/rules/test', { body: { ruleId, facts } });
    },
  });
  const r = run.data;
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={ruleId ? t('testRule') : t('testAll')}
      description={t('testHelp')}
    >
      <div className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('field.source')}>
            {(p) => (
              <Select
                {...p}
                value={f.source}
                onChange={(e) => {
                  setF({ ...f, source: e.target.value as Facts['source'] });
                }}
              >
                {LEAD_SOURCES.map((s) => (
                  <option key={s} value={s}>
                    {t(`source.${s}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('field.whatsapp_number')}>
            {(p) => (
              <Select
                {...p}
                value={f.channelAccountId}
                onChange={(e) => {
                  setF({ ...f, channelAccountId: e.target.value });
                }}
              >
                <option value="">{t('none')}</option>
                {options.numbers.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {TEXT_FACTS.map((k) => (
            <Field key={k} label={t(`fact.${k}`)}>
              {(p) => (
                <Input
                  {...p}
                  value={f[k]}
                  onChange={(e) => {
                    setF({ ...f, [k]: e.target.value });
                  }}
                />
              )}
            </Field>
          ))}
        </div>
        <div className="flex flex-wrap gap-4">
          <Check
            checked={f.existingCustomer}
            onChange={(v) => {
              setF({ ...f, existingCustomer: v });
            }}
            label={t('field.existing_customer')}
          />
          <Check
            checked={f.inWorkingHours}
            onChange={(v) => {
              setF({ ...f, inWorkingHours: v });
            }}
            label={t('field.working_hours')}
          />
        </div>
        <ProblemNote error={run.error} />
        <Button
          className="self-end"
          busy={run.isPending}
          onClick={() => {
            run.mutate();
          }}
        >
          <FlaskConical className="size-4" aria-hidden />
          {t('runTest')}
        </Button>
        {r ? (
          <Card className="flex flex-col gap-2 p-3">
            <p className="font-medium">
              {r.rule ? t('decidedBy', { name: r.rule.name }) : t('noRuleMatched')}
            </p>
            <p className="text-sm">
              {r.wouldAssign ? t('wouldAssign', { name: r.wouldAssign.name }) : t('wouldQueue')}
            </p>
            <p className="text-sm text-muted">{r.reason}</p>
            <ul className="flex flex-col gap-1 text-sm">
              {r.trace.map((x) => (
                <li key={x.id} className="flex items-center gap-2">
                  <Badge tone={x.matched ? 'success' : 'neutral'}>
                    {x.matched ? t('matches') : t('noMatch')}
                  </Badge>
                  {x.name}
                  <span className="text-xs text-muted">
                    {t(`stage.${x.stage}`)}
                    {!x.enabled ? ` · ${t('off')}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </div>
    </Dialog>
  );
}
