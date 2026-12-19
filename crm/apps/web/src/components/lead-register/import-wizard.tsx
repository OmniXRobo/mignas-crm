'use client';

import {
  type ColumnMapping,
  type DuplicateAction,
  type ImportPreview,
  type ImportSummary,
  normalizeKey,
  type PreviewRow,
  REGISTER_COLUMNS,
  type RegisterColumn,
  type UploadedImport,
} from '@flydesk/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Download, FileSpreadsheet, TriangleAlert, Upload } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { api, upload } from '@/lib/api';
import { useDates } from '@/lib/format';
import { Page } from '../staff-shell';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { QueryState } from '../ui/query-state';
import { Check, TabBar } from '../ui/tabs';
import { TEMPLATE_URL, useAed, useRegisterOptions } from './common';

type View = 'all' | 'ready' | 'duplicate' | 'invalid';

/**
 * Import Leads (ADR 0067): 1 the file, 2 the consultant, 3 the columns, 4 the check (duplicates,
 * errors, unknown statuses), 5 import and the summary.
 */
export function ImportLeadsPage() {
  const t = useTranslations('leadRegister');
  const options = useRegisterOptions();
  const qc = useQueryClient();
  const [file, setFile] = useState<UploadedImport | null>(null);
  const [progress, setProgress] = useState(0);
  const [consultantId, setConsultantId] = useState('');
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [countryCode, setCountryCode] = useState<string | null>(null);
  const [statusMap, setStatusMap] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [actions, setActions] = useState<Record<string, DuplicateAction>>({});
  const [replaceStatus, setReplaceStatus] = useState(false);
  const [summary, setSummary] = useState<ImportSummary | null>(null);

  const cc = countryCode ?? options.data?.countryCode ?? '';
  const settings = () => ({
    consultantId,
    mapping,
    countryCode: cc.trim() || null,
    statusMap,
  });

  const send = useMutation({
    mutationFn: (f: File) => {
      const form = new FormData();
      form.append('file', f);
      setProgress(0);
      return upload<UploadedImport>('/lead-register/imports', form, setProgress);
    },
    onSuccess: (u) => {
      setFile(u);
      setMapping(u.mapping);
      setPreview(null);
      setSummary(null);
      setStatusMap({});
      setActions({});
    },
  });
  const check = useMutation({
    mutationFn: () =>
      api<ImportPreview>(`/lead-register/imports/${file?.id ?? ''}/preview`, { body: settings() }),
    onSuccess: (p) => {
      setPreview(p);
    },
  });
  const commit = useMutation({
    mutationFn: () =>
      api<ImportSummary>(`/lead-register/imports/${file?.id ?? ''}/commit`, {
        body: { ...settings(), actions, replaceStatus },
      }),
    onSuccess: (s) => {
      setSummary(s);
      void qc.invalidateQueries({ queryKey: ['lead-register'] });
      void qc.invalidateQueries({ queryKey: ['workspace'] });
    },
  });
  const reset = () => {
    setFile(null);
    setPreview(null);
    setSummary(null);
    setMapping(null);
    send.reset();
    check.reset();
    commit.reset();
  };
  const unmapped = (preview?.unknownStatuses ?? []).filter((s) => !statusMap[normalizeKey(s)]);
  const willImport = preview
    ? preview.counts.ready +
      preview.rows.filter(
        (r) =>
          r.state === 'duplicate' &&
          !r.existing?.inFile &&
          (actions[String(r.row)] ?? 'skip') !== 'skip',
      ).length
    : 0;
  const consultant = options.data?.consultants.find((c) => c.id === consultantId);

  return (
    <Page title={t('importTitle')} permission="lead.import">
      <p className="-mt-3 text-sm text-muted">{t('importHelp')}</p>
      <QueryState query={options}>
        {summary ? (
          <SummaryCard summary={summary} onAgain={reset} />
        ) : (
          <div className="flex flex-col gap-4">
            <Step n={1} title={t('step1')}>
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-fg">
                  <Upload className="size-4" aria-hidden />
                  {file ? t('chooseOther') : t('chooseFile')}
                  <input
                    type="file"
                    className="sr-only"
                    accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) send.mutate(f);
                      e.target.value = '';
                    }}
                  />
                </label>
                <a
                  href={TEMPLATE_URL}
                  className="inline-flex items-center gap-1.5 text-sm text-primary"
                >
                  <FileSpreadsheet className="size-4" aria-hidden />
                  {t('downloadTemplate')}
                </a>
              </div>
              {send.isPending ? (
                <p className="text-sm text-muted">
                  {t('uploading', { n: Math.round(progress * 100) })}
                </p>
              ) : null}
              {send.error ? <ProblemNote error={send.error} /> : null}
              {file ? (
                <div className="flex flex-col gap-1 text-sm">
                  <p>
                    <span className="font-medium" dir="auto">
                      {file.fileName}
                    </span>{' '}
                    · {t('rowsFound', { n: file.rows })}
                  </p>
                  {file.importedBefore ? (
                    <p className="flex items-start gap-1.5 text-warning">
                      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                      {t('importedBefore', {
                        by: file.importedBefore.by ?? '—',
                        consultant: file.importedBefore.consultant ?? '—',
                      })}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </Step>

            {file && mapping ? (
              <>
                <Step n={2} title={t('step2')}>
                  <Field label={t('whichConsultant')}>
                    {(p) => (
                      <Select
                        {...p}
                        value={consultantId}
                        onChange={(e) => {
                          setConsultantId(e.target.value);
                          setPreview(null);
                        }}
                      >
                        <option value="">{t('chooseConsultant')}</option>
                        {options.data?.consultants.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.department ? `${c.name} · ${c.department}` : c.name}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                  <p className="text-xs text-muted">{t('consultantNote')}</p>
                </Step>

                <Step n={3} title={t('step3')}>
                  <div className="grid gap-3 sm:grid-cols-3">
                    {REGISTER_COLUMNS.map((col) => (
                      <ColumnPick
                        key={col}
                        col={col}
                        headings={file.headings}
                        value={mapping[col]}
                        onChange={(v) => {
                          setMapping({ ...mapping, [col]: v });
                          setPreview(null);
                        }}
                      />
                    ))}
                    <Field label={t('countryCode')} hint={t('countryCodeHint')}>
                      {(p) => (
                        <Input
                          {...p}
                          dir="ltr"
                          inputMode="numeric"
                          value={cc}
                          onChange={(e) => {
                            setCountryCode(e.target.value.replace(/\D/g, '').slice(0, 4));
                            setPreview(null);
                          }}
                        />
                      )}
                    </Field>
                  </div>
                  <Sample file={file} />
                  <Button
                    className="self-start"
                    disabled={!consultantId}
                    busy={check.isPending}
                    onClick={() => {
                      check.mutate();
                    }}
                  >
                    {t('checkLeads')}
                  </Button>
                  {check.error ? <ProblemNote error={check.error} /> : null}
                </Step>
              </>
            ) : null}

            {preview ? (
              <Step n={4} title={t('step4')}>
                <div className="flex flex-wrap gap-2 text-sm">
                  <Badge>{t('countTotal', { n: preview.counts.total })}</Badge>
                  <Badge tone="success">{t('countReady', { n: preview.counts.ready })}</Badge>
                  <Badge tone="warning">
                    {t('countDuplicate', { n: preview.counts.duplicate })}
                  </Badge>
                  <Badge tone="danger">{t('countInvalid', { n: preview.counts.invalid })}</Badge>
                </div>
                {preview.unknownStatuses.length ? (
                  <Card className="flex flex-col gap-2 border-warning">
                    <p className="text-sm font-medium">{t('unknownStatuses')}</p>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {preview.unknownStatuses.map((s) => (
                        <Field key={s} label={`“${s}”`}>
                          {(p) => (
                            <Select
                              {...p}
                              value={statusMap[normalizeKey(s)] ?? ''}
                              onChange={(e) => {
                                setStatusMap({ ...statusMap, [normalizeKey(s)]: e.target.value });
                              }}
                            >
                              <option value="">{t('chooseStatus')}</option>
                              {options.data?.statuses.map((st) => (
                                <option key={st.id} value={st.id}>
                                  {st.name}
                                </option>
                              ))}
                            </Select>
                          )}
                        </Field>
                      ))}
                    </div>
                  </Card>
                ) : null}
                <PreviewRows preview={preview} actions={actions} setActions={setActions} />
                {Object.values(actions).includes('update') ? (
                  <Check
                    label={t('replaceStatus')}
                    checked={replaceStatus}
                    onChange={setReplaceStatus}
                  />
                ) : null}
              </Step>
            ) : null}

            {preview ? (
              <Step n={5} title={t('step5')}>
                <p className="text-sm">
                  {t('confirmText', { n: willImport, consultant: consultant?.name ?? '' })}
                </p>
                {unmapped.length ? (
                  <p className="text-sm text-warning">{t('mapStatusesFirst')}</p>
                ) : null}
                <Button
                  className="self-start"
                  disabled={unmapped.length > 0 || willImport === 0}
                  busy={commit.isPending}
                  onClick={() => {
                    commit.mutate();
                  }}
                >
                  {t('importNow', { n: willImport })}
                </Button>
                {commit.isPending ? <p className="text-sm text-muted">{t('importing')}</p> : null}
                {commit.error ? <ProblemNote error={commit.error} /> : null}
              </Step>
            ) : null}
          </div>
        )}
      </QueryState>
    </Page>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <span className="inline-flex size-6 items-center justify-center rounded-full bg-primary text-xs text-primary-fg">
          {n}
        </span>
        {title}
      </h2>
      {children}
    </Card>
  );
}

function ColumnPick({
  col,
  headings,
  value,
  onChange,
}: {
  col: RegisterColumn;
  headings: string[];
  value: number | null;
  onChange: (v: number | null) => void;
}) {
  const t = useTranslations('leadRegister');
  return (
    <Field label={t(`col.${col}`)}>
      {(p) => (
        <Select
          {...p}
          value={value === null ? '' : String(value)}
          aria-invalid={value === null && (col === 'mobile' || col === 'name') ? true : undefined}
          onChange={(e) => {
            onChange(e.target.value === '' ? null : Number(e.target.value));
          }}
        >
          <option value="">{t('notInFile')}</option>
          {headings.map((h, i) => (
            <option key={i} value={i}>
              {h || t('columnN', { n: i + 1 })}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

function Sample({ file }: { file: UploadedImport }) {
  const t = useTranslations('leadRegister');
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted">{t('sampleRows')}</summary>
      <div className="mt-2 overflow-x-auto">
        <table className="min-w-full text-xs">
          <thead>
            <tr>
              {file.headings.map((h, i) => (
                <th key={i} className="border-b border-line px-2 py-1 text-start font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {file.sample.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) => (
                  <td key={j} className="border-b border-line px-2 py-1" dir="auto">
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function PreviewRows({
  preview,
  actions,
  setActions,
}: {
  preview: ImportPreview;
  actions: Record<string, DuplicateAction>;
  setActions: (a: Record<string, DuplicateAction>) => void;
}) {
  const t = useTranslations('leadRegister');
  const [view, setView] = useState<View>(preview.counts.duplicate ? 'duplicate' : 'all');
  const [limit, setLimit] = useState(100);
  const rows = useMemo(
    () => preview.rows.filter((r) => view === 'all' || r.state === view),
    [preview, view],
  );
  const crmDupes = preview.rows.filter((r) => r.state === 'duplicate' && !r.existing?.inFile);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <TabBar
          label={t('step4')}
          value={view}
          onChange={setView}
          tabs={(['all', 'ready', 'duplicate', 'invalid'] as const).map((k) => ({
            key: k,
            label: t(`view.${k}`),
          }))}
        />
        {crmDupes.length ? (
          <Select
            aria-label={t('allDuplicates')}
            className="h-8 w-auto"
            value=""
            onChange={(e) => {
              const a = e.target.value;
              if (!a) return;
              setActions(
                Object.fromEntries(crmDupes.map((r) => [String(r.row), a as DuplicateAction])),
              );
            }}
          >
            <option value="">{t('allDuplicates')}</option>
            <option value="skip">{t('action.skip')}</option>
            <option value="update">{t('action.update')}</option>
            <option value="separate">{t('action.separate')}</option>
          </Select>
        ) : null}
      </div>
      <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
        {rows.slice(0, limit).map((r) => (
          <PreviewItem
            key={r.row}
            row={r}
            action={actions[String(r.row)] ?? 'skip'}
            onAction={(a) => {
              setActions({ ...actions, [String(r.row)]: a });
            }}
          />
        ))}
      </ul>
      {rows.length > limit ? (
        <Button
          variant="secondary"
          size="sm"
          className="self-center"
          onClick={() => {
            setLimit((l) => l + 200);
          }}
        >
          {t('showMore', { n: rows.length - limit })}
        </Button>
      ) : null}
    </div>
  );
}

function PreviewItem({
  row: r,
  action,
  onAction,
}: {
  row: PreviewRow;
  action: DuplicateAction;
  onAction: (a: DuplicateAction) => void;
}) {
  const t = useTranslations('leadRegister');
  const aed = useAed();
  const tone = r.state === 'ready' ? 'success' : r.state === 'duplicate' ? 'warning' : 'danger';
  return (
    <li className="flex flex-col gap-1 p-3 text-sm sm:flex-row sm:items-start sm:gap-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted">{t('rowN', { n: r.row })}</span>
          <span className="font-medium" dir="auto">
            {r.name ?? '—'}
          </span>
          <Badge tone={tone}>{t(`view.${r.state}`)}</Badge>
          {r.status ? <Badge>{r.status}</Badge> : null}
        </div>
        <p className="text-muted">
          {[r.mobile, r.email, r.leadDate, r.interest, r.budget !== null ? aed(r.budget) : null]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {r.errors.length ? <p className="text-danger">{r.errors.join(' ')}</p> : null}
        {r.existing ? (
          <p className="text-warning">
            {r.existing.inFile
              ? t('sameAsRow', { n: r.existing.inFile })
              : t('alreadyWith', {
                  name: r.existing.contactName,
                  consultant: r.existing.consultant ?? t('nobody'),
                  on: t(`on.${r.existing.on}`),
                })}
            {r.existing.status ? ` · ${r.existing.status}` : ''}
          </p>
        ) : null}
      </div>
      {r.state === 'duplicate' && !r.existing?.inFile ? (
        <Select
          aria-label={t('duplicateAction')}
          className="h-8 w-auto"
          value={action}
          onChange={(e) => {
            onAction(e.target.value as DuplicateAction);
          }}
        >
          <option value="skip">{t('action.skip')}</option>
          <option value="update">{t('action.update')}</option>
          <option value="separate">{t('action.separate')}</option>
        </Select>
      ) : null}
    </li>
  );
}

function SummaryCard({ summary: s, onAgain }: { summary: ImportSummary; onAgain: () => void }) {
  const t = useTranslations('leadRegister');
  const d = useDates();
  const stat = (k: string, n: number) => (
    <div className="rounded-lg bg-surface2 p-3">
      <p className="text-xs text-muted">{t(`sum.${k}`)}</p>
      <p className="text-xl font-semibold">{n}</p>
    </div>
  );
  return (
    <Card className="flex flex-col gap-4">
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <CheckCircle2 className="size-5 text-success" aria-hidden />
        {t('doneTitle')}
      </h2>
      <p className="text-sm text-muted">
        {t('doneText', { file: s.fileName, consultant: s.consultant ?? '—', at: d.dateTime(s.at) })}
      </p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {stat('total', s.total)}
        {stat('imported', s.imported + s.separate)}
        {stat('updated', s.updated)}
        {stat('duplicates', s.duplicates)}
        {stat('skipped', s.skipped)}
        {stat('failed', s.failed)}
      </div>
      <div className="flex flex-wrap gap-2">
        {s.failed ? (
          <a
            href={`/api/v1/lead-register/imports/${s.id}/failed`}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-line bg-surface2 px-4 text-sm font-medium"
          >
            <Download className="size-4" aria-hidden />
            {t('downloadFailed')}
          </a>
        ) : null}
        <Link
          href={`/leads?tab=register&import=${s.id}`}
          className="inline-flex h-10 items-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-fg"
        >
          {t('seeImported')}
        </Link>
        <Button variant="secondary" onClick={onAgain}>
          {t('importAnother')}
        </Button>
      </div>
    </Card>
  );
}
