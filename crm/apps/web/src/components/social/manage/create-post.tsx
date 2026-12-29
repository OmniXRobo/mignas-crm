'use client';

import {
  CONTENT_POST_TYPES,
  type ContentPostType,
  formatSpec,
  composeCaption,
  formatsFor,
  mediaProblem,
  type PostType,
  resolvePostType,
  LIBRARY_IMAGE_MAX_BYTES,
  LIBRARY_VIDEO_MAX_BYTES,
  PUBLISH_PLATFORMS,
  SOCIAL_PLATFORM_INFO,
  type GroupRecommendResult,
  type SocialAiPostView,
  type SocialContentView,
  type SocialLibraryOptions,
  type SocialMediaFileView,
  type SocialPlatform,
  type SocialScheduleView,
  isNameOnlyGroupUrl,
  type BufferMode,
  xCaptionProblem,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCheck,
  ImagePlus,
  PenLine,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { api, upload } from '@/lib/api';
import { isoToZonedInput, useDates, zonedInputToIso } from '@/lib/format';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Card } from '../../ui/card';
import { Field, Input } from '../../ui/field';
import { ProblemNote } from '../../ui/problem';
import { QueryState } from '../../ui/query-state';
import { Check } from '../../ui/tabs';
import { useToast } from '../../toast';
import { PLATFORM_LABEL, PlatformIcon } from '../platform';
import { BufferOptions } from '../buffer-compose';
import { ScheduleChecks, XCounter, useSchedulePreview } from './checks';
import { OPTIONS_KEY, fieldError, mediaUrl } from './common';
import { useAllGroups } from './groups-simple';

const CONTENTS_KEY = ['social', 'library', 'contents'] as const;
const textarea = 'w-full rounded-lg border border-line bg-surface p-3 text-sm';

/** Photos and videos the library takes; iPhone HEIC photos and MOV videos are converted. */
const MEDIA_ACCEPT = 'image/*,video/*,.jpg,.jpeg,.jfif,.png,.webp,.avif,.heic,.heif,.mp4,.mov,.m4v';

/** A phone number typed as the WhatsApp link becomes a wa.me link. */
export function whatsappLink(v: string): string | null {
  const s = v.trim();
  if (!s) return null;
  if (/^\+?[0-9 ()-]{6,24}$/.test(s)) return `https://wa.me/${s.replace(/\D/g, '')}`;
  return s;
}

const isVideo = (f: File) =>
  f.type.startsWith('video/') || /\.(mov|m4v|mp4|webm|avi|mkv)$/i.test(f.name);
/**
 * By type or by name: Windows gives no type for some JPG and WebP files. The server decides by the
 * file's content.
 */
const isImage = (f: File) =>
  f.type.startsWith('image/') || /\.(jpe?g|jfif|png|webp|avif|heic|heif)$/i.test(f.name);

/**
 * Create Post (ADR 0061): a post written by hand or by the AI, its photos and videos, and then
 * where and when it goes: the same steps for both. Posts are kept in the Content Library.
 */
export function CreatePostTab({
  options,
  contentId,
  onDone,
  onAccounts,
}: {
  options: SocialLibraryOptions;
  contentId: string | null;
  onDone: () => void;
  onAccounts: () => void;
}) {
  const t = useTranslations('socialSimple');
  const [mode, setMode] = useState<'manual' | 'ai' | null>(null);
  const [created, setCreated] = useState<SocialContentView | null>(null);
  const id = created?.id ?? contentId;
  const content = useQuery({
    queryKey: [...CONTENTS_KEY, id],
    queryFn: () => api<SocialContentView>(`/social/library/contents/${id ?? ''}`),
    enabled: Boolean(id),
  });
  if (!options.can.create)
    return (
      <Card>
        <p className="text-sm text-muted">{t('create.noPermission')}</p>
      </Card>
    );
  if (id)
    return (
      <QueryState query={content}>
        {content.data ? (
          <PostFlow
            options={options}
            content={content.data}
            startedWithAi={mode === 'ai'}
            onDone={onDone}
            onAccounts={onAccounts}
          />
        ) : null}
      </QueryState>
    );
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => {
            setMode('manual');
          }}
          className={`flex flex-col items-start gap-1 rounded-xl border p-4 text-start ${mode === 'manual' ? 'border-primary bg-surface2' : 'border-line bg-surface hover:bg-surface2'}`}
        >
          <span className="flex items-center gap-2 font-semibold">
            <PenLine className="size-5" aria-hidden />
            {t('create.manual')}
          </span>
          <span className="text-sm text-muted">{t('create.manualHelp')}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setMode('ai');
          }}
          className={`flex flex-col items-start gap-1 rounded-xl border p-4 text-start ${mode === 'ai' ? 'border-primary bg-surface2' : 'border-line bg-surface hover:bg-surface2'}`}
        >
          <span className="flex items-center gap-2 font-semibold">
            <Sparkles className="size-5" aria-hidden />
            {t('create.ai')}
          </span>
          <span className="text-sm text-muted">{t('create.aiHelp')}</span>
        </button>
      </div>
      {mode === 'manual' ? (
        <PostFields options={options} content={null} onSaved={setCreated} />
      ) : null}
      {mode === 'ai' ? <AiStart options={options} onMade={setCreated} /> : null}
    </div>
  );
}

/** After the post exists: its text, its photos and videos, then where and when. */
function PostFlow({
  options,
  content,
  startedWithAi,
  onDone,
  onAccounts,
}: {
  options: SocialLibraryOptions;
  content: SocialContentView;
  startedWithAi: boolean;
  onDone: () => void;
  onAccounts: () => void;
}) {
  const t = useTranslations('socialSimple');
  const qc = useQueryClient();
  const setContent = (c: SocialContentView) => {
    qc.setQueryData([...CONTENTS_KEY, c.id], c);
    void qc.invalidateQueries({ queryKey: CONTENTS_KEY, exact: false, refetchType: 'none' });
  };
  const approve = useMutation({
    mutationFn: () =>
      api<SocialContentView>(`/social/library/contents/${content.id}`, {
        method: 'PATCH',
        body: { version: content.version, status: 'ready' },
      }),
    onSuccess: setContent,
  });
  const approved = content.status === 'ready';
  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{t('create.step1')}</h2>
          <Badge tone={approved ? 'success' : 'neutral'}>
            {approved ? t('create.approved') : t('create.draft')}
          </Badge>
        </div>
        {startedWithAi || !approved ? <AiRedo content={content} onMade={setContent} /> : null}
        <PostFields options={options} content={content} onSaved={setContent} embedded />
      </Card>
      <FormatCard options={options} content={content} onChange={setContent} />
      <MediaCard options={options} content={content} onChange={setContent} />
      {approved ? (
        <PublishCard options={options} content={content} onDone={onDone} onAccounts={onAccounts} />
      ) : (
        <Card className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted">{t('create.approveHelp')}</p>
          <Button
            busy={approve.isPending}
            onClick={() => {
              approve.mutate();
            }}
          >
            <CheckCheck className="size-4" aria-hidden />
            {t('create.approve')}
          </Button>
          <ProblemNote error={approve.error} />
        </Card>
      )}
    </div>
  );
}

/** Title, caption, hashtags, links and brand: a new post (saved as approved) or an edit. */
function PostFields({
  options,
  content,
  onSaved,
  embedded = false,
}: {
  options: SocialLibraryOptions;
  content: SocialContentView | null;
  onSaved: (c: SocialContentView) => void;
  embedded?: boolean;
}) {
  const t = useTranslations('socialSimple');
  const qc = useQueryClient();
  const [f, setF] = useState({
    title: content?.title ?? '',
    caption: content?.caption ?? '',
    hashtags: content?.hashtags ?? '',
    linkUrl: content?.linkUrl ?? '',
    whatsapp: content?.whatsappUrl ?? '',
    brand: content?.brand ?? '',
  });
  useEffect(() => {
    if (content)
      setF({
        title: content.title,
        caption: content.caption,
        hashtags: content.hashtags,
        linkUrl: content.linkUrl ?? '',
        whatsapp: content.whatsappUrl ?? '',
        brand: content.brand ?? '',
      });
  }, [content]);
  const body = () => ({
    title: f.title,
    caption: f.caption,
    hashtags: f.hashtags,
    linkUrl: f.linkUrl.trim() || null,
    whatsappUrl: whatsappLink(f.whatsapp),
    brand: f.brand.trim() || null,
  });
  const save = useMutation({
    mutationFn: () =>
      content
        ? api<SocialContentView>(`/social/library/contents/${content.id}`, {
            method: 'PATCH',
            body: { ...body(), version: content.version },
          })
        : api<SocialContentView>('/social/library/contents', {
            body: { ...body(), status: 'ready' },
          }),
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: OPTIONS_KEY });
      onSaved(c);
    },
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => {
    setF((prev) => ({ ...prev, [k]: e.target.value }));
  };
  const dirty =
    !content ||
    f.title !== content.title ||
    f.caption !== content.caption ||
    f.hashtags !== content.hashtags ||
    f.linkUrl !== (content.linkUrl ?? '') ||
    f.whatsapp !== (content.whatsappUrl ?? '') ||
    f.brand !== (content.brand ?? '');
  const fields = (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Field label={t('create.title')} error={fieldError(save.error, 'title')}>
        {(p) => <Input {...p} value={f.title} maxLength={200} onChange={set('title')} />}
      </Field>
      <Field label={t('create.caption')} error={fieldError(save.error, 'caption')}>
        {(p) => (
          <textarea
            {...p}
            rows={6}
            maxLength={5000}
            dir="auto"
            value={f.caption}
            onChange={set('caption')}
            className={textarea}
          />
        )}
      </Field>
      <Field label={t('create.hashtags')} hint={t('create.hashtagsHint')}>
        {(p) => <Input {...p} value={f.hashtags} maxLength={1000} onChange={set('hashtags')} />}
      </Field>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('create.website')} error={fieldError(save.error, 'linkUrl')}>
          {(p) => (
            <Input
              {...p}
              type="url"
              placeholder="https://"
              value={f.linkUrl}
              onChange={set('linkUrl')}
            />
          )}
        </Field>
        <Field
          label={t('create.whatsapp')}
          hint={t('create.whatsappHint')}
          error={fieldError(save.error, 'whatsappUrl')}
        >
          {(p) => <Input {...p} value={f.whatsapp} onChange={set('whatsapp')} />}
        </Field>
        <Field label={t('create.brand')}>
          {(p) => (
            <>
              <Input
                {...p}
                list="social-brands"
                value={f.brand}
                maxLength={80}
                onChange={set('brand')}
              />
              <datalist id="social-brands">
                {options.brands.map((b) => (
                  <option key={b} value={b} />
                ))}
              </datalist>
            </>
          )}
        </Field>
      </div>
      <ProblemNote error={save.error} />
      <div className="flex justify-end">
        <Button type="submit" busy={save.isPending} disabled={!dirty}>
          {content ? t('create.saveChanges') : t('create.saveManual')}
        </Button>
      </div>
    </form>
  );
  return embedded ? fields : <Card>{fields}</Card>;
}

/** Create AI Post: one plain instruction gives a draft with title, caption, hashtags and picture. */
function AiStart({
  options,
  onMade,
}: {
  options: SocialLibraryOptions;
  onMade: (c: SocialContentView) => void;
}) {
  const t = useTranslations('socialSimple');
  const toast = useToast();
  const [instruction, setInstruction] = useState('');
  const [withImage, setWithImage] = useState(true);
  const [brand, setBrand] = useState('');
  const [postType, setPostType] = useState<ContentPostType>('auto');
  const [size, setSize] = useState('');
  const offered = formatsFor(postPlatforms(options));
  const make = useMutation({
    mutationFn: () =>
      api<SocialAiPostView>('/social/library/ai-post', {
        body: {
          instruction,
          withImage,
          brand: brand.trim() || null,
          postType,
          imageSize: size.toLowerCase().replace(/×/g, 'x').replace(/\s/g, '') || null,
        },
      }),
    onSuccess: (r) => {
      if (r.imageNote) toast(r.imageNote, 'danger');
      onMade(r.content);
    },
  });
  return (
    <Card className="flex flex-col gap-3">
      <Field
        label={t('create.instruction')}
        hint={t('create.instructionHint')}
        error={fieldError(make.error, 'instruction')}
      >
        {(p) => (
          <textarea
            {...p}
            rows={4}
            maxLength={2000}
            dir="auto"
            value={instruction}
            placeholder={t('create.instructionExample')}
            onChange={(e) => {
              setInstruction(e.target.value);
            }}
            className={textarea}
          />
        )}
      </Field>
      <div className="flex flex-wrap items-end gap-4">
        <Check checked={withImage} onChange={setWithImage} label={t('create.withImage')} />
        {options.brands.length ? (
          <label className="flex items-center gap-2 text-sm">
            {t('create.brand')}
            <select
              className="h-9 rounded-lg border border-line bg-surface px-2 text-sm"
              value={brand}
              onChange={(e) => {
                setBrand(e.target.value);
              }}
            >
              <option value="">—</option>
              {options.brands.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('format.title')} hint={t('format.aiHelp')}>
          {(p) => (
            <select
              {...p}
              className="h-10 rounded-lg border border-line bg-surface px-2 text-sm"
              value={postType}
              onChange={(e) => {
                setPostType(e.target.value as ContentPostType);
              }}
            >
              <option value="auto">{t('format.type.auto')}</option>
              {offered.map((x) => (
                <option key={x} value={x}>
                  {t(`format.type.${x}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
        {withImage ? (
          <Field
            label={t('format.aiSize')}
            hint={t('format.aiSizeHelp')}
            error={fieldError(make.error, 'imageSize')}
          >
            {(p) => (
              <Input
                {...p}
                value={size}
                dir="ltr"
                placeholder="1080x1920"
                maxLength={11}
                onChange={(e) => {
                  setSize(e.target.value);
                }}
              />
            )}
          </Field>
        ) : null}
      </div>
      <p className="text-xs text-muted">{t('create.aiUsesBrand')}</p>
      <ProblemNote error={make.error} />
      <div className="flex justify-end">
        <Button
          busy={make.isPending}
          disabled={instruction.trim().length < 5}
          onClick={() => {
            make.mutate();
          }}
        >
          <Sparkles className="size-4" aria-hidden />
          {make.isPending ? t('create.generating') : t('create.generate')}
        </Button>
      </div>
    </Card>
  );
}

/** Regenerate the text, the picture or both, from a new or the same instruction. */
function AiRedo({
  content,
  onMade,
}: {
  content: SocialContentView;
  onMade: (c: SocialContentView) => void;
}) {
  const t = useTranslations('socialSimple');
  const toast = useToast();
  const [instruction, setInstruction] = useState(content.objective ?? '');
  const redo = useMutation({
    mutationFn: (part: 'all' | 'text' | 'image') =>
      api<SocialAiPostView>('/social/library/ai-post', {
        body: {
          instruction: instruction.trim() || `${content.title}. ${content.caption}`.slice(0, 2000),
          withImage: part !== 'text',
          contentId: content.id,
          part,
          brand: content.brand,
          postType: content.postType,
          imageSize: content.aiImageSize,
        },
      }),
    onSuccess: (r) => {
      if (r.imageNote) toast(r.imageNote, 'danger');
      onMade(r.content);
    },
  });
  return (
    <details className="rounded-lg border border-line p-3">
      <summary className="cursor-pointer text-sm font-medium">
        <Sparkles className="me-1 inline size-4" aria-hidden />
        {t('create.redo')}
      </summary>
      <div className="mt-3 flex flex-col gap-2">
        <textarea
          aria-label={t('create.instruction')}
          rows={2}
          maxLength={2000}
          dir="auto"
          value={instruction}
          placeholder={t('create.redoPlaceholder')}
          onChange={(e) => {
            setInstruction(e.target.value);
          }}
          className={textarea}
        />
        <div className="flex flex-wrap gap-2">
          {(['all', 'text', 'image'] as const).map((part) => (
            <Button
              key={part}
              size="sm"
              variant="secondary"
              busy={redo.isPending && redo.variables === part}
              disabled={redo.isPending}
              onClick={() => {
                redo.mutate(part);
              }}
            >
              <RefreshCw className="size-4" aria-hidden />
              {t(`create.redoPart.${part}`)}
            </Button>
          ))}
        </div>
        <ProblemNote error={redo.error} />
      </div>
    </details>
  );
}

/** Platforms the post can go to: the connected ones first, else every publishing platform. */
function postPlatforms(options: SocialLibraryOptions): SocialPlatform[] {
  const connected = [...new Set(options.accounts.map((a) => a.platform))];
  return connected.length ? connected : [...PUBLISH_PLATFORMS];
}

/** How many photos and videos the post has. */
function mediaCount(content: SocialContentView): { photos: number; videos: number } {
  return {
    photos: content.media.filter((m) => m.kind === 'image').length,
    videos: content.media.filter((m) => m.kind === 'video').length,
  };
}

/** TikTok and Pinterest accounts always publish through Buffer (ADR 0071). */
const usualVia = (p: SocialPlatform): 'direct' | 'buffer' =>
  SOCIAL_PLATFORM_INFO[p].connect === 'buffer' ? 'buffer' : 'direct';

/** The format this post goes out in on one platform, or null when the platform lacks it. */
function platformFormat(
  content: SocialContentView,
  p: SocialPlatform,
  via: 'direct' | 'buffer' = usualVia(p),
): { type: PostType; width: number; height: number; support: 'auto' | 'assisted' } | null {
  const type = resolvePostType(content.postType, p, mediaCount(content));
  const spec = formatSpec(p, type, via);
  if (!spec) return null;
  const fallback = SOCIAL_PLATFORM_INFO[p].image;
  return {
    type,
    support: spec.support,
    // Text posts have no picture size; a photo added anyway uses the platform's usual size.
    width: spec.width || fallback.width,
    height: spec.height || fallback.height,
  };
}

/**
 * Post type (ADR 0062): Automatic, or one format. Only formats that at least one connected
 * platform offers are shown, each with the platforms that publish it by themselves and those
 * where it is prepared for a person to post.
 */
function FormatCard({
  options,
  content,
  onChange,
}: {
  options: SocialLibraryOptions;
  content: SocialContentView;
  onChange: (c: SocialContentView) => void;
}) {
  const t = useTranslations('socialSimple');
  const platforms = postPlatforms(options);
  const offered = formatsFor(platforms);
  // X goes through Buffer or its own API, whichever its connected accounts use.
  const viaOf = (p: SocialPlatform): 'direct' | 'buffer' => {
    const accounts = options.accounts.filter((a) => a.platform === p);
    return accounts.length && accounts.every((a) => a.via === 'buffer') ? 'buffer' : usualVia(p);
  };
  const save = useMutation({
    mutationFn: (postType: ContentPostType) =>
      api<SocialContentView>(`/social/library/contents/${content.id}`, {
        method: 'PATCH',
        body: { version: content.version, postType },
      }),
    onSuccess: onChange,
  });
  const choices = (CONTENT_POST_TYPES as readonly ContentPostType[]).filter(
    (x) => x === 'auto' || offered.includes(x),
  );
  const media = mediaCount(content);
  const problems = platforms.flatMap((p) => {
    const type = resolvePostType(content.postType, p, media);
    const spec = formatSpec(p, type, viaOf(p));
    if (!spec) return [];
    const problem = mediaProblem(type, media, spec.maxPhotos);
    return problem ? [`${PLATFORM_LABEL[p]}: ${problem}`] : [];
  });
  return (
    <Card className="flex flex-col gap-3">
      <div>
        <h2 className="font-semibold">{t('format.title')}</h2>
        <p className="text-xs text-muted">{t('format.help')}</p>
      </div>
      <div
        className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3"
        role="radiogroup"
        aria-label={t('format.title')}
      >
        {choices.map((x) => {
          const on = content.postType === x;
          const where =
            x === 'auto'
              ? []
              : platforms.flatMap((p) => {
                  const spec = formatSpec(p, x, viaOf(p));
                  return spec ? [{ p, spec }] : [];
                });
          return (
            <button
              key={x}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={save.isPending}
              onClick={() => {
                if (!on) save.mutate(x);
              }}
              className={`flex flex-col items-start gap-1 rounded-lg border p-3 text-start text-sm ${on ? 'border-primary bg-surface2' : 'border-line hover:bg-surface2'}`}
            >
              <span className="font-medium">{t(`format.type.${x}`)}</span>
              {x === 'auto' ? (
                <span className="text-xs text-muted">{t('format.autoHelp')}</span>
              ) : (
                <span className="flex flex-wrap gap-1">
                  {where.map(({ p, spec }) => (
                    <span
                      key={p}
                      title={spec.note ?? undefined}
                      className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] ${spec.support === 'auto' ? 'border-line' : 'border-dashed border-warning text-warning'}`}
                    >
                      <PlatformIcon platform={p} className="size-3.5" />
                      {spec.support === 'auto'
                        ? PLATFORM_LABEL[p]
                        : t('format.byHand', { platform: PLATFORM_LABEL[p] })}
                    </span>
                  ))}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <p className="text-xs text-muted">{t('format.byHandHelp')}</p>
      {problems.map((p) => (
        <p key={p} className="text-sm text-warning">
          {p}
        </p>
      ))}
      <ProblemNote error={save.error} />
    </Card>
  );
}

/**
 * Photos and videos: one photo for every platform (Option A) or a different one per platform
 * (Option B). Each photo is shown cut to every platform's recommended size, as it will be
 * published; the original is always kept.
 */
function MediaCard({
  options,
  content,
  onChange,
}: {
  options: SocialLibraryOptions;
  content: SocialContentView;
  onChange: (c: SocialContentView) => void;
}) {
  const t = useTranslations('socialSimple');
  const platforms = postPlatforms(options);
  const [perPlatform, setPerPlatform] = useState(content.media.some((m) => m.platforms.length));
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [preparing, setPreparing] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [error, setError] = useState<unknown>(null);
  const remove = useMutation({
    mutationFn: (fileId: string) =>
      api<SocialContentView | undefined>(`/social/library/contents/${content.id}/media/${fileId}`, {
        method: 'DELETE',
      }),
    onSuccess: async () => {
      onChange(await api<SocialContentView>(`/social/library/contents/${content.id}`));
    },
  });

  const check = (f: File): string | null => {
    if (!isImage(f) && !isVideo(f)) return t('media.badType', { name: f.name });
    if (isVideo(f) && f.size > LIBRARY_VIDEO_MAX_BYTES)
      return t('media.tooBig', { name: f.name, max: '200 MB' });
    if (!isVideo(f) && f.size > LIBRARY_IMAGE_MAX_BYTES)
      return t('media.tooBig', { name: f.name, max: '15 MB' });
    return null;
  };

  const send = async (files: File[], only: SocialPlatform[], replace?: string) => {
    setProblems([]);
    setError(null);
    const bad = files.map(check).filter((x): x is string => Boolean(x));
    if (bad.length) {
      setProblems(bad);
      return;
    }
    for (const file of files) {
      setBusy(file.name);
      setProgress(0);
      setPreparing(false);
      try {
        const form = new FormData();
        form.set('file', file);
        const q = new URLSearchParams();
        if (only.length) q.set('platforms', only.join(','));
        if (replace) q.set('replace', replace);
        const latest = await upload<SocialContentView>(
          `/social/library/contents/${content.id}/media${q.size ? `?${q.toString()}` : ''}`,
          form,
          setProgress,
          'staff',
          () => {
            setPreparing(true);
          },
        );
        onChange(latest);
      } catch (e) {
        // Say which file and what is wrong with it; the other files still go up.
        const why = fieldError(e, 'file');
        if (why) setProblems((all) => [...all, `${file.name}: ${why}`]);
        else setError(e);
      }
    }
    setBusy(null);
  };

  const shared = content.media.filter((m) => !m.platforms.length);
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-semibold">{t('media.title')}</h2>
      <div className="flex flex-wrap gap-4 text-sm" role="radiogroup" aria-label={t('media.title')}>
        <label className="inline-flex items-center gap-2">
          <input
            type="radio"
            className="accent-primary"
            checked={!perPlatform}
            onChange={() => {
              setPerPlatform(false);
            }}
          />
          {t('media.same')}
        </label>
        <label className="inline-flex items-center gap-2">
          <input
            type="radio"
            className="accent-primary"
            checked={perPlatform}
            onChange={() => {
              setPerPlatform(true);
            }}
          />
          {t('media.different')}
        </label>
      </div>
      <p className="text-xs text-muted">{t('media.help')}</p>

      {!perPlatform || shared.length ? (
        <div className="flex flex-col gap-2">
          {perPlatform ? <p className="text-sm font-medium">{t('media.forAll')}</p> : null}
          <MediaList
            files={shared}
            content={content}
            platforms={platforms}
            busy={remove.isPending}
            onRemove={(id) => {
              remove.mutate(id);
            }}
          />
          {!perPlatform ? (
            <UploadButton
              label={t('media.add')}
              multiple
              disabled={Boolean(busy)}
              onFiles={(files) => {
                void send(files, []);
              }}
            />
          ) : null}
        </div>
      ) : null}

      {perPlatform ? (
        <ul className="flex flex-col divide-y divide-line">
          {platforms.map((p) => {
            const own = content.media.filter((m) => m.platforms.includes(p));
            const size = platformFormat(content, p) ?? SOCIAL_PLATFORM_INFO[p].image;
            return (
              <li key={p} className="flex flex-col gap-2 py-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <PlatformIcon platform={p} className="size-6" />
                  <span className="font-medium">{PLATFORM_LABEL[p]}</span>
                  <span className="text-xs text-muted">
                    {t('media.recommended', { w: size.width, h: size.height })}
                  </span>
                  <span className="ms-auto">
                    <UploadButton
                      label={own.length ? t('media.replaceFor') : t('media.addFor')}
                      disabled={Boolean(busy)}
                      onFiles={(files) => {
                        void send(files.slice(0, 1), [p], own[0]?.id);
                      }}
                    />
                  </span>
                </div>
                <MediaList
                  files={own}
                  content={content}
                  platforms={[p]}
                  busy={remove.isPending}
                  onRemove={(id) => {
                    remove.mutate(id);
                  }}
                />
              </li>
            );
          })}
        </ul>
      ) : null}

      {busy ? (
        <p role="status" className="text-sm text-muted">
          {preparing
            ? t('media.preparing', { name: busy })
            : t('media.uploading', { name: busy, pct: Math.round(progress * 100) })}
        </p>
      ) : null}
      {problems.map((p) => (
        <p key={p} role="alert" className="text-sm text-danger">
          {p}
        </p>
      ))}
      <ProblemNote error={error ?? remove.error} />
      <details className="text-xs text-muted">
        <summary className="cursor-pointer">{t('media.sizes')}</summary>
        <ul className="mt-2 grid gap-1 sm:grid-cols-2">
          {platforms.flatMap((p) =>
            formatsFor([p]).map((x) => {
              const spec = formatSpec(p, x, usualVia(p));
              if (!spec?.width) return null;
              return (
                <li key={`${p}-${x}`}>
                  {PLATFORM_LABEL[p]} · {t(`format.type.${x}`)}:{' '}
                  {t('media.recommended', { w: spec.width, h: spec.height })}
                  {spec.maxSeconds ? ` · ${t('format.maxSeconds', { s: spec.maxSeconds })}` : ''}
                </li>
              );
            }),
          )}
        </ul>
        <p className="mt-2">{t('media.formats')}</p>
      </details>
    </Card>
  );
}

function UploadButton({
  label,
  multiple = false,
  disabled,
  onFiles,
}: {
  label: string;
  multiple?: boolean;
  disabled: boolean;
  onFiles: (files: File[]) => void;
}) {
  return (
    <label
      className={`inline-flex h-8 cursor-pointer items-center gap-2 rounded-lg border border-line bg-surface2 px-3 text-sm hover:bg-line ${disabled ? 'pointer-events-none opacity-50' : ''}`}
    >
      <ImagePlus className="size-4" aria-hidden />
      {label}
      <input
        type="file"
        className="sr-only"
        accept={MEDIA_ACCEPT}
        multiple={multiple}
        disabled={disabled}
        onChange={(e) => {
          const list = [...(e.target.files ?? [])];
          e.target.value = '';
          if (list.length) onFiles(list);
        }}
      />
    </label>
  );
}

/** Each file, and each photo as it will look on every platform (cut to the recommended size). */
function MediaList({
  files,
  content,
  platforms,
  busy,
  onRemove,
}: {
  files: SocialMediaFileView[];
  content: SocialContentView;
  platforms: SocialPlatform[];
  busy: boolean;
  onRemove: (id: string) => void;
}) {
  const t = useTranslations('socialSimple');
  if (!files.length) return <p className="text-sm text-muted">{t('media.none')}</p>;
  return (
    <ul className="flex flex-col gap-3">
      {files.map((m) => (
        <li key={m.id} className="flex flex-col gap-2 rounded-lg border border-line p-2">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate">{m.name}</span>
            {m.width && m.height ? (
              <span className="text-xs text-muted">
                {m.width}×{m.height}
              </span>
            ) : null}
            <a
              href={mediaUrl(m.id, true)}
              className="text-xs text-primary hover:underline"
              download
            >
              {t('media.original')}
            </a>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-label={t('media.remove', { name: m.name })}
              onClick={() => {
                onRemove(m.id);
              }}
            >
              <Trash2 className="size-4" aria-hidden />
            </Button>
          </div>
          {m.kind === 'video' ? (
            <video src={mediaUrl(m.id)} controls preload="metadata" className="max-h-60 rounded" />
          ) : (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {platforms.map((p) => {
                const f = platformFormat(content, p);
                if (!f) return null;
                const size = f;
                return (
                  <figure key={p} className="flex shrink-0 flex-col items-center gap-1">
                    <img
                      src={`/api/v1/social/library/media/${m.id}/preview/${p}?type=${f.type}`}
                      alt={t('media.previewAlt', { platform: PLATFORM_LABEL[p] })}
                      loading="lazy"
                      className="h-32 rounded border border-line object-contain"
                      style={{ aspectRatio: `${String(size.width)} / ${String(size.height)}` }}
                    />
                    <figcaption className="text-xs text-muted">
                      {PLATFORM_LABEL[p]} · {t(`format.type.${f.type}`)} {size.width}×{size.height}
                    </figcaption>
                  </figure>
                );
              })}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

const todayIn = (zone: string) => isoToZonedInput(new Date().toISOString(), zone).slice(0, 10);

/**
 * Where and when: accounts, places posted by hand and groups (chosen by hand or by the AI),
 * then once (date and time) or every day (from, to and the daily time), in the business's time
 * zone (Dubai by default). Every day reuses the same approved post.
 */
function PublishCard({
  options,
  content,
  onDone,
  onAccounts,
}: {
  options: SocialLibraryOptions;
  content: SocialContentView;
  onDone: () => void;
  onAccounts: () => void;
}) {
  const t = useTranslations('socialSimple');
  const toast = useToast();
  const dates = useDates();
  const qc = useQueryClient();
  const zone = options.settings.timeZone;
  const groups = useAllGroups();
  const fits = (a: SocialLibraryOptions['accounts'][number]) =>
    platformFormat(content, a.platform, a.via);
  const [accountIds, setAccountIds] = useState<string[]>(() =>
    options.accounts.filter((a) => a.publish && fits(a)).map((a) => a.id),
  );
  // A new post type drops the accounts that do not offer it.
  useEffect(() => {
    setAccountIds((ids) =>
      ids.filter((id) => {
        const a = options.accounts.find((x) => x.id === id);
        return a ? Boolean(platformFormat(content, a.platform, a.via)) : false;
      }),
    );
  }, [content, options.accounts]);
  const [destinationIds, setDestinationIds] = useState<string[]>([]);
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [groupMode, setGroupMode] = useState<'manual' | 'ai'>('manual');
  const [q, setQ] = useState('');
  const [daily, setDaily] = useState(false);
  const [date, setDate] = useState(todayIn(zone));
  const [toDate, setToDate] = useState(todayIn(zone));
  const [time, setTime] = useState('10:00');
  // Through Buffer (ADR 0070, 0071): how Buffer places the post, the X thread's later posts and
  // the Pinterest board.
  const [bufferMode, setBufferMode] = useState<BufferMode>('exact');
  const [thread, setThread] = useState<string[]>([]);
  const [boardId, setBoardId] = useState('');
  const bufferAccounts = options.accounts.filter(
    (a) => a.via === 'buffer' && accountIds.includes(a.id),
  );
  const viaBuffer = bufferAccounts.length > 0;
  const usable = useMemo(
    () => (groups.data ?? []).filter((g) => g.enabled && !g.blacklisted),
    [groups.data],
  );
  const shown = usable.filter(
    (g) => !q.trim() || g.name.toLowerCase().includes(q.trim().toLowerCase()),
  );
  const toggle = (list: string[], set: (v: string[]) => void, id: string, on: boolean) => {
    set(on ? [...new Set([...list, id])] : list.filter((x) => x !== id));
  };

  const recommend = useMutation({
    mutationFn: () =>
      api<GroupRecommendResult>('/social/group-library/recommend', {
        body: {
          contentId: content.id,
          options: {
            mode: 'ai',
            includeFacebook: true,
            includeLinkedin: true,
            minScore: null,
            maxPerCampaign: null,
            maxPer24h: null,
            maxPerBatch: null,
            excludePublished: false,
          },
        },
      }),
    onSuccess: (r) => {
      setGroupIds(r.groups.filter((g) => g.recommended).map((g) => g.destinationId));
    },
  });
  const reasons = new Map((recommend.data?.groups ?? []).map((g) => [g.destinationId, g] as const));

  const [again, setAgain] = useState(false);
  const [asThread, setAsThread] = useState(false);
  const request = (now: boolean) => ({
    contentId: content.id,
    name: null,
    kind: now ? 'now' : daily ? 'recurring' : 'once',
    accountIds,
    destinationIds: [...destinationIds, ...groupIds],
    groupIds: [],
    timeZone: zone,
    startAt: !now && !daily && date && time ? zonedInputToIso(`${date}T${time}`, zone) : null,
    recurrence:
      !now && daily
        ? {
            freq: 'daily',
            interval: 1,
            times: [time],
            weekdays: [],
            monthDays: [],
            startDate: date,
            endDate: toDate || null,
            maxRuns: null,
          }
        : null,
    providerOptions: viaBuffer
      ? {
          bufferMode,
          thread: bufferAccounts.some((a) => a.platform === 'x')
            ? thread.map((x) => x.trim()).filter(Boolean)
            : [],
          pinterestBoardId: boardId || null,
          longAsThread: asThread,
        }
      : null,
    groupOptions: groupIds.length
      ? {
          mode: groupMode,
          includeFacebook: true,
          includeLinkedin: true,
          minScore: null,
          maxPerCampaign: null,
          maxPer24h: null,
          maxPerBatch: null,
          excludePublished: false,
        }
      : null,
    allowDuplicate: again,
  });
  const nothing = accountIds.length + destinationIds.length + groupIds.length === 0;
  const endBeforeStart = daily && toDate && toDate < date;
  const timed = Boolean(date && time && !endBeforeStart);
  // What the server would refuse or change, shown while the person still edits (ADR 0074).
  const preview = useSchedulePreview(
    { ...request(false), destinationIds, groupOptions: null, allowDuplicate: false },
    accountIds.length > 0 && timed,
  );
  const duplicates = accountIds.length > 0 ? (preview.data?.duplicates ?? []) : [];
  const xAccounts = options.accounts.filter((a) => a.platform === 'x' && accountIds.includes(a.id));
  const xText = composeCaption(content);
  const xThreads = xAccounts.length > 0 && xAccounts.every((a) => a.via === 'buffer');
  const xBlocked =
    xAccounts.length > 0 && xCaptionProblem(xText, { threads: xThreads && asThread }) !== null;
  const save = useMutation({
    mutationFn: (now: boolean) =>
      api<SocialScheduleView>('/social/library/schedules', { body: request(now) }),
    onSuccess: (s) => {
      void qc.invalidateQueries({ queryKey: ['social'] });
      toast(
        s.shiftedFrom && s.startAt
          ? t('checks.shifted', { to: dates.dateTime(s.startAt) })
          : s.status === 'awaiting_approval'
            ? t('publish.savedForApproval')
            : t('publish.saved'),
        'success',
      );
      onDone();
    },
  });

  return (
    <Card className="flex flex-col gap-4">
      <h2 className="font-semibold">{t('publish.title')}</h2>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('publish.accounts')}</h3>
        {options.accounts.length === 0 ? (
          <p className="text-sm text-muted">
            {t('publish.noAccounts')}{' '}
            <button type="button" className="text-primary hover:underline" onClick={onAccounts}>
              {t('publish.connect')}
            </button>
          </p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {options.accounts.map((a) => {
              const f = fits(a);
              return (
                <li key={a.id} className="flex flex-wrap items-center gap-2">
                  <Check
                    checked={accountIds.includes(a.id)}
                    disabled={!f}
                    onChange={(on) => {
                      toggle(accountIds, setAccountIds, a.id, on);
                    }}
                    label={`${a.name} · ${PLATFORM_LABEL[a.platform]}`}
                  />
                  {f ? (
                    <Badge tone="neutral">{t(`format.type.${f.type}`)}</Badge>
                  ) : (
                    <Badge tone="neutral">{t('format.notOffered')}</Badge>
                  )}
                  {f && (!a.publish || f.support === 'assisted') ? (
                    <Badge tone="warning">{t('support.prepared')}</Badge>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        {options.destinations.filter((d) => d.enabled).length ? (
          <>
            <h3 className="mt-2 text-sm font-medium">{t('publish.places')}</h3>
            <ul className="grid gap-2 sm:grid-cols-2">
              {options.destinations
                .filter((d) => d.enabled)
                .map((d) => (
                  <li key={d.id}>
                    <Check
                      checked={destinationIds.includes(d.id)}
                      onChange={(on) => {
                        toggle(destinationIds, setDestinationIds, d.id, on);
                      }}
                      label={d.name}
                    />
                  </li>
                ))}
            </ul>
          </>
        ) : null}
      </section>

      {xAccounts.length ? (
        <XCounter text={xText} canThread={xThreads} asThread={asThread} onThread={setAsThread} />
      ) : null}

      {viaBuffer ? (
        <BufferOptions
          accounts={bufferAccounts}
          boardId={boardId}
          onBoard={setBoardId}
          mode={bufferMode}
          onMode={setBufferMode}
          thread={thread}
          onThread={setThread}
        />
      ) : null}

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('publish.groups')}</h3>
        {usable.length === 0 ? (
          <p className="text-sm text-muted">
            {t('publish.noGroups')}{' '}
            <button type="button" className="text-primary hover:underline" onClick={onAccounts}>
              {t('publish.importGroups')}
            </button>
          </p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant={groupMode === 'manual' ? 'primary' : 'secondary'}
                onClick={() => {
                  setGroupMode('manual');
                }}
              >
                {t('publish.groupsManual')}
              </Button>
              <Button
                size="sm"
                variant={groupMode === 'ai' ? 'primary' : 'secondary'}
                busy={recommend.isPending}
                onClick={() => {
                  setGroupMode('ai');
                  recommend.mutate();
                }}
              >
                <Sparkles className="size-4" aria-hidden />
                {t('publish.groupsAi')}
              </Button>
            </div>
            {recommend.data && groupMode === 'ai' ? (
              <p className="text-xs text-muted">
                {t('publish.aiPicked', { n: groupIds.length })}
                {recommend.data.aiNote ? ` ${recommend.data.aiNote}` : ''}
              </p>
            ) : null}
            <ProblemNote error={recommend.error} />
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span>{t('publish.groupsChosen', { n: groupIds.length, total: usable.length })}</span>
              <button
                type="button"
                className="text-primary hover:underline"
                onClick={() => {
                  setGroupIds([...new Set([...groupIds, ...shown.map((g) => g.id)])]);
                }}
              >
                {t('publish.selectShown')}
              </button>
              <button
                type="button"
                className="text-primary hover:underline"
                onClick={() => {
                  setGroupIds([]);
                }}
              >
                {t('publish.clear')}
              </button>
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
            <ul className="flex max-h-72 flex-col divide-y divide-line overflow-y-auto rounded-lg border border-line">
              {shown.slice(0, 500).map((g) => {
                const r = reasons.get(g.id);
                return (
                  <li key={g.id} className="flex flex-col gap-0.5 px-2 py-1.5 text-sm">
                    <div className="flex items-center gap-2">
                      <Check
                        checked={groupIds.includes(g.id)}
                        onChange={(on) => {
                          toggle(groupIds, setGroupIds, g.id, on);
                        }}
                        label={g.name}
                      />
                      <Badge tone="neutral">
                        {g.kind === 'linkedin_group' ? 'LinkedIn' : 'Facebook'}
                      </Badge>
                      {isNameOnlyGroupUrl(g.url) ? (
                        <Badge tone="warning">{t('groups.nameOnly')}</Badge>
                      ) : null}
                      {r && groupMode === 'ai' ? (
                        <Badge tone={r.recommended ? 'success' : 'neutral'}>{r.score}</Badge>
                      ) : null}
                    </div>
                    {r && groupMode === 'ai' && (r.reason ?? r.exclusion) ? (
                      <p className="ps-6 text-xs text-muted">{r.exclusion ?? r.reason}</p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            <p className="text-xs text-muted">{t('publish.groupsHow')}</p>
          </>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{t('publish.repeat')}</h3>
        <div className="flex gap-4 text-sm" role="radiogroup" aria-label={t('publish.repeat')}>
          <label className="inline-flex items-center gap-2">
            <input
              type="radio"
              className="accent-primary"
              checked={!daily}
              onChange={() => {
                setDaily(false);
              }}
            />
            {t('publish.no')}
          </label>
          <label className="inline-flex items-center gap-2">
            <input
              type="radio"
              className="accent-primary"
              checked={daily}
              onChange={() => {
                setDaily(true);
              }}
            />
            {t('publish.yes')}
          </label>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field
            label={daily ? t('publish.fromDate') : t('publish.date')}
            error={fieldError(save.error, 'startAt') ?? fieldError(save.error, 'recurrence')}
          >
            {(p) => (
              <Input
                {...p}
                type="date"
                value={date}
                min={todayIn(zone)}
                onChange={(e) => {
                  setDate(e.target.value);
                  if (toDate < e.target.value) setToDate(e.target.value);
                }}
              />
            )}
          </Field>
          {daily ? (
            <Field
              label={t('publish.toDate')}
              error={endBeforeStart ? t('publish.endBeforeStart') : undefined}
            >
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  value={toDate}
                  min={date}
                  onChange={(e) => {
                    setToDate(e.target.value);
                  }}
                />
              )}
            </Field>
          ) : null}
          <Field label={daily ? t('publish.dailyTime') : t('publish.time')}>
            {(p) => (
              <Input
                {...p}
                type="time"
                value={time}
                onChange={(e) => {
                  setTime(e.target.value);
                }}
              />
            )}
          </Field>
        </div>
        <p className="text-xs text-muted">
          {t('publish.zone', { zone })} {daily ? t('publish.sameEveryDay') : ''}
        </p>
      </section>

      {accountIds.length ? (
        <ScheduleChecks preview={preview.data} again={again} onAgain={setAgain} />
      ) : null}
      {fieldError(save.error, 'captions') ? (
        <p className="text-sm text-danger">{fieldError(save.error, 'captions')}</p>
      ) : null}
      {fieldError(save.error, 'accountIds') ? (
        <p className="text-sm text-danger">{fieldError(save.error, 'accountIds')}</p>
      ) : null}
      <ProblemNote error={save.error} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="secondary"
          disabled={nothing || save.isPending || xBlocked || (duplicates.length > 0 && !again)}
          onClick={() => {
            save.mutate(true);
          }}
        >
          <Send className="size-4" aria-hidden />
          {t('publish.now')}
        </Button>
        <Button
          busy={save.isPending}
          disabled={nothing || !timed || xBlocked || (duplicates.length > 0 && !again)}
          onClick={() => {
            save.mutate(false);
          }}
        >
          {daily ? t('publish.saveDaily') : t('publish.save')}
        </Button>
      </div>
    </Card>
  );
}
