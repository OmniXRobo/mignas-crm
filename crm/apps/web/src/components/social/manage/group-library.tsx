'use client';

import {
  GROUP_ACTIVITY,
  GROUP_KINDS,
  GROUP_MEMBERSHIP,
  GROUP_PERMISSION,
  GROUP_PROMOTION,
  type ClientStatusView,
  type GroupBulkResult,
  type GroupDashboardView,
  type GroupKind,
  type GroupLimits,
  type GroupPerformanceView,
  type GroupView,
  type HoldView,
  type SocialLibraryOptions,
  type SocialProtectionSettings,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Ban,
  ExternalLink,
  Pause,
  Pencil,
  Play,
  Plus,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useToast } from '../../toast';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Card } from '../../ui/card';
import { Dialog } from '../../ui/dialog';
import { Field, Input, Select } from '../../ui/field';
import { ProblemNote } from '../../ui/problem';
import { QueryState } from '../../ui/query-state';
import { Check, Stat, TabBar } from '../../ui/tabs';
import { OPTIONS_KEY, fieldError } from './common';

const SUB = ['overview', 'groups', 'results', 'limits'] as const;
type Sub = (typeof SUB)[number];
const GROUPS_KEY = ['social', 'group-library'] as const;

const splitList = (v: string) =>
  v
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean);

/**
 * Facebook and LinkedIn groups (ADR 0054): overview with publishing holds, the group library,
 * results by group, category, campaign and hour, and the business's limits. Groups are always
 * posted by a person (no official API); the CRM chooses, paces and prepares.
 */
export function GroupLibraryTab({ options }: { options: SocialLibraryOptions }) {
  const t = useTranslations('socialGroups');
  const [sub, setSub] = useState<Sub>('overview');
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted">{t('help')}</p>
      <TabBar
        label={t('title')}
        tabs={SUB.map((k) => ({ key: k, label: t(`sub.${k}`) }))}
        value={sub}
        onChange={setSub}
      />
      {sub === 'overview' ? <Overview options={options} go={setSub} /> : null}
      {sub === 'groups' ? <Library options={options} /> : null}
      {sub === 'results' ? <Results /> : null}
      {sub === 'limits' ? <Limits options={options} /> : null}
    </div>
  );
}

// ───────────── Overview ─────────────

function Overview({ options, go }: { options: SocialLibraryOptions; go: (s: Sub) => void }) {
  const t = useTranslations('socialGroups');
  const d = useDates();
  const q = useQuery({
    queryKey: [...GROUPS_KEY, 'dashboard'],
    queryFn: () => api<GroupDashboardView>('/social/group-library/dashboard'),
    refetchInterval: 60_000,
  });
  const v = q.data;
  return (
    <QueryState query={q}>
      {v ? (
        <div className="flex flex-col gap-4">
          {!v.configured ? (
            <Card className="flex flex-wrap items-center justify-between gap-3 border-warning">
              <p className="text-sm">{t('notConfigured')}</p>
              {options.can.manage ? (
                <Button
                  size="sm"
                  onClick={() => {
                    go('limits');
                  }}
                >
                  {t('setLimits')}
                </Button>
              ) : null}
            </Card>
          ) : null}
          <HoldsCard holds={v.holds} canManage={options.can.manage} />
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {GROUP_KINDS.map((k) => (
              <Stat
                key={k}
                label={t(`kindPlural.${k}`)}
                value={String(v.groups[k].total)}
                hint={t('groupSplit', {
                  active: v.groups[k].active,
                  disabled: v.groups[k].disabled,
                  black: v.groups[k].blacklisted,
                })}
              />
            ))}
            <Stat label={t('dash.scheduled')} value={String(v.tasks.scheduled)} />
            <Stat label={t('dash.pendingManual')} value={String(v.tasks.pendingManual)} />
            <Stat
              label={t('dash.published')}
              value={String(v.tasks.published)}
              hint={t('last30')}
            />
            <Stat label={t('dash.rejected')} value={String(v.tasks.rejected)} hint={t('last30')} />
            <Stat label={t('dash.skipped')} value={String(v.tasks.skipped)} hint={t('last30')} />
            <Stat label={t('dash.held')} value={String(v.tasks.held)} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="flex flex-col gap-3">
              <h2 className="font-semibold">{t('capacity')}</h2>
              <ul className="flex flex-col gap-2 text-sm">
                {v.capacity.map((c) => (
                  <li key={c.kind} className="flex flex-wrap justify-between gap-2">
                    <span>{t(`kindPlural.${c.kind}`)}</span>
                    <span className="text-muted tabular-nums">
                      {c.limit === null
                        ? t('noLimit')
                        : t('capacityLine', {
                            used: c.usedLast24h,
                            planned: c.plannedNext24h,
                            left: c.remainingNext24h ?? 0,
                            limit: c.limit,
                          })}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="text-sm">
                {v.next
                  ? t('next', { at: d.dateTime(v.next.at), group: v.next.group })
                  : t('noNext')}
              </p>
            </Card>
            <Card className="flex flex-col gap-3">
              <h2 className="font-semibold">{t('campaigns')}</h2>
              {v.campaigns.length === 0 ? (
                <p className="text-sm text-muted">{t('noCampaigns')}</p>
              ) : (
                <ul className="flex flex-col divide-y divide-line text-sm">
                  {v.campaigns.map((c) => (
                    <li key={c.scheduleId} className="flex justify-between gap-3 py-2">
                      <span className="min-w-0 truncate">{c.name}</span>
                      <span className="shrink-0 text-muted">
                        {t('campaignGroups', { n: c.groups })}
                        {c.nextRunAt ? ` · ${d.dateTime(c.nextRunAt)}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
          <p className="text-xs text-muted">{t('calendarNote')}</p>
        </div>
      ) : null}
    </QueryState>
  );
}

function HoldsCard({ holds, canManage }: { holds: HoldView[]; canManage: boolean }) {
  const t = useTranslations('socialGroups');
  const d = useDates();
  const [resuming, setResuming] = useState<HoldView | null>(null);
  if (!holds.length) return <Card className="text-sm text-success">{t('noHolds')}</Card>;
  return (
    <Card className="flex flex-col gap-3 border-danger">
      <h2 className="font-semibold text-danger">{t('holds')}</h2>
      <p className="text-sm text-muted">{t('holdsHelp')}</p>
      <ul className="flex flex-col divide-y divide-line">
        {holds.map((h) => (
          <li key={h.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
            <div className="min-w-0">
              <p className="text-sm font-medium">
                <Pause className="me-1 inline size-4 text-danger" aria-hidden />
                {h.target} · {t(`holdKind.${h.kind}`)}
              </p>
              <p className="text-xs text-muted">
                {h.message} · {d.dateTime(h.createdAt)}
              </p>
            </div>
            {canManage ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setResuming(h);
                }}
              >
                <Play className="size-4" aria-hidden />
                {t('resume')}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {resuming ? (
        <ResumeDialog
          hold={resuming}
          onClose={() => {
            setResuming(null);
          }}
        />
      ) : null}
    </Card>
  );
}

function ResumeDialog({ hold, onClose }: { hold: HoldView; onClose: () => void }) {
  const t = useTranslations('socialGroups');
  const qc = useQueryClient();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const save = useMutation({
    mutationFn: () =>
      api(`/social/group-library/holds/${hold.id}/resolve`, { body: { note, confirmed } }),
    onSuccess: () => {
      toast(t('resumed'));
      void qc.invalidateQueries({ queryKey: ['social'] });
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('resumeTitle', { target: hold.target })}
      description={hold.message}
    >
      <div className="flex flex-col gap-3">
        <Field label={t('resumeNote')} error={fieldError(save.error, 'note')}>
          {(p) => (
            <Input
              {...p}
              value={note}
              maxLength={500}
              onChange={(e) => {
                setNote(e.target.value);
              }}
            />
          )}
        </Field>
        <Check checked={confirmed} onChange={setConfirmed} label={t('resumeConfirm')} />
        <ProblemNote error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            busy={save.isPending}
            disabled={!confirmed || note.trim().length < 3}
            onClick={() => {
              save.mutate();
            }}
          >
            {t('resume')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

// ───────────── Library ─────────────

function Library({ options }: { options: SocialLibraryOptions }) {
  const t = useTranslations('socialGroups');
  const qc = useQueryClient();
  const toast = useToast();
  const [kind, setKind] = useState<GroupKind | 'all'>('all');
  const [status, setStatus] = useState<'all' | 'active' | 'disabled' | 'blacklisted'>('all');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<GroupView | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const qs = new URLSearchParams({ kind, status, ...(search ? { q: search } : {}) });
  const list = useQuery({
    queryKey: [...GROUPS_KEY, 'list', kind, status, search],
    queryFn: () => api<GroupView[]>(`/social/group-library?${qs.toString()}`),
  });
  const bulk = useMutation({
    mutationFn: (action: string) =>
      api<{ changed: number; aiNote: string | null }>('/social/group-library/bulk', {
        body: { ids: selected, action, reason: null },
      }),
    onSuccess: (r) => {
      toast(r.aiNote ?? t('changed', { n: r.changed }));
      setSelected([]);
      void qc.invalidateQueries({ queryKey: GROUPS_KEY });
      void qc.invalidateQueries({ queryKey: OPTIONS_KEY });
    },
  });
  const rows = list.data ?? [];
  const allOn = rows.length > 0 && rows.every((g) => selected.includes(g.id));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-2">
        <Field label={t('search')}>
          {(p) => (
            <Input
              {...p}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
              }}
              className="sm:w-56"
            />
          )}
        </Field>
        <Field label={t('platform')}>
          {(p) => (
            <Select
              {...p}
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as GroupKind | 'all');
              }}
            >
              <option value="all">{t('all')}</option>
              {GROUP_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`kindPlural.${k}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('status')}>
          {(p) => (
            <Select
              {...p}
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as typeof status);
              }}
            >
              {(['all', 'active', 'disabled', 'blacklisted'] as const).map((s) => (
                <option key={s} value={s}>
                  {t(`statusOf.${s}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {options.can.manage ? (
          <div className="ms-auto flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                setImporting(true);
              }}
            >
              <Upload className="size-4" aria-hidden />
              {t('import')}
            </Button>
            <Button
              onClick={() => {
                setEditing('new');
              }}
            >
              <Plus className="size-4" aria-hidden />
              {t('add')}
            </Button>
          </div>
        ) : null}
      </div>
      <p className="text-xs text-muted">{t('importNote')}</p>
      {options.can.manage && selected.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line p-2 text-sm">
          <span>{t('selectedN', { n: selected.length })}</span>
          {(['categorize', 'enable', 'disable', 'blacklist', 'unblacklist', 'delete'] as const).map(
            (a) => (
              <Button
                key={a}
                size="sm"
                variant={a === 'delete' ? 'ghost' : 'secondary'}
                busy={bulk.isPending}
                onClick={() => {
                  if (a !== 'delete' || window.confirm(t('deleteConfirm'))) bulk.mutate(a);
                }}
              >
                {a === 'categorize' ? <Sparkles className="size-4" aria-hidden /> : null}
                {t(`bulk.${a}`)}
              </Button>
            ),
          )}
        </div>
      ) : null}
      <ProblemNote error={bulk.error} />
      <QueryState
        query={list}
        empty={
          rows.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted">{t('empty')}</p>
          ) : undefined
        }
      >
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="bg-surface2 text-muted">
              <tr>
                <th className="w-8 p-2">
                  {options.can.manage ? (
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      aria-label={t('selectAll')}
                      checked={allOn}
                      onChange={(e) => {
                        setSelected(e.target.checked ? rows.map((g) => g.id) : []);
                      }}
                    />
                  ) : null}
                </th>
                <th className="p-2 text-start font-normal">{t('name')}</th>
                <th className="p-2 text-start font-normal">{t('categories')}</th>
                <th className="p-2 text-start font-normal">{t('where')}</th>
                <th className="p-2 text-start font-normal">{t('rules')}</th>
                <th className="p-2 text-end font-normal">{t('results')}</th>
                <th className="p-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((g) => (
                <tr key={g.id} className="border-t border-line align-top">
                  <td className="p-2">
                    {options.can.manage ? (
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        aria-label={g.name}
                        checked={selected.includes(g.id)}
                        onChange={(e) => {
                          setSelected((s) =>
                            e.target.checked ? [...s, g.id] : s.filter((x) => x !== g.id),
                          );
                        }}
                      />
                    ) : null}
                  </td>
                  <td className="p-2">
                    <a
                      href={g.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-link"
                    >
                      {g.name}
                      <ExternalLink className="size-3" aria-hidden />
                    </a>
                    <p className="text-xs text-muted">
                      {t(`kind.${g.kind}`)}
                      {g.brand ? ` · ${g.brand}` : ''}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {g.blacklisted ? (
                        <Badge tone="danger">{t('statusOf.blacklisted')}</Badge>
                      ) : null}
                      {!g.enabled && !g.blacklisted ? (
                        <Badge tone="neutral">{t('statusOf.disabled')}</Badge>
                      ) : null}
                      {g.held ? <Badge tone="danger">{t('paused')}</Badge> : null}
                    </div>
                  </td>
                  <td className="p-2">{g.categories.join(', ') || '—'}</td>
                  <td className="p-2">
                    {[g.countries.join(' '), g.languages.join(' ')].filter(Boolean).join(' · ') ||
                      '—'}
                  </td>
                  <td className="p-2 text-xs">
                    <p>{t(`promotion.${g.promotion}`)}</p>
                    <p className="text-muted">
                      {t(`permission.${g.permission}`)} · {t(`membership.${g.membership}`)}
                    </p>
                  </td>
                  <td className="p-2 text-end text-xs tabular-nums">
                    {t('statsLine', {
                      posts: g.stats.published,
                      leads: g.stats.leads,
                      rejected: g.stats.rejected,
                    })}
                  </td>
                  <td className="p-2 text-end">
                    {options.can.manage ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t('edit')}
                        onClick={() => {
                          setEditing(g);
                        }}
                      >
                        <Pencil className="size-4" aria-hidden />
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </QueryState>
      {editing ? (
        <GroupDialog
          group={editing === 'new' ? null : editing}
          brands={options.brands}
          onClose={() => {
            setEditing(null);
          }}
        />
      ) : null}
      {importing ? (
        <ImportDialog
          brands={options.brands}
          onClose={() => {
            setImporting(false);
          }}
        />
      ) : null}
    </div>
  );
}

function GroupDialog({
  group,
  brands,
  onClose,
}: {
  group: GroupView | null;
  brands: string[];
  onClose: () => void;
}) {
  const t = useTranslations('socialGroups');
  const qc = useQueryClient();
  const toast = useToast();
  const [f, setF] = useState({
    kind: group?.kind ?? 'facebook_group',
    name: group?.name ?? '',
    url: group?.url ?? '',
    brand: group?.brand ?? '',
    notes: group?.notes ?? '',
    enabled: group?.enabled ?? true,
    blacklisted: group?.blacklisted ?? false,
    blacklistReason: group?.blacklistReason ?? '',
    categories: group?.categories.join(', ') ?? '',
    countries: group?.countries.join(', ') ?? '',
    languages: group?.languages.join(', ') ?? '',
    audience: group?.audience ?? '',
    promotion: group?.promotion ?? 'unknown',
    rulesNote: group?.rulesNote ?? '',
    membership: group?.membership ?? 'unknown',
    permission: group?.permission ?? 'unknown',
    activity: group?.activity ?? 'unknown',
    memberCount: group?.memberCount?.toString() ?? '',
    minDays: group?.minDaysBetweenPosts?.toString() ?? '',
  });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => {
    setF((x) => ({ ...x, [k]: v }));
  };
  const save = useMutation({
    mutationFn: () => {
      const body = {
        kind: f.kind,
        name: f.name,
        url: f.url,
        brand: f.brand.trim() || null,
        notes: f.notes.trim() || null,
        enabled: f.enabled,
        blacklisted: f.blacklisted,
        blacklistReason: f.blacklistReason.trim() || null,
        categories: splitList(f.categories),
        countries: splitList(f.countries),
        languages: splitList(f.languages),
        audience: f.audience.trim() || null,
        promotion: f.promotion,
        rulesNote: f.rulesNote.trim() || null,
        membership: f.membership,
        permission: f.permission,
        activity: f.activity,
        memberCount: f.memberCount ? Number(f.memberCount) : null,
        minDaysBetweenPosts: f.minDays ? Number(f.minDays) : null,
      };
      return group
        ? api(`/social/group-library/${group.id}`, { method: 'PUT', body })
        : api('/social/group-library', { body });
    },
    onSuccess: () => {
      toast(t('saved'));
      void qc.invalidateQueries({ queryKey: GROUPS_KEY });
      void qc.invalidateQueries({ queryKey: OPTIONS_KEY });
      onClose();
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/social/group-library/${group?.id ?? ''}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: GROUPS_KEY });
      void qc.invalidateQueries({ queryKey: OPTIONS_KEY });
      onClose();
    },
  });
  const text = (k: keyof typeof f, label: string, hint?: string, max = 300) => (
    <Field label={label} hint={hint} error={fieldError(save.error, k)}>
      {(p) => (
        <Input
          {...p}
          value={String(f[k])}
          maxLength={max}
          onChange={(e) => {
            set(k, e.target.value as never);
          }}
        />
      )}
    </Field>
  );
  const pick = (k: keyof typeof f, label: string, values: readonly string[], ns: string) => (
    <Field label={label}>
      {(p) => (
        <Select
          {...p}
          value={String(f[k])}
          onChange={(e) => {
            set(k, e.target.value as never);
          }}
        >
          {values.map((v) => (
            <option key={v} value={v}>
              {t(`${ns}.${v}`)}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={group ? t('editGroup') : t('add')}
    >
      <div className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          {pick('kind', t('platform'), GROUP_KINDS, 'kind')}
          <Field label={t('company')} hint={t('companyHint')}>
            {(p) => (
              <>
                <Input
                  {...p}
                  list="group-brands"
                  value={f.brand}
                  maxLength={80}
                  onChange={(e) => {
                    set('brand', e.target.value);
                  }}
                />
                <datalist id="group-brands">
                  {brands.map((b) => (
                    <option key={b} value={b} />
                  ))}
                </datalist>
              </>
            )}
          </Field>
        </div>
        {text('name', t('name'), undefined, 160)}
        {text('url', t('url'), t('urlHint'), 1000)}
        {text('categories', t('categories'), t('listHint'))}
        <div className="grid gap-3 sm:grid-cols-2">
          {text('countries', t('countries'), t('countriesHint'))}
          {text('languages', t('languages'), t('languagesHint'))}
        </div>
        {text('audience', t('audience'))}
        <div className="grid gap-3 sm:grid-cols-2">
          {pick('promotion', t('promotionLabel'), GROUP_PROMOTION, 'promotion')}
          {pick('permission', t('permissionLabel'), GROUP_PERMISSION, 'permission')}
          {pick('membership', t('membershipLabel'), GROUP_MEMBERSHIP, 'membership')}
          {pick('activity', t('activityLabel'), GROUP_ACTIVITY, 'activity')}
          {text('memberCount', t('members'), undefined, 12)}
          {text('minDays', t('minDays'), t('minDaysHint'), 3)}
        </div>
        {text('rulesNote', t('rulesNote'), t('rulesNoteHint'), 1000)}
        {text('notes', t('notes'), undefined, 1000)}
        <div className="flex flex-wrap gap-4">
          <Check
            checked={f.enabled}
            onChange={(v) => {
              set('enabled', v);
            }}
            label={t('enabled')}
          />
          <Check
            checked={f.blacklisted}
            onChange={(v) => {
              set('blacklisted', v);
            }}
            label={t('blacklist')}
          />
        </div>
        {f.blacklisted ? text('blacklistReason', t('blacklistReason')) : null}
        <ProblemNote error={save.error ?? remove.error} />
        <div className="flex flex-wrap justify-between gap-2">
          {group ? (
            <Button
              variant="ghost"
              busy={remove.isPending}
              onClick={() => {
                if (window.confirm(t('deleteConfirm'))) remove.mutate();
              }}
            >
              <Trash2 className="size-4" aria-hidden />
              {t('delete')}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              {t('cancel')}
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
      </div>
    </Dialog>
  );
}

function ImportDialog({ brands, onClose }: { brands: string[]; onClose: () => void }) {
  const t = useTranslations('socialGroups');
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [brand, setBrand] = useState('');
  const [categories, setCategories] = useState('');
  const [categorize, setCategorize] = useState(true);
  const run = useMutation({
    mutationFn: () =>
      api<GroupBulkResult>('/social/group-library/import', {
        body: {
          text,
          brand: brand.trim() || null,
          categories: splitList(categories),
          categorize,
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: GROUPS_KEY });
      void qc.invalidateQueries({ queryKey: OPTIONS_KEY });
    },
  });
  const r = run.data;
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('import')}
      description={t('importHelp')}
    >
      <div className="flex flex-col gap-3">
        <Field label={t('addresses')} hint={t('addressesHint')}>
          {(p) => (
            <textarea
              {...p}
              rows={8}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
              }}
              className="w-full rounded-lg border border-line bg-surface p-3 text-sm"
              placeholder="https://www.facebook.com/groups/…, Group name"
            />
          )}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('company')}>
            {(p) => (
              <>
                <Input
                  {...p}
                  list="import-brands"
                  value={brand}
                  onChange={(e) => {
                    setBrand(e.target.value);
                  }}
                />
                <datalist id="import-brands">
                  {brands.map((b) => (
                    <option key={b} value={b} />
                  ))}
                </datalist>
              </>
            )}
          </Field>
          <Field label={t('categories')} hint={t('listHint')}>
            {(p) => (
              <Input
                {...p}
                value={categories}
                onChange={(e) => {
                  setCategories(e.target.value);
                }}
              />
            )}
          </Field>
        </div>
        <Check checked={categorize} onChange={setCategorize} label={t('aiCategorize')} />
        <ProblemNote error={run.error} />
        {r ? (
          <div className="flex flex-col gap-1 rounded-lg bg-surface2 p-3 text-sm">
            <p>
              {t('importResult', {
                added: r.added,
                dup: r.duplicates.length,
                bad: r.invalid.length,
                ai: r.categorized,
              })}
            </p>
            {r.aiNote ? <p className="text-warning">{r.aiNote}</p> : null}
            {r.duplicates.slice(0, 10).map((x) => (
              <p key={`${x.url}-${String(x.line)}`} className="text-xs text-muted">
                {t('dupLine', { url: x.url, name: x.existing })}
              </p>
            ))}
            {r.invalid.slice(0, 10).map((x) => (
              <p key={x.line} className="text-xs text-danger">
                {t('badLine', { line: x.line, text: x.text })}
              </p>
            ))}
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('close')}
          </Button>
          <Button
            busy={run.isPending}
            disabled={!text.trim()}
            onClick={() => {
              run.mutate();
            }}
          >
            <Upload className="size-4" aria-hidden />
            {t('importGo')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

// ───────────── Results ─────────────

function Results() {
  const t = useTranslations('socialGroups');
  const q = useQuery({
    queryKey: [...GROUPS_KEY, 'performance'],
    queryFn: () => api<GroupPerformanceView>('/social/group-library/performance'),
  });
  const v = q.data;
  const best = v
    ? [...v.hours]
        .sort((a, b) => b.leads - a.leads || b.published - a.published)
        .filter((h) => h.published > 0)
        .slice(0, 3)
    : [];
  return (
    <QueryState query={q}>
      {v ? (
        <div className="flex flex-col gap-4">
          {!v.leadAutomationOn ? (
            <Card className="text-sm text-warning">{t('needLeadAutomation')}</Card>
          ) : null}
          <p className="text-sm text-muted">{t('resultsHelp', { days: v.days })}</p>
          <Card className="flex flex-col gap-2 overflow-x-auto">
            <h2 className="font-semibold">{t('byGroup')}</h2>
            {v.groups.length === 0 ? (
              <p className="text-sm text-muted">{t('nothingYet')}</p>
            ) : (
              <table className="w-full min-w-[520px] text-sm">
                <thead className="text-muted">
                  <tr>
                    <th className="py-1 text-start font-normal">{t('name')}</th>
                    <th className="py-1 text-end font-normal">{t('dash.published')}</th>
                    <th className="py-1 text-end font-normal">{t('dash.rejected')}</th>
                    <th className="py-1 text-end font-normal">{t('leads')}</th>
                    <th className="py-1 text-end font-normal">{t('qualified')}</th>
                    <th className="py-1 text-end font-normal">{t('conversion')}</th>
                  </tr>
                </thead>
                <tbody>
                  {v.groups.map((g) => (
                    <tr key={g.destinationId || g.name} className="border-t border-line">
                      <td className="py-1.5">{g.name}</td>
                      <td className="py-1.5 text-end tabular-nums">{g.published}</td>
                      <td className="py-1.5 text-end tabular-nums">{g.rejected}</td>
                      <td className="py-1.5 text-end tabular-nums">{g.leads}</td>
                      <td className="py-1.5 text-end tabular-nums">
                        {v.qualifiedConfigured ? g.qualified : '–'}
                      </td>
                      <td className="py-1.5 text-end tabular-nums">
                        {g.conversion === null ? '–' : `${String(g.conversion)}%`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {!v.qualifiedConfigured ? (
              <p className="text-xs text-muted">{t('qualifiedNote')}</p>
            ) : null}
          </Card>
          <div className="grid gap-4 lg:grid-cols-3">
            <SmallTable
              title={t('byCategory')}
              rows={v.categories.map((c) => ({
                key: c.category,
                label: c.category,
                a: c.published,
                b: c.leads,
              }))}
            />
            <SmallTable
              title={t('byCampaign')}
              rows={v.campaigns.map((c) => ({
                key: c.scheduleId,
                label: c.name,
                a: c.published,
                b: c.leads,
              }))}
            />
            <Card className="flex flex-col gap-2">
              <h2 className="font-semibold">{t('bestTimes')}</h2>
              {best.length === 0 ? (
                <p className="text-sm text-muted">{t('nothingYet')}</p>
              ) : (
                <ul className="text-sm">
                  {best.map((h) => (
                    <li key={h.hour} className="flex justify-between py-1">
                      <span className="tabular-nums">{`${String(h.hour).padStart(2, '0')}:00`}</span>
                      <span className="text-muted">
                        {t('postsLeads', { posts: h.published, leads: h.leads })}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
      ) : null}
    </QueryState>
  );
}

function SmallTable({
  title,
  rows,
}: {
  title: string;
  rows: { key: string; label: string; a: number; b: number }[];
}) {
  const t = useTranslations('socialGroups');
  return (
    <Card className="flex flex-col gap-2">
      <h2 className="font-semibold">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">{t('nothingYet')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line text-sm">
          {rows.map((r) => (
            <li key={r.key} className="flex justify-between gap-2 py-1.5">
              <span className="min-w-0 truncate">{r.label}</span>
              <span className="shrink-0 text-muted">
                {t('postsLeads', { posts: r.a, leads: r.b })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ───────────── Limits and protection ─────────────

const LIMIT_FIELDS: (keyof GroupLimits)[] = [
  'maxPer24h',
  'maxPerCampaign',
  'maxPerBatch',
  'minIntervalMinutes',
  'batchGapMinutes',
  'minDaysPerGroup',
  'duplicateWindowDays',
];

function Limits({ options }: { options: SocialLibraryOptions }) {
  const t = useTranslations('socialGroups');
  const qc = useQueryClient();
  const toast = useToast();
  const p = options.protection;
  const [limits, setLimits] = useState<Record<keyof GroupLimits, string>>(
    () =>
      Object.fromEntries(
        LIMIT_FIELDS.map((k) => [k, p.groupLimits ? String(p.groupLimits[k]) : '']),
      ) as Record<keyof GroupLimits, string>,
  );
  const [minRelevance, setMinRelevance] = useState(String(p.minRelevance));
  const [pauseAfter, setPauseAfter] = useState(String(p.pauseAfterProblems));
  const [qualified, setQualified] = useState<string[]>(p.qualifiedStatusIds);
  const statuses = useQuery({
    queryKey: ['inbox', 'client-statuses'],
    queryFn: () => api<ClientStatusView[]>('/inbox/client-statuses'),
  });
  const save = useMutation({
    mutationFn: () => {
      const filled = LIMIT_FIELDS.some((k) => limits[k].trim());
      const body: SocialProtectionSettings = {
        groupLimits: filled
          ? (Object.fromEntries(LIMIT_FIELDS.map((k) => [k, Number(limits[k])])) as GroupLimits)
          : null,
        minRelevance: Number(minRelevance),
        pauseAfterProblems: Number(pauseAfter),
        qualifiedStatusIds: qualified,
      };
      return api('/social/group-library/settings', { method: 'PUT', body });
    },
    onSuccess: () => {
      toast(t('saved'));
      void qc.invalidateQueries({ queryKey: ['social'] });
    },
  });
  if (!options.can.manage) return <p className="text-sm text-muted">{t('managersOnly')}</p>;
  return (
    <Card className="flex flex-col gap-4">
      <div>
        <h2 className="font-semibold">{t('limitsTitle')}</h2>
        <p className="text-sm text-muted">{t('limitsHelp')}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {LIMIT_FIELDS.map((k) => (
          <Field
            key={k}
            label={t(`limit.${k}`)}
            hint={t(`limitHint.${k}`)}
            error={fieldError(save.error, `groupLimits.${k}`)}
          >
            {(pp) => (
              <Input
                {...pp}
                type="number"
                min={1}
                value={limits[k]}
                onChange={(e) => {
                  setLimits((l) => ({ ...l, [k]: e.target.value }));
                }}
              />
            )}
          </Field>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('minRelevance')} hint={t('minRelevanceHint')}>
          {(pp) => (
            <Input
              {...pp}
              type="number"
              min={0}
              max={100}
              value={minRelevance}
              onChange={(e) => {
                setMinRelevance(e.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('pauseAfter')} hint={t('pauseAfterHint')}>
          {(pp) => (
            <Input
              {...pp}
              type="number"
              min={1}
              max={100}
              value={pauseAfter}
              onChange={(e) => {
                setPauseAfter(e.target.value);
              }}
            />
          )}
        </Field>
      </div>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-sm font-medium">{t('qualifiedStatuses')}</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {(statuses.data ?? []).map((s) => (
            <Check
              key={s.id}
              checked={qualified.includes(s.id)}
              onChange={(on) => {
                setQualified((q) => (on ? [...q, s.id] : q.filter((x) => x !== s.id)));
              }}
              label={s.name}
            />
          ))}
        </div>
        {statuses.data?.length === 0 ? (
          <p className="text-xs text-muted">{t('noStatuses')}</p>
        ) : null}
      </fieldset>
      <p className="rounded-lg bg-surface2 p-3 text-xs text-muted">
        <Ban className="me-1 inline size-4" aria-hidden />
        {t('safetyNote')}
      </p>
      <ProblemNote error={save.error} />
      <div className="flex justify-end">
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
