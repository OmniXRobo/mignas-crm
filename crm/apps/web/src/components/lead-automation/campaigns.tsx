'use client';

import type {
  ConditionField,
  LeadAutomationOptions,
  MetaCatalogItem,
  RoutingRuleView,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FlaskConical, Plus, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Field, Input, Select } from '../ui/field';
import { PasswordInput } from '../ui/password-input';
import { ProblemNote } from '../ui/problem';
import { QueryState } from '../ui/query-state';
import { LEAD_OPTIONS_KEY, csv, fieldError } from './common';
import { newRule, RuleDialog, type RuleDraft, RuleList, TestDialog } from './rules';

const ID_FIELD: Record<MetaCatalogItem['kind'], ConditionField> = {
  campaign: 'campaign_id',
  adset: 'adset_id',
  ad: 'ad_id',
  form: 'form_id',
};

/** Campaign mapping: Meta campaigns, ad sets, ads and forms to teams and consultants. */
export function CampaignTab({ options }: { options: LeadAutomationOptions }) {
  const t = useTranslations('leadAuto');
  const [editing, setEditing] = useState<RoutingRuleView | RuleDraft | null>(null);
  const [testing, setTesting] = useState<string | null | false>(false);
  return (
    <div className="flex flex-col gap-4">
      {options.can.manage ? <MetaSyncCard options={options} /> : null}
      <Catalog
        canManage={options.can.manage}
        onMap={(item) => {
          setEditing(
            newRule(
              'campaign',
              { field: ID_FIELD[item.kind], operator: 'equals', values: [item.externalId] },
              item.name,
            ),
          );
        }}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{t('campaignRules')}</h2>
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
                setEditing(newRule('campaign'));
              }}
            >
              <Plus className="size-4" aria-hidden />
              {t('newRule')}
            </Button>
          ) : null}
        </div>
      </div>
      <p className="text-sm text-muted">{t('rulesHelp.campaign')}</p>
      <RuleList
        kind="campaign"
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

function MetaSyncCard({ options }: { options: LeadAutomationOptions }) {
  const t = useTranslations('leadAuto');
  const d = useDates();
  const qc = useQueryClient();
  const toast = useToast();
  const meta = options.metaAds;
  const [ids, setIds] = useState(meta.adAccountIds.join(', '));
  const [token, setToken] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api('/lead-automation/meta-ads', {
        method: 'PUT',
        body: { adAccountIds: csv(ids), ...(token ? { accessToken: token } : {}) },
      }),
    onSuccess: () => {
      setToken('');
      toast(t('saved'));
      void qc.invalidateQueries({ queryKey: LEAD_OPTIONS_KEY });
    },
  });
  const sync = useMutation({
    mutationFn: () =>
      api<{ campaigns: number; adsets: number; ads: number; forms: number; errors: string[] }>(
        '/lead-automation/meta-ads/sync',
        { method: 'POST' },
      ),
    onSuccess: (r) => {
      toast(t('synced', { campaigns: r.campaigns, adsets: r.adsets, ads: r.ads, forms: r.forms }));
      void qc.invalidateQueries({ queryKey: ['lead-automation'] });
    },
  });
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-semibold">{t('metaSync')}</h2>
      <p className="text-sm text-muted">{t('metaSyncHelp')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label={t('adAccounts')}
          hint={t('adAccountsHint')}
          error={fieldError(save.error, 'adAccountIds')}
        >
          {(p) => (
            <Input
              {...p}
              value={ids}
              placeholder="act_1234567890"
              onChange={(e) => {
                setIds(e.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('metaToken')} hint={meta.hasToken ? t('tokenSaved') : t('tokenMissing')}>
          {(p) => (
            <PasswordInput
              {...p}
              value={token}
              autoComplete="off"
              onChange={(e) => {
                setToken(e.target.value);
              }}
            />
          )}
        </Field>
      </div>
      <p className="text-xs text-muted">
        {meta.syncedAt ? t('lastSync', { at: d.dateTime(meta.syncedAt) }) : t('neverSynced')}
      </p>
      {meta.error ? <p className="text-sm text-danger">{meta.error}</p> : null}
      {sync.data?.errors.length ? (
        <ul className="text-sm text-danger">
          {sync.data.errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      ) : null}
      <ProblemNote error={save.error ?? sync.error} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="secondary"
          busy={sync.isPending}
          disabled={!meta.hasToken}
          onClick={() => {
            sync.mutate();
          }}
        >
          <RefreshCw className="size-4" aria-hidden />
          {t('syncNow')}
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
    </Card>
  );
}

function Catalog({
  canManage,
  onMap,
}: {
  canManage: boolean;
  onMap: (item: MetaCatalogItem) => void;
}) {
  const t = useTranslations('leadAuto');
  const [kind, setKind] = useState<MetaCatalogItem['kind'] | ''>('');
  const [q, setQ] = useState('');
  const params = new URLSearchParams();
  if (kind) params.set('kind', kind);
  if (q.trim()) params.set('q', q.trim());
  const list = useQuery({
    queryKey: ['lead-automation', 'catalog', params.toString()],
    queryFn: () => api<MetaCatalogItem[]>(`/lead-automation/catalog?${params.toString()}`),
  });
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-semibold">{t('catalog')}</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('catalogKind')}>
          {(p) => (
            <Select
              {...p}
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as typeof kind);
              }}
            >
              <option value="">{t('any')}</option>
              {(['campaign', 'adset', 'ad', 'form'] as const).map((k) => (
                <option key={k} value={k}>
                  {t(`catalogKinds.${k}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('search')}>
          {(p) => (
            <Input
              {...p}
              type="search"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
              }}
            />
          )}
        </Field>
      </div>
      <QueryState
        query={list}
        empty={
          list.data?.length === 0 ? (
            <p className="text-sm text-muted">{t('catalogEmpty')}</p>
          ) : undefined
        }
      >
        <ul className="flex max-h-80 flex-col divide-y divide-line overflow-y-auto">
          {list.data?.map((item) => (
            <li
              key={`${item.kind}:${item.externalId}`}
              className="flex flex-wrap items-center gap-2 py-2"
            >
              <Badge>{t(`catalogKinds.${item.kind}`)}</Badge>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{item.name}</p>
                <p className="text-xs text-muted tabular-nums">
                  {item.externalId}
                  {item.status ? ` · ${item.status}` : ''}
                </p>
              </div>
              {canManage ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    onMap(item);
                  }}
                >
                  {t('mapIt')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      </QueryState>
    </Card>
  );
}
