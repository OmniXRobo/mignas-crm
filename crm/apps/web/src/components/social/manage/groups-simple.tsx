'use client';

import {
  type GroupBulkResult,
  type GroupKind,
  type GroupView,
  type SocialLibraryOptions,
  extractGroupLinks,
  groupNameKey,
  groupSearchUrl,
  groupUrlKey,
  identityGroupKind,
  isNameOnlyGroupUrl,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, ExternalLink, FileJson, RefreshCw, Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { isZip, readZipTexts } from '@/lib/zip';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Card } from '../../ui/card';
import { Dialog } from '../../ui/dialog';
import { Field, Input, Select } from '../../ui/field';
import { ProblemNote } from '../../ui/problem';
import { QueryState } from '../../ui/query-state';
import { OPTIONS_KEY } from './common';
import { useGroupIdentities } from './group-library';

export const GROUPS_KEY = ['social', 'group-library'] as const;

/** Every imported Facebook and LinkedIn group, newest list first. */
export function useAllGroups() {
  return useQuery({
    queryKey: [...GROUPS_KEY, 'all'],
    queryFn: () => api<GroupView[]>('/social/group-library?status=all'),
  });
}

/** Files inside a platform export that can name groups (everything else is skipped). */
const EXPORT_FILE = /\.(json|html?|csv|txt)$/i;
const GROUP_PATH = /group/i;
const MAX_FILE = 20 * 1024 * 1024;

interface Preview {
  files: { name: string; found: number; names: number; problem: string | null }[];
  /** Groups with an address (from the file or its id). */
  linked: { url: string; name: string | null }[];
  /** Groups named in the file without an address. */
  named: string[];
}

/**
 * Groups (ADR 0061): the groups the business's accounts already joined, imported from the
 * platforms' own data exports. Facebook and LinkedIn have no official API that lists joined
 * groups, so "Fetch Groups" explains where the export is and opens the import; nothing is ever
 * joined or created, and importing again never removes a group.
 */
export function GroupsCard({ options }: { options: SocialLibraryOptions }) {
  const t = useTranslations('socialSimple');
  const qc = useQueryClient();
  const groups = useAllGroups();
  const [q, setQ] = useState('');
  const [dialog, setDialog] = useState<'fetch' | 'import' | 'refresh' | null>(null);
  const manage = options.can.manage;
  const bulk = useMutation({
    mutationFn: (body: { ids: string[]; action: 'enable' | 'disable' | 'delete' }) =>
      api<{ changed: number }>('/social/group-library/bulk', { body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: GROUPS_KEY });
      void qc.invalidateQueries({ queryKey: OPTIONS_KEY });
    },
  });
  const list = (groups.data ?? []).filter(
    (g) => !q.trim() || g.name.toLowerCase().includes(q.trim().toLowerCase()),
  );
  const nameOnly = (groups.data ?? []).filter((g) => isNameOnlyGroupUrl(g.url)).length;
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">{t('groups.title')}</h2>
          <p className="text-sm text-muted">{t('groups.help')}</p>
        </div>
        {manage ? (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setDialog('fetch');
              }}
            >
              <Download className="size-4" aria-hidden />
              {t('groups.fetch')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setDialog('import');
              }}
            >
              <FileJson className="size-4" aria-hidden />
              {t('groups.import')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setDialog('refresh');
              }}
            >
              <RefreshCw className="size-4" aria-hidden />
              {t('groups.refresh')}
            </Button>
          </div>
        ) : null}
      </div>
      <QueryState query={groups}>
        {groups.data ? (
          groups.data.length === 0 ? (
            <p className="text-sm text-muted">{t('groups.none')}</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <span>{t('groups.count', { n: groups.data.length })}</span>
                {nameOnly ? (
                  <span className="text-muted">{t('groups.nameOnlyCount', { n: nameOnly })}</span>
                ) : null}
                <label className="relative ms-auto w-full sm:w-64">
                  <span className="sr-only">{t('groups.search')}</span>
                  <Search
                    className="pointer-events-none absolute start-3 top-3 size-4 text-muted"
                    aria-hidden
                  />
                  <Input
                    className="ps-9"
                    value={q}
                    placeholder={t('groups.search')}
                    onChange={(e) => {
                      setQ(e.target.value);
                    }}
                  />
                </label>
              </div>
              <ul className="flex max-h-96 flex-col divide-y divide-line overflow-y-auto">
                {list.slice(0, 300).map((g) => (
                  <li key={g.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                    <span className="min-w-0 flex-1 truncate" dir="auto" title={g.name}>
                      {g.name}
                    </span>
                    <Badge tone="neutral">
                      {g.kind === 'linkedin_group' ? 'LinkedIn' : 'Facebook'}
                    </Badge>
                    {isNameOnlyGroupUrl(g.url) ? (
                      <Badge tone="warning">{t('groups.nameOnly')}</Badge>
                    ) : null}
                    {!g.enabled ? <Badge tone="neutral">{t('groups.off')}</Badge> : null}
                    {g.held ? <Badge tone="danger">{t('groups.paused')}</Badge> : null}
                    <a
                      href={g.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-primary hover:underline"
                    >
                      <ExternalLink className="size-4" aria-hidden />
                      {isNameOnlyGroupUrl(g.url) ? t('groups.find') : t('groups.open')}
                    </a>
                    {manage ? (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          busy={bulk.isPending && bulk.variables.ids[0] === g.id}
                          onClick={() => {
                            bulk.mutate({ ids: [g.id], action: g.enabled ? 'disable' : 'enable' });
                          }}
                        >
                          {g.enabled ? t('groups.turnOff') : t('groups.turnOn')}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            if (window.confirm(t('groups.removeConfirm', { name: g.name })))
                              bulk.mutate({ ids: [g.id], action: 'delete' });
                          }}
                        >
                          {t('groups.remove')}
                        </Button>
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
              {list.length > 300 ? (
                <p className="text-xs text-muted">{t('groups.more', { n: list.length - 300 })}</p>
              ) : null}
              <ProblemNote error={bulk.error} />
            </>
          )
        ) : null}
      </QueryState>
      {dialog === 'fetch' ? (
        <FetchDialog
          onClose={() => {
            setDialog(null);
          }}
          onImport={() => {
            setDialog('import');
          }}
        />
      ) : null}
      {dialog === 'import' || dialog === 'refresh' ? (
        <ImportGroupsDialog
          existing={groups.data ?? []}
          refresh={dialog === 'refresh'}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
    </Card>
  );
}

/** Where the platforms list joined groups: the account owner's own data export. */
function FetchDialog({ onClose, onImport }: { onClose: () => void; onImport: () => void }) {
  const t = useTranslations('socialSimple');
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('groups.fetchTitle')}
      description={t('groups.fetchHelp')}
    >
      <div className="flex flex-col gap-3 text-sm">
        <ol className="flex list-decimal flex-col gap-2 ps-5">
          <li>
            {t('groups.fetchFacebook')}{' '}
            <a
              className="text-primary hover:underline"
              href="https://accountscenter.facebook.com/info_and_permissions/dyi/"
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('groups.openFacebook')}
            </a>
          </li>
          <li>
            {t('groups.fetchLinkedin')}{' '}
            <a
              className="text-primary hover:underline"
              href="https://www.linkedin.com/mypreferences/d/download-my-data"
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('groups.openLinkedin')}
            </a>
          </li>
          <li>{t('groups.fetchThen')}</li>
        </ol>
        <p className="text-xs text-muted">{t('groups.fetchWhy')}</p>
        <div className="flex justify-end">
          <Button onClick={onImport}>
            <FileJson className="size-4" aria-hidden />
            {t('groups.import')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** The texts to read from one chosen file: itself, or the group files inside a ZIP export. */
async function textsOf(file: File): Promise<{ name: string; text: string }[]> {
  if (await isZip(file))
    return readZipTexts(file, (p) => EXPORT_FILE.test(p) && GROUP_PATH.test(p), MAX_FILE);
  if (file.size > MAX_FILE) throw new Error('too_big');
  return [{ name: file.name, text: await file.text() }];
}

/**
 * Import JSON File / Refresh Groups: read the chosen files in the browser (a whole ZIP export,
 * any JSON, HTML, CSV or text, nested or not), show what was found and what is new, then save.
 * Groups named without an address are kept by name with a search link, and get their real
 * address when a later file has it. Groups already saved are never removed or duplicated.
 */
function ImportGroupsDialog({
  existing,
  refresh,
  onClose,
}: {
  existing: GroupView[];
  refresh: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('socialSimple');
  const qc = useQueryClient();
  const identities = useGroupIdentities();
  const [identityId, setIdentityId] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const identity = (identities.data ?? []).find((i) => i.id === identityId);
  const [platform, setPlatform] = useState<GroupKind>('facebook_group');
  const kind: GroupKind = identity ? identityGroupKind(identity.kind) : platform;

  const known = useMemo(() => {
    const urls = new Set<string>();
    const names = new Map<string, GroupView>();
    for (const g of existing) {
      const k = groupUrlKey(g.url);
      if (k) urls.add(k.key);
      names.set(`${g.kind}|${groupNameKey(g.name)}`, g);
    }
    return { urls, names };
  }, [existing]);

  const read = (list: File[]) => {
    setReadError(null);
    setReading(true);
    void (async () => {
      const files: Preview['files'] = [];
      const linked = new Map<string, { url: string; name: string | null }>();
      const named = new Map<string, string>();
      for (const f of list) {
        let texts: { name: string; text: string }[];
        try {
          texts = await textsOf(f);
        } catch (e) {
          files.push({
            name: f.name,
            found: 0,
            names: 0,
            problem:
              e instanceof Error && e.message === 'too_big'
                ? t('groups.problem.tooBig')
                : t('groups.problem.zip'),
          });
          continue;
        }
        if (!texts.length)
          files.push({ name: f.name, found: 0, names: 0, problem: t('groups.problem.zipEmpty') });
        for (const x of texts) {
          const r = extractGroupLinks(x.text, { fileName: x.name });
          for (const g of r.found) {
            const k = groupUrlKey(g.url);
            if (k && !linked.has(k.key)) linked.set(k.key, g);
          }
          for (const n of r.withoutAddress)
            if (!named.has(groupNameKey(n))) named.set(groupNameKey(n), n);
          // Inside a ZIP, files without groups are simply skipped; a chosen file says why.
          if (texts.length > 1 && !r.found.length && !r.withoutAddress.length) continue;
          files.push({
            name: x.name,
            found: r.found.length,
            names: r.withoutAddress.length,
            problem:
              r.problem === 'invalid_json'
                ? t('groups.problem.invalidJson', { detail: r.detail ?? '' })
                : r.problem === 'no_groups'
                  ? t('groups.problem.noGroups')
                  : null,
          });
        }
      }
      const linkedNames = new Set(
        [...linked.values()].flatMap((g) => (g.name ? [groupNameKey(g.name)] : [])),
      );
      setPreview({
        files,
        linked: [...linked.values()],
        named: [...named].filter(([k]) => !linkedNames.has(k)).map(([, n]) => n),
      });
      setReading(false);
    })();
  };

  /** Each group in the preview: new, already saved, or saved by name and now given its address. */
  const rows = useMemo(() => {
    if (!preview) return [];
    const out: { name: string; url: string; state: 'new' | 'saved' | 'upgrade' }[] = [];
    for (const g of preview.linked) {
      const k = groupUrlKey(g.url);
      if (!k) continue;
      const byName = g.name ? known.names.get(`${k.kind}|${groupNameKey(g.name)}`) : undefined;
      const state = known.urls.has(k.key)
        ? 'saved'
        : byName && isNameOnlyGroupUrl(byName.url)
          ? 'upgrade'
          : byName
            ? 'saved'
            : 'new';
      out.push({ name: g.name ?? k.url, url: k.url, state });
    }
    for (const n of preview.named) {
      const saved = known.names.has(`${kind}|${groupNameKey(n)}`);
      out.push({ name: n, url: groupSearchUrl(kind, n), state: saved ? 'saved' : 'new' });
    }
    return out;
  }, [preview, known, kind]);

  const save = useMutation({
    mutationFn: () =>
      api<GroupBulkResult>('/social/group-library/import', {
        body: {
          text: rows.map((r) => `${r.url}, ${r.name.replace(/[\r\n]+/g, ' ')}`).join('\n'),
          identityId: identityId || null,
          brand: null,
          categories: [],
          categorize: false,
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: GROUPS_KEY });
      void qc.invalidateQueries({ queryKey: OPTIONS_KEY });
    },
  });
  const counts = {
    new: rows.filter((r) => r.state === 'new').length,
    upgrade: rows.filter((r) => r.state === 'upgrade').length,
    saved: rows.filter((r) => r.state === 'saved').length,
  };
  const done = save.data;
  return (
    <Dialog
      open
      wide
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={refresh ? t('groups.refreshTitle') : t('groups.importTitle')}
      description={refresh ? t('groups.refreshHelp') : t('groups.importHelp')}
    >
      <div className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('groups.account')} hint={t('groups.accountHint')}>
            {(p) => (
              <Select
                {...p}
                value={identityId}
                onChange={(e) => {
                  setIdentityId(e.target.value);
                }}
              >
                <option value="">{t('groups.noAccount')}</option>
                {(identities.data ?? []).map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {identity ? null : (
            <Field label={t('groups.platform')} hint={t('groups.platformHint')}>
              {(p) => (
                <Select
                  {...p}
                  value={platform}
                  onChange={(e) => {
                    setPlatform(e.target.value as GroupKind);
                  }}
                >
                  <option value="facebook_group">Facebook</option>
                  <option value="linkedin_group">LinkedIn</option>
                </Select>
              )}
            </Field>
          )}
        </div>
        <Field label={t('groups.file')} hint={t('groups.fileHint')}>
          {(p) => (
            <input
              {...p}
              type="file"
              multiple
              accept=".zip,.json,.html,.htm,.csv,.txt,application/zip,application/json,text/html,text/csv,text/plain"
              className="text-sm file:me-3 file:rounded-lg file:border file:border-line file:bg-surface2 file:px-3 file:py-1.5"
              onChange={(e) => {
                const list = [...(e.target.files ?? [])];
                if (list.length) read(list);
                e.target.value = '';
              }}
            />
          )}
        </Field>
        {reading ? <p className="text-sm text-muted">{t('groups.reading')}</p> : null}
        {readError ? <p className="text-sm text-danger">{readError}</p> : null}
        {preview ? (
          <div className="flex flex-col gap-2 rounded-lg bg-surface2 p-3 text-sm">
            <ul className="flex flex-col gap-1 text-xs">
              {preview.files.map((f, i) => (
                <li key={`${f.name}-${String(i)}`} className={f.problem ? 'text-danger' : ''}>
                  <span className="font-medium">{f.name}</span>:{' '}
                  {f.problem ?? t('groups.fileRead', { found: f.found, names: f.names })}
                </li>
              ))}
            </ul>
            {rows.length ? (
              <>
                <p>
                  {t('groups.previewCounts', {
                    total: rows.length,
                    new: counts.new,
                    upgrade: counts.upgrade,
                    saved: counts.saved,
                  })}
                </p>
                {preview.named.length ? (
                  <p className="text-xs text-muted">
                    {t('groups.namedNote', { n: preview.named.length })}
                  </p>
                ) : null}
                <ul className="flex max-h-72 flex-col divide-y divide-line overflow-y-auto rounded-lg border border-line bg-surface">
                  {rows.slice(0, 500).map((r) => (
                    <li key={r.url} className="flex items-center gap-2 px-2 py-1.5 text-xs">
                      <span className="min-w-0 flex-1 truncate" dir="auto" title={r.name}>
                        {r.name}
                      </span>
                      {isNameOnlyGroupUrl(r.url) ? (
                        <Badge tone="warning">{t('groups.nameOnly')}</Badge>
                      ) : null}
                      <Badge
                        tone={
                          r.state === 'new'
                            ? 'success'
                            : r.state === 'upgrade'
                              ? 'primary'
                              : 'neutral'
                        }
                      >
                        {t(`groups.state.${r.state}`)}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        ) : null}
        {done ? (
          <p role="status" className="rounded-lg border border-line p-3 text-sm text-success">
            {t('groups.saved', {
              added: done.added,
              updated: done.updated,
              linked: done.linked,
              duplicates: done.duplicates.length,
            })}
            {done.invalid.length
              ? ` ${t('groups.invalid', { n: done.invalid.length, first: done.invalid[0]?.reason ?? '' })}`
              : ''}
          </p>
        ) : null}
        <ProblemNote error={save.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {done ? t('groups.close') : t('groups.cancel')}
          </Button>
          {done ? null : (
            <Button
              disabled={
                !rows.length || counts.new + counts.upgrade + (identityId ? counts.saved : 0) === 0
              }
              busy={save.isPending}
              onClick={() => {
                setReadError(null);
                save.mutate();
              }}
            >
              {t('groups.save', { n: counts.new + counts.upgrade })}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
