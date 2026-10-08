'use client';

import {
  CANDIDATE_FILE_MAX_BYTES,
  CANDIDATE_FILE_TYPES,
  type CandidateDetail,
  type CandidateFileKind,
} from '@flydesk/shared';
import { useMutation } from '@tanstack/react-query';
import { Download, FileText, Trash2, Upload } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { api, ApiError, upload } from '@/lib/api';
import { useDates } from '@/lib/format';
import { formatSize } from '../inbox/files';
import { useToast } from '../toast';
import { Card } from '../ui/card';
import { Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { useRefreshRecruitment } from './shared';

const ACCEPT = [
  ...Object.keys(CANDIDATE_FILE_TYPES),
  ...Object.values(CANDIDATE_FILE_TYPES).map((e) => `.${e}`),
  '.jpeg',
].join(',');

/** The candidate's CV and other documents (ADR 0022): upload, download, remove. */
export function CandidateDocuments({ c }: { c: CandidateDetail }) {
  const t = useTranslations('recruitment');
  const locale = useLocale();
  const dates = useDates();
  const refresh = useRefreshRecruitment();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<CandidateFileKind>('cv');
  const [progress, setProgress] = useState<number | null>(null);
  const [tooBig, setTooBig] = useState(false);

  const add = useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.set('kind', kind);
      form.set('file', file);
      setProgress(0);
      return upload<{ id: string }>(`/recruitment/candidates/${c.id}/files`, form, setProgress);
    },
    onSettled: () => {
      setProgress(null);
      if (input.current) input.current.value = '';
    },
    onSuccess: async () => {
      await refresh();
      toast(t('fileAdded'));
    },
  });
  // A refused file says why (wrong type, virus found) rather than "the request is not valid".
  const fileError = add.error instanceof ApiError ? add.error.fieldErrors().file : undefined;
  const remove = useMutation({
    mutationFn: (id: string) => api(`/recruitment/files/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await refresh();
      toast(t('fileRemoved'));
    },
    onError: (e) => {
      toast(e.message, 'danger');
    },
  });

  return (
    <Card className="flex h-fit flex-col gap-3">
      <h2 id="docs-h" className="font-semibold">
        {t('documents')}
      </h2>
      {c.files.length === 0 ? (
        <p className="text-sm text-muted">{t('noDocuments')}</p>
      ) : (
        <ul aria-labelledby="docs-h" className="flex flex-col divide-y divide-line">
          {c.files.map((f) => (
            <li key={f.id} className="flex items-center gap-2 py-2">
              <FileText className="size-5 shrink-0 text-muted" aria-hidden />
              <div className="min-w-0 flex-1">
                <a
                  href={`/api/v1/recruitment/files/${f.id}`}
                  download={f.fileName}
                  className="block truncate text-sm font-medium text-link hover:underline"
                  dir="auto"
                >
                  {f.fileName}
                </a>
                <p className="text-xs text-muted">
                  {t(`fileKind_${f.kind}`)} · {formatSize(f.size, locale)} ·{' '}
                  {f.uploadedBy ?? t('viaCareersPage')} · {dates.dateTime(f.createdAt)}
                </p>
              </div>
              <a
                href={`/api/v1/recruitment/files/${f.id}`}
                download={f.fileName}
                className="rounded p-1.5 text-muted hover:bg-surface2"
                aria-label={t('downloadFile', { name: f.fileName })}
              >
                <Download className="size-4" aria-hidden />
              </a>
              <button
                type="button"
                className="rounded p-1.5 text-danger hover:bg-surface2"
                aria-label={t('removeFile', { name: f.fileName })}
                onClick={() => {
                  if (window.confirm(t('confirmRemoveFile', { name: f.fileName })))
                    remove.mutate(f.id);
                }}
              >
                <Trash2 className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <Select
          aria-label={t('fileKind')}
          className="h-9 w-auto"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as CandidateFileKind);
          }}
        >
          <option value="cv">{t('fileKind_cv')}</option>
          <option value="other">{t('fileKind_other')}</option>
        </Select>
        <label className="flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-line bg-surface2 px-3 text-sm focus-within:ring-2 focus-within:ring-ring hover:bg-line has-[:disabled]:cursor-wait has-[:disabled]:opacity-60">
          <input
            ref={input}
            type="file"
            accept={ACCEPT}
            className="sr-only"
            disabled={add.isPending}
            onChange={(e) => {
              const file = e.target.files?.[0];
              setTooBig(false);
              if (!file) return;
              if (file.size > CANDIDATE_FILE_MAX_BYTES) {
                setTooBig(true);
                e.target.value = '';
                return;
              }
              add.mutate(file);
            }}
          />
          {add.isPending ? <Spinner /> : <Upload className="size-4" aria-hidden />}
          {progress !== null
            ? t('uploading', { percent: Math.round(progress * 100) })
            : t('uploadFile')}
        </label>
      </div>
      <p className="text-xs text-muted">{t('uploadHint')}</p>
      {tooBig ? (
        <p role="alert" className="text-sm text-danger">
          {t('fileTooBig')}
        </p>
      ) : null}
      {fileError ? (
        <p role="alert" className="text-sm text-danger">
          {fileError}
        </p>
      ) : (
        <ProblemNote error={add.error} />
      )}
    </Card>
  );
}
