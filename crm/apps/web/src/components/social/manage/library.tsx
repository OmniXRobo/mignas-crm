'use client';

import {
  composeCaption,
  type SocialAiWriteView,
  type SocialContentView,
  type SocialLibraryOptions,
  type SocialMediaFileView,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  Archive,
  CalendarPlus,
  Copy,
  FileVideo,
  ImageUp,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  Undo2,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { api, upload } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useToast } from '../../toast';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Card } from '../../ui/card';
import { Dialog } from '../../ui/dialog';
import { Field, Input, Select } from '../../ui/field';
import { ProblemNote } from '../../ui/problem';
import { QueryState } from '../../ui/query-state';
import { Check } from '../../ui/tabs';
import { CONTENT_TONE, fieldError, formatBytes, mediaUrl } from './common';

const MEDIA_ACCEPT = 'image/jpeg,image/png,image/webp,video/mp4';

interface Filters {
  q: string;
  status: 'all' | 'draft' | 'ready' | 'archived';
  brand: string;
  category: string;
  campaign: string;
  departmentId: string;
  templates: 'all' | 'only' | 'exclude';
}

const NO_FILTERS: Filters = {
  q: '',
  status: 'all',
  brand: '',
  category: '',
  campaign: '',
  departmentId: '',
  templates: 'all',
};

function query(f: Filters): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(f) as [string, string][]) if (v) q.set(k, v);
  return q.toString();
}

export function LibraryTab({
  options,
  onSchedule,
}: {
  options: SocialLibraryOptions;
  onSchedule: (contentId: string) => void;
}) {
  const t = useTranslations('socialManage');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [editing, setEditing] = useState<SocialContentView | 'new' | null>(null);
  const list = useQuery({
    queryKey: ['social', 'library', 'contents', filters],
    queryFn: () => api<SocialContentView[]>(`/social/library/contents?${query(filters)}`),
  });
  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => {
    setFilters((f) => ({ ...f, [k]: v }));
  };

  return (
    <div className="flex flex-col gap-4">
      <Card className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label={t('search')}>
          {(p) => (
            <Input
              {...p}
              type="search"
              value={filters.q}
              placeholder={t('searchHint')}
              onChange={(e) => {
                set('q', e.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('status')}>
          {(p) => (
            <Select
              {...p}
              value={filters.status}
              onChange={(e) => {
                set('status', e.target.value as Filters['status']);
              }}
            >
              {(['all', 'draft', 'ready', 'archived'] as const).map((s) => (
                <option key={s} value={s}>
                  {t(`contentStatus.${s}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('templates')}>
          {(p) => (
            <Select
              {...p}
              value={filters.templates}
              onChange={(e) => {
                set('templates', e.target.value as Filters['templates']);
              }}
            >
              {(['all', 'only', 'exclude'] as const).map((s) => (
                <option key={s} value={s}>
                  {t(`templateFilter.${s}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('department')}>
          {(p) => (
            <Select
              {...p}
              value={filters.departmentId}
              onChange={(e) => {
                set('departmentId', e.target.value);
              }}
            >
              <option value="">{t('any')}</option>
              {options.departments.map((dpt) => (
                <option key={dpt.id} value={dpt.id}>
                  {dpt.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <PickFilter
          label={t('brand')}
          value={filters.brand}
          values={options.brands}
          onChange={(v) => {
            set('brand', v);
          }}
        />
        <PickFilter
          label={t('category')}
          value={filters.category}
          values={options.categories}
          onChange={(v) => {
            set('category', v);
          }}
        />
        <PickFilter
          label={t('campaign')}
          value={filters.campaign}
          values={options.campaigns}
          onChange={(v) => {
            set('campaign', v);
          }}
        />
        <div className="flex items-end gap-2">
          {options.can.create ? (
            <Button
              onClick={() => {
                setEditing('new');
              }}
            >
              <Plus className="size-4" aria-hidden />
              {t('newContent')}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            onClick={() => {
              setFilters(NO_FILTERS);
            }}
          >
            {t('clearFilters')}
          </Button>
        </div>
      </Card>
      <QueryState
        query={list}
        empty={
          list.data?.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted">{t('libraryEmpty')}</p>
          ) : undefined
        }
      >
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {list.data?.map((c) => (
            <ContentCard
              key={c.id}
              content={c}
              canEdit={options.can.create}
              onEdit={() => {
                setEditing(c);
              }}
              onSchedule={() => {
                onSchedule(c.id);
              }}
            />
          ))}
        </div>
      </QueryState>
      {editing ? (
        <ContentEditor
          options={options}
          content={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
        />
      ) : null}
    </div>
  );
}

function PickFilter({
  label,
  value,
  values,
  onChange,
}: {
  label: string;
  value: string;
  values: string[];
  onChange: (v: string) => void;
}) {
  const t = useTranslations('socialManage');
  return (
    <Field label={label}>
      {(p) => (
        <Select
          {...p}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
          }}
        >
          <option value="">{t('any')}</option>
          {values.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

function Thumb({ file, className }: { file: SocialMediaFileView; className?: string }) {
  const t = useTranslations('socialManage');
  return file.kind === 'video' ? (
    <video
      src={mediaUrl(file.id)}
      preload="metadata"
      muted
      playsInline
      controls
      className={className}
      aria-label={t('videoAlt', { name: file.name })}
    />
  ) : (
    <img src={mediaUrl(file.id)} alt={file.name} className={className} loading="lazy" />
  );
}

function ContentCard({
  content,
  canEdit,
  onEdit,
  onSchedule,
}: {
  content: SocialContentView;
  canEdit: boolean;
  onEdit: () => void;
  onSchedule: () => void;
}) {
  const t = useTranslations('socialManage');
  const d = useDates();
  const qc = useQueryClient();
  const toast = useToast();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['social', 'library'] });
  };
  const duplicate = useMutation({
    mutationFn: () =>
      api<SocialContentView>(`/social/library/contents/${content.id}/duplicate`, {
        method: 'POST',
      }),
    onSuccess: () => {
      toast(t('duplicated'));
      refresh();
    },
  });
  const archive = useMutation({
    mutationFn: (status: 'archived' | 'ready') =>
      api(`/social/library/contents/${content.id}`, {
        method: 'PATCH',
        body: { version: content.version, status },
      }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => api(`/social/library/contents/${content.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast(t('deleted'));
      refresh();
    },
  });
  const first = content.media[0];
  const archived = content.status === 'archived';
  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="aspect-video overflow-hidden rounded-lg bg-surface2">
        {first ? (
          <Thumb file={first} className="size-full object-cover" />
        ) : (
          <div className="flex size-full items-center justify-center text-sm text-muted">
            {t('noMedia')}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate font-semibold">{content.title}</h3>
        <Badge tone={CONTENT_TONE[content.status]}>{t(`contentStatus.${content.status}`)}</Badge>
        {content.isTemplate ? <Badge tone="primary">{t('template')}</Badge> : null}
      </div>
      <p className="line-clamp-3 text-sm whitespace-pre-line text-muted">
        {content.caption || t('noCaption')}
      </p>
      <p className="text-xs text-muted">
        {[content.brand, content.category, content.campaign, content.departmentName]
          .filter(Boolean)
          .join(' · ') || t('noTags')}
      </p>
      <p className="text-xs text-muted">
        {t('usage', { n: content.publishCount, files: content.media.length })}
        {content.lastPublishedAt
          ? ` · ${t('lastUsed', { at: d.relative(content.lastPublishedAt) })}`
          : ''}
      </p>
      <ProblemNote error={duplicate.error ?? archive.error ?? remove.error} />
      {canEdit ? (
        <div className="mt-auto flex flex-wrap gap-2">
          {!archived ? (
            <Button size="sm" onClick={onSchedule}>
              <CalendarPlus className="size-4" aria-hidden />
              {t('schedule')}
            </Button>
          ) : null}
          <Button size="sm" variant="secondary" onClick={onEdit}>
            <Pencil className="size-4" aria-hidden />
            {t('edit')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            busy={duplicate.isPending}
            onClick={() => {
              duplicate.mutate();
            }}
          >
            <Copy className="size-4" aria-hidden />
            {t('duplicate')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            busy={archive.isPending}
            onClick={() => {
              archive.mutate(archived ? 'ready' : 'archived');
            }}
          >
            {archived ? (
              <Undo2 className="size-4" aria-hidden />
            ) : (
              <Archive className="size-4" aria-hidden />
            )}
            {archived ? t('restore') : t('archive')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            busy={remove.isPending}
            onClick={() => {
              if (window.confirm(t('deleteConfirm'))) remove.mutate();
            }}
          >
            <Trash2 className="size-4" aria-hidden />
            {t('delete')}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

interface Draft {
  title: string;
  caption: string;
  hashtags: string;
  linkUrl: string;
  whatsappUrl: string;
  brand: string;
  departmentId: string;
  category: string;
  campaign: string;
  isTemplate: boolean;
  status: 'draft' | 'ready';
  targetCountries: string;
  languages: string;
  audience: string;
  products: string;
  objective: string;
  keywords: string;
}

function draftOf(c: SocialContentView | null): Draft {
  return {
    title: c?.title ?? '',
    caption: c?.caption ?? '',
    hashtags: c?.hashtags ?? '',
    linkUrl: c?.linkUrl ?? '',
    whatsappUrl: c?.whatsappUrl ?? '',
    brand: c?.brand ?? '',
    departmentId: c?.departmentId ?? '',
    category: c?.category ?? '',
    campaign: c?.campaign ?? '',
    isTemplate: c?.isTemplate ?? false,
    status: c?.status === 'ready' ? 'ready' : 'draft',
    targetCountries: c?.targetCountries.join(', ') ?? '',
    languages: c?.languages.join(', ') ?? '',
    audience: c?.audience ?? '',
    products: c?.products ?? '',
    objective: c?.objective ?? '',
    keywords: c?.keywords ?? '',
  };
}

const codes = (v: string) =>
  v
    .split(/[,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);

const orNull = (s: string): string | null => (s.trim() ? s.trim() : null);

function ContentEditor({
  options,
  content: initial,
  onClose,
}: {
  options: SocialLibraryOptions;
  content: SocialContentView | null;
  onClose: () => void;
}) {
  const t = useTranslations('socialManage');
  const qc = useQueryClient();
  const toast = useToast();
  const [content, setContent] = useState<SocialContentView | null>(initial);
  const [draft, setDraft] = useState<Draft>(() => draftOf(initial));
  const [progress, setProgress] = useState<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setDraft((x) => ({ ...x, [k]: v }));
  };
  const body = () => ({
    title: draft.title,
    caption: draft.caption,
    hashtags: draft.hashtags,
    linkUrl: orNull(draft.linkUrl),
    whatsappUrl: orNull(draft.whatsappUrl),
    brand: orNull(draft.brand),
    departmentId: draft.departmentId || null,
    category: orNull(draft.category),
    campaign: orNull(draft.campaign),
    isTemplate: draft.isTemplate,
    status: draft.status,
    targetCountries: codes(draft.targetCountries),
    languages: codes(draft.languages),
    audience: orNull(draft.audience),
    products: orNull(draft.products),
    objective: orNull(draft.objective),
    keywords: orNull(draft.keywords),
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['social', 'library'] });
  };
  const [brief, setBrief] = useState('');
  const ai = useMutation({
    mutationFn: (improve: boolean) =>
      api<SocialAiWriteView>('/social/library/ai-write', {
        body: {
          brief: brief.trim() || draft.title,
          caption: improve ? draft.caption : '',
          hashtags: improve ? draft.hashtags : '',
        },
      }),
    onSuccess: (r) => {
      setDraft((x) => ({
        ...x,
        title: x.title.trim() ? x.title : r.title,
        caption: r.caption,
        hashtags: r.hashtags,
      }));
      toast(t('aiWritten'));
    },
  });
  const save = useMutation({
    mutationFn: () =>
      content
        ? api<SocialContentView>(`/social/library/contents/${content.id}`, {
            method: 'PATCH',
            body: { ...body(), version: content.version },
          })
        : api<SocialContentView>('/social/library/contents', { body: body() }),
    onSuccess: (saved) => {
      setContent(saved);
      toast(t('saved'));
      refresh();
    },
  });
  const add = useMutation({
    mutationFn: async (file: File) => {
      // A new item is saved first so its files have somewhere to go.
      let target = content;
      if (!target) {
        target = await api<SocialContentView>('/social/library/contents', { body: body() });
        setContent(target);
      }
      const form = new FormData();
      form.set('file', file);
      setProgress(0);
      return upload<SocialContentView>(
        `/social/library/contents/${target.id}/media`,
        form,
        setProgress,
      );
    },
    onSuccess: (saved) => {
      setContent(saved);
      refresh();
    },
    onSettled: () => {
      setProgress(null);
    },
  });
  const removeFile = useMutation({
    mutationFn: (fileId: string) =>
      api<SocialContentView>(`/social/library/contents/${content?.id ?? ''}/media/${fileId}`, {
        method: 'DELETE',
      }),
    onSuccess: (saved) => {
      setContent(saved);
      refresh();
    },
  });
  const reorder = useMutation({
    mutationFn: (order: string[]) =>
      api<SocialContentView>(`/social/library/contents/${content?.id ?? ''}`, {
        method: 'PATCH',
        body: { version: content?.version ?? 1, mediaOrder: order },
      }),
    onSuccess: (saved) => {
      setContent(saved);
      refresh();
    },
  });
  const move = (i: number, by: number) => {
    if (!content) return;
    const ids = content.media.map((m) => m.id);
    const j = i + by;
    if (j < 0 || j >= ids.length) return;
    const a = ids[i];
    const b = ids[j];
    if (!a || !b) return;
    ids[i] = b;
    ids[j] = a;
    reorder.mutate(ids);
  };
  const preview = composeCaption({
    caption: draft.caption,
    hashtags: draft.hashtags,
    linkUrl: orNull(draft.linkUrl),
    whatsappUrl: orNull(draft.whatsappUrl),
  });
  const err = save.error;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={content ? t('editContent') : t('newContent')}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t('titleField')} error={fieldError(err, 'title')}>
          {(p) => (
            <Input
              {...p}
              value={draft.title}
              maxLength={200}
              required
              onChange={(e) => {
                set('title', e.target.value);
              }}
            />
          )}
        </Field>
        <fieldset className="flex flex-col gap-2 rounded-lg border border-line p-3">
          <legend className="px-1 text-sm font-medium">{t('aiWriteTitle')}</legend>
          <Field label={t('aiBrief')} hint={t('aiBriefHint')} error={fieldError(ai.error, 'brief')}>
            {(p) => (
              <textarea
                {...p}
                rows={2}
                maxLength={2000}
                value={brief}
                onChange={(e) => {
                  setBrief(e.target.value);
                }}
                className="w-full rounded-lg border border-line bg-surface p-3 text-sm"
              />
            )}
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              busy={ai.isPending && !ai.variables}
              disabled={ai.isPending || (!brief.trim() && !draft.title.trim())}
              onClick={() => {
                ai.mutate(false);
              }}
            >
              <Sparkles className="size-4" aria-hidden />
              {t('aiWrite')}
            </Button>
            {draft.caption.trim() ? (
              <Button
                size="sm"
                variant="ghost"
                busy={ai.isPending && ai.variables}
                disabled={ai.isPending || (!brief.trim() && !draft.title.trim())}
                onClick={() => {
                  ai.mutate(true);
                }}
              >
                {t('aiImprove')}
              </Button>
            ) : null}
          </div>
          {ai.error && !fieldError(ai.error, 'brief') ? <ProblemNote error={ai.error} /> : null}
          <p className="text-xs text-muted">{t('aiWriteNote')}</p>
        </fieldset>
        <Field label={t('caption')} error={fieldError(err, 'caption')}>
          {(p) => (
            <textarea
              {...p}
              rows={5}
              maxLength={5000}
              value={draft.caption}
              onChange={(e) => {
                set('caption', e.target.value);
              }}
              className="w-full rounded-lg border border-line bg-surface p-3 text-sm"
            />
          )}
        </Field>
        <Field label={t('hashtags')} hint={t('hashtagsHint')} error={fieldError(err, 'hashtags')}>
          {(p) => (
            <Input
              {...p}
              value={draft.hashtags}
              onChange={(e) => {
                set('hashtags', e.target.value);
              }}
            />
          )}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('link')} error={fieldError(err, 'linkUrl')}>
            {(p) => (
              <Input
                {...p}
                type="url"
                inputMode="url"
                placeholder="https://"
                value={draft.linkUrl}
                onChange={(e) => {
                  set('linkUrl', e.target.value);
                }}
              />
            )}
          </Field>
          <Field label={t('whatsappLink')} error={fieldError(err, 'whatsappUrl')}>
            {(p) => (
              <Input
                {...p}
                type="url"
                inputMode="url"
                placeholder="https://wa.me/"
                value={draft.whatsappUrl}
                onChange={(e) => {
                  set('whatsappUrl', e.target.value);
                }}
              />
            )}
          </Field>
          <Field label={t('brand')}>
            {(p) => (
              <Input
                {...p}
                list="social-brands"
                value={draft.brand}
                onChange={(e) => {
                  set('brand', e.target.value);
                }}
              />
            )}
          </Field>
          <Field label={t('department')}>
            {(p) => (
              <Select
                {...p}
                value={draft.departmentId}
                onChange={(e) => {
                  set('departmentId', e.target.value);
                }}
              >
                <option value="">{t('none')}</option>
                {options.departments.map((dpt) => (
                  <option key={dpt.id} value={dpt.id}>
                    {dpt.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('category')}>
            {(p) => (
              <Input
                {...p}
                list="social-categories"
                value={draft.category}
                onChange={(e) => {
                  set('category', e.target.value);
                }}
              />
            )}
          </Field>
          <Field label={t('campaign')}>
            {(p) => (
              <Input
                {...p}
                list="social-campaigns"
                value={draft.campaign}
                onChange={(e) => {
                  set('campaign', e.target.value);
                }}
              />
            )}
          </Field>
        </div>
        <fieldset className="flex flex-col gap-3 rounded-lg border border-line p-3">
          <legend className="px-1 text-sm font-medium">{t('targeting')}</legend>
          <p className="text-xs text-muted">{t('targetingHelp')}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {(
              [
                ['targetCountries', 'targetCountries', 'targetCountriesHint'],
                ['languages', 'targetLanguages', 'targetLanguagesHint'],
                ['audience', 'targetAudience', null],
                ['products', 'products', null],
                ['objective', 'objective', null],
                ['keywords', 'keywords', null],
              ] as const
            ).map(([k, label, hint]) => (
              <Field
                key={k}
                label={t(label)}
                hint={hint ? t(hint) : undefined}
                error={fieldError(err, k)}
              >
                {(p) => (
                  <Input
                    {...p}
                    value={draft[k]}
                    maxLength={500}
                    onChange={(e) => {
                      set(k, e.target.value);
                    }}
                  />
                )}
              </Field>
            ))}
          </div>
        </fieldset>
        <datalist id="social-brands">
          {options.brands.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
        <datalist id="social-categories">
          {options.categories.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
        <datalist id="social-campaigns">
          {options.campaigns.map((v) => (
            <option key={v} value={v} />
          ))}
        </datalist>
        <div className="flex flex-wrap gap-4">
          <Check
            checked={draft.isTemplate}
            onChange={(v) => {
              set('isTemplate', v);
            }}
            label={t('saveAsTemplate')}
          />
          <Check
            checked={draft.status === 'ready'}
            onChange={(v) => {
              set('status', v ? 'ready' : 'draft');
            }}
            label={t('readyToPublish')}
          />
        </div>

        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">{t('media')}</h3>
            <Button
              size="sm"
              variant="secondary"
              busy={add.isPending}
              onClick={() => fileInput.current?.click()}
            >
              <ImageUp className="size-4" aria-hidden />
              {t('addMedia')}
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept={MEDIA_ACCEPT}
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) add.mutate(f);
              }}
            />
          </div>
          <p className="text-xs text-muted">{t('mediaHint')}</p>
          {progress !== null ? (
            <progress className="w-full" value={progress} max={1} aria-label={t('uploading')} />
          ) : null}
          <ProblemNote error={add.error ?? removeFile.error ?? reorder.error} />
          {content && content.media.length > 0 ? (
            <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {content.media.map((m, i) => (
                <li key={m.id} className="flex flex-col gap-1 rounded-lg border border-line p-1.5">
                  <div className="aspect-square overflow-hidden rounded bg-surface2">
                    <Thumb file={m} className="size-full object-cover" />
                  </div>
                  <p className="flex items-center gap-1 truncate text-xs text-muted">
                    {m.kind === 'video' ? <FileVideo className="size-3" aria-hidden /> : null}
                    {formatBytes(m.size)}
                    {m.width && m.height ? ` · ${String(m.width)}×${String(m.height)}` : ''}
                  </p>
                  <div className="flex justify-between">
                    <button
                      type="button"
                      className="rounded p-1 hover:bg-surface2 disabled:opacity-40"
                      disabled={i === 0}
                      aria-label={t('moveEarlier')}
                      onClick={() => {
                        move(i, -1);
                      }}
                    >
                      <ArrowLeft className="size-4 rtl:rotate-180" aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="rounded p-1 text-danger hover:bg-surface2"
                      aria-label={t('removeMedia')}
                      onClick={() => {
                        removeFile.mutate(m.id);
                      }}
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="rounded p-1 hover:bg-surface2 disabled:opacity-40"
                      disabled={i === content.media.length - 1}
                      aria-label={t('moveLater')}
                      onClick={() => {
                        move(i, 1);
                      }}
                    >
                      <ArrowRight className="size-4 rtl:rotate-180" aria-hidden />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">{t('noMedia')}</p>
          )}
        </section>

        <section className="flex flex-col gap-1">
          <h3 className="text-sm font-medium">{t('preview')}</h3>
          <p className="rounded-lg border border-line bg-surface2 p-3 text-sm whitespace-pre-line">
            {preview || t('noCaption')}
          </p>
          <p className="text-xs text-muted">{t('chars', { n: preview.length })}</p>
        </section>

        <ProblemNote error={err} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('close')}
          </Button>
          <Button type="submit" busy={save.isPending}>
            {t('save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
