'use client';

import type {
  SocialPlanView,
  SocialPostsView,
  SocialPostStatus,
  SocialPostTargetView,
  SocialPostView,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarRange,
  Check,
  ExternalLink,
  ImageOff,
  ImageUp,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { ApiError, api, upload } from '@/lib/api';
import { isoToZonedInput, useDates, zonedInputToIso } from '@/lib/format';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { Field, Input } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { Switch } from '../ui/switch';
import { PlatformIcon } from './platform';

type Tab = 'waiting' | 'upcoming' | 'done' | 'all';

const TONE: Record<SocialPostStatus, 'neutral' | 'success' | 'warning' | 'danger' | 'primary'> = {
  generating: 'neutral',
  draft_failed: 'danger',
  awaiting_approval: 'warning',
  scheduled: 'primary',
  publishing: 'primary',
  published: 'success',
  partly_published: 'warning',
  failed: 'danger',
  rejected: 'neutral',
  manual: 'neutral',
};

const EDITABLE: ReadonlySet<SocialPostStatus> = new Set([
  'awaiting_approval',
  'draft_failed',
  'rejected',
]);

/** Photo formats people may upload for a post (the server checks the content too). */
const PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp';

function photoForm(file: File, version: number): FormData {
  const form = new FormData();
  form.set('version', String(version));
  form.set('file', file);
  return form;
}

function fieldError(error: unknown, path: string): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  return error.problem.errors?.find((e) => e.path === path)?.message;
}

/**
 * AI social posts (ADR 0047): the AI drafts a caption per platform and an image cut to each
 * platform's size; an approver checks it, and the CRM publishes it at its time.
 */
export function SocialPostsPage() {
  const t = useTranslations('socialPosts');
  const [tab, setTab] = useState<Tab>('waiting');
  const [creating, setCreating] = useState(false);
  const posts = useQuery({
    queryKey: ['social', 'posts', tab],
    queryFn: () => api<SocialPostsView>(`/social/posts?status=${tab}`),
  });
  const data = posts.data;

  return (
    <Page
      title={t('title')}
      permission={['social_post.create', 'social_post.approve']}
      actions={
        data?.can.create ? (
          <Button
            onClick={() => {
              setCreating(true);
            }}
          >
            <Sparkles className="size-4" aria-hidden />
            {t('new')}
          </Button>
        ) : null
      }
    >
      <p className="-mt-3 text-sm text-muted">{t('help')}</p>
      {data && !data.aiReady.text ? (
        <Card className="flex flex-wrap items-center justify-between gap-3 border-warning">
          <p className="text-sm">{t('aiNotReady')}</p>
          <Link href="/settings/social" className="text-sm font-medium text-link">
            {t('openSettings')}
          </Link>
        </Card>
      ) : null}
      {data && data.accounts.length === 0 ? (
        <Card className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm">{t('noAccounts')}</p>
          <Link href="/settings/social" className="text-sm font-medium text-link">
            {t('openSettings')}
          </Link>
        </Card>
      ) : null}
      <div
        role="tablist"
        className="inline-flex flex-wrap gap-1 rounded-lg border border-line bg-surface2 p-1"
      >
        {(['waiting', 'upcoming', 'done', 'all'] as const).map((k) => (
          <button
            key={k}
            role="tab"
            type="button"
            aria-selected={tab === k}
            onClick={() => {
              setTab(k);
            }}
            className={cn(
              'rounded-md px-3 py-1.5 text-sm',
              tab === k ? 'bg-surface font-medium shadow-sm' : 'text-muted',
            )}
          >
            {t(`tab.${k}`)}
          </button>
        ))}
      </div>
      {posts.isPending ? (
        <Spinner label={t('loading')} />
      ) : posts.error ? (
        <ProblemNote error={posts.error} />
      ) : posts.data.posts.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted">{t('empty')}</p>
      ) : (
        <div className="flex flex-col gap-4">
          {posts.data.posts.map((p) => (
            <PostCard key={p.id} post={p} can={posts.data.can} />
          ))}
        </div>
      )}
      {data ? <PlansCard data={data} /> : null}
      {creating && data ? (
        <NewPostDialog
          accounts={data.accounts}
          aiPhotos={data.aiReady.image}
          onClose={() => {
            setCreating(false);
          }}
        />
      ) : null}
    </Page>
  );
}

function PostCard({ post, can }: { post: SocialPostView; can: SocialPostsView['can'] }) {
  const t = useTranslations('socialPosts');
  const d = useDates();
  const qc = useQueryClient();
  const toast = useToast();
  const [captions, setCaptions] = useState<Record<string, string>>({});
  const [rejecting, setRejecting] = useState(false);
  const editable = EDITABLE.has(post.status);
  const dirty = Object.keys(captions).length > 0;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['social'] });
  };
  const save = useMutation({
    mutationFn: () =>
      api(`/social/posts/${post.id}`, {
        method: 'PATCH',
        body: {
          version: post.version,
          captions: Object.entries(captions).map(([targetId, caption]) => ({ targetId, caption })),
        },
      }),
    onSuccess: () => {
      setCaptions({});
      toast(t('saved'), 'success');
      refresh();
    },
  });
  const approve = useMutation({
    mutationFn: () =>
      api(`/social/posts/${post.id}/decision`, {
        method: 'POST',
        body: { version: post.version, decision: 'approve' },
      }),
    onSuccess: () => {
      toast(t('approved'), 'success');
      refresh();
    },
  });
  const again = useMutation({
    mutationFn: () =>
      api(`/social/posts/${post.id}/regenerate`, {
        method: 'POST',
        body: { version: post.version },
      }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => api(`/social/posts/${post.id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  const submit = useMutation({
    mutationFn: () =>
      api(`/social/posts/${post.id}`, {
        method: 'PATCH',
        body: {
          version: post.version,
          submit: true,
          captions: Object.entries(captions).map(([targetId, caption]) => ({ targetId, caption })),
        },
      }),
    onSuccess: () => {
      setCaptions({});
      toast(t('submitted'), 'success');
      refresh();
    },
  });
  const fileInput = useRef<HTMLInputElement>(null);
  const photo = useMutation({
    mutationFn: (file: File) =>
      upload<SocialPostView>(`/social/posts/${post.id}/photo`, photoForm(file, post.version)),
    onSuccess: () => {
      toast(t('photoSaved'), 'success');
      refresh();
    },
  });
  const unphoto = useMutation({
    mutationFn: () =>
      api(`/social/posts/${post.id}/photo?version=${String(post.version)}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  const photoEditable = can.create && (editable || post.status === 'generating');
  const hasPhoto = post.targets.some((tg) => tg.hasImage);
  const error =
    save.error ??
    approve.error ??
    again.error ??
    remove.error ??
    submit.error ??
    photo.error ??
    unphoto.error;

  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-medium" dir="auto">
            {post.brief}
          </p>
          <p className="mt-1 text-xs text-muted">
            {t('goesOut', { when: d.dateTime(post.scheduledFor) })}
            {post.planName ? ` · ${t('fromPlan', { plan: post.planName })}` : ''}
            {post.createdBy ? ` · ${t('askedBy', { name: post.createdBy })}` : ''}
            {post.decidedBy && post.decidedAt
              ? ` · ${post.status === 'rejected' ? t('rejectedBy', { name: post.decidedBy }) : t('approvedBy', { name: post.decidedBy })}`
              : ''}
          </p>
        </div>
        <Badge tone={TONE[post.status]}>{t(`status.${post.status}`)}</Badge>
      </div>
      {post.status === 'generating' ? (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Spinner /> {t('generating')}
        </p>
      ) : null}
      {post.error && (post.status === 'draft_failed' || post.status === 'generating') ? (
        <p className="text-sm text-danger" role="alert">
          {post.error}
        </p>
      ) : null}
      {post.error && post.status === 'awaiting_approval' ? (
        <p className="rounded-md border border-warning px-3 py-2 text-sm" role="status">
          {post.error}
        </p>
      ) : null}
      {post.status === 'draft_failed' && can.create && !post.error?.includes('draft is kept') ? (
        <p className="text-sm text-muted">{t('finishByHand')}</p>
      ) : null}
      {post.rejectReason ? (
        <p className="text-sm text-muted">
          {t('reason')}: {post.rejectReason}
        </p>
      ) : null}
      {post.status !== 'generating' ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {post.targets.map((tg) => (
            <TargetCard
              key={tg.id}
              target={tg}
              editable={editable && (can.create || can.approve)}
              value={captions[tg.id] ?? tg.caption}
              onChange={(v) => {
                setCaptions((c) => ({ ...c, [tg.id]: v }));
              }}
            />
          ))}
        </div>
      ) : null}
      {error ? <ProblemNote error={error} /> : null}
      <div className="flex flex-wrap justify-end gap-2">
        {photoEditable ? (
          <>
            <input
              ref={fileInput}
              type="file"
              accept={PHOTO_ACCEPT}
              className="sr-only"
              aria-label={t('uploadPhoto')}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) photo.mutate(f);
              }}
            />
            <Button
              variant="ghost"
              busy={photo.isPending}
              disabled={dirty}
              onClick={() => {
                fileInput.current?.click();
              }}
            >
              <ImageUp className="size-4" aria-hidden />
              {hasPhoto ? t('replacePhoto') : t('uploadPhoto')}
            </Button>
            {hasPhoto ? (
              <Button
                variant="ghost"
                busy={unphoto.isPending}
                disabled={dirty}
                onClick={() => {
                  unphoto.mutate();
                }}
              >
                <ImageOff className="size-4" aria-hidden />
                {t('removePhoto')}
              </Button>
            ) : null}
          </>
        ) : null}
        {editable && dirty ? (
          <Button
            variant="secondary"
            busy={save.isPending}
            onClick={() => {
              save.mutate();
            }}
          >
            <Pencil className="size-4" aria-hidden />
            {t('saveEdits')}
          </Button>
        ) : null}
        {can.create && (editable || post.status === 'generating') ? (
          <Button
            variant="ghost"
            busy={remove.isPending}
            onClick={() => {
              remove.mutate();
            }}
          >
            <Trash2 className="size-4" aria-hidden />
            {t('delete')}
          </Button>
        ) : null}
        {can.create && editable ? (
          <Button
            variant="ghost"
            busy={again.isPending}
            onClick={() => {
              again.mutate();
            }}
          >
            <RefreshCw className="size-4" aria-hidden />
            {t('makeAgain')}
          </Button>
        ) : null}
        {can.create && post.status === 'draft_failed' ? (
          <Button
            variant="secondary"
            busy={submit.isPending}
            onClick={() => {
              submit.mutate();
            }}
          >
            <Send className="size-4" aria-hidden />
            {t('submitForApproval')}
          </Button>
        ) : null}
        {can.approve && (post.status === 'awaiting_approval' || post.status === 'scheduled') ? (
          <Button
            variant="secondary"
            onClick={() => {
              setRejecting(true);
            }}
          >
            <X className="size-4" aria-hidden />
            {post.status === 'scheduled' ? t('stop') : t('reject')}
          </Button>
        ) : null}
        {can.approve && post.status === 'awaiting_approval' ? (
          <Button
            busy={approve.isPending}
            disabled={dirty}
            onClick={() => {
              approve.mutate();
            }}
          >
            <Check className="size-4" aria-hidden />
            {t('approve')}
          </Button>
        ) : null}
      </div>
      {rejecting ? (
        <RejectDialog
          post={post}
          onClose={() => {
            setRejecting(false);
          }}
        />
      ) : null}
    </Card>
  );
}

function TargetCard({
  target,
  editable,
  value,
  onChange,
}: {
  target: SocialPostTargetView;
  editable: boolean;
  value: string;
  onChange: (v: string) => void;
}) {
  const t = useTranslations('socialPosts');
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line p-2">
      <div className="flex items-center gap-2 text-sm">
        <PlatformIcon platform={target.platform} className="size-5" />
        <span className="min-w-0 flex-1 truncate font-medium" dir="auto">
          {target.accountName}
        </span>
        {target.status === 'published' ? (
          target.url ? (
            <a
              href={target.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs text-link"
            >
              <ExternalLink className="size-3.5" aria-hidden />
              {t('view')}
            </a>
          ) : (
            <Badge tone="success">{t('target.published')}</Badge>
          )
        ) : target.status === 'failed' ? (
          <Badge tone="danger">{t('target.failed')}</Badge>
        ) : null}
      </div>
      {target.hasImage ? (
        <img
          src={`/api/v1/social/targets/${target.id}/image`}
          alt={t('imageAlt', { platform: target.accountName })}
          width={target.width ?? undefined}
          height={target.height ?? undefined}
          className="h-auto w-full rounded-md border border-line bg-surface2 object-contain"
          loading="lazy"
        />
      ) : null}
      {target.width && target.height ? (
        <p className="flex items-center gap-2 text-xs text-muted">
          <span dir="ltr">
            {target.width} × {target.height}
          </span>
          {target.ownPhoto ? <Badge tone="neutral">{t('ownPhoto')}</Badge> : null}
        </p>
      ) : null}
      {editable ? (
        <>
          <textarea
            aria-label={t('captionFor', { account: target.accountName })}
            value={value}
            dir="auto"
            rows={6}
            onChange={(e) => {
              onChange(e.target.value);
            }}
            className="w-full resize-y rounded-lg border border-line bg-surface px-2 py-1.5 text-sm focus:border-primary focus:outline-none"
          />
          <p
            className={cn(
              'text-end text-xs',
              value.length > target.captionMax ? 'text-danger' : 'text-muted',
            )}
          >
            {value.length} / {target.captionMax}
          </p>
        </>
      ) : (
        <p className="whitespace-pre-wrap text-sm" dir="auto">
          {target.caption}
        </p>
      )}
      {target.error ? <p className="text-xs text-danger">{target.error}</p> : null}
    </div>
  );
}

function RejectDialog({ post, onClose }: { post: SocialPostView; onClose: () => void }) {
  const t = useTranslations('socialPosts');
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const reject = useMutation({
    mutationFn: () =>
      api(`/social/posts/${post.id}/decision`, {
        method: 'POST',
        body: { version: post.version, decision: 'reject', ...(reason ? { reason } : {}) },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['social'] });
      onClose();
    },
  });
  return (
    <Dialog
      open
      title={post.status === 'scheduled' ? t('stopTitle') : t('rejectTitle')}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <Field label={t('reasonOptional')}>
        {(p) => (
          <Input
            {...p}
            value={reason}
            maxLength={500}
            onChange={(e) => {
              setReason(e.target.value);
            }}
          />
        )}
      </Field>
      {reject.error ? <ProblemNote error={reject.error} /> : null}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          {t('cancel')}
        </Button>
        <Button
          variant="danger"
          busy={reject.isPending}
          onClick={() => {
            reject.mutate();
          }}
        >
          {post.status === 'scheduled' ? t('stop') : t('reject')}
        </Button>
      </div>
    </Dialog>
  );
}

function AccountPicker({
  accounts,
  value,
  onChange,
  error,
}: {
  accounts: SocialPostsView['accounts'];
  value: string[];
  onChange: (v: string[]) => void;
  error?: string | undefined;
}) {
  const t = useTranslations('socialPosts');
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-sm font-medium">{t('accounts')}</legend>
      {accounts.map((a) => (
        <label key={a.id} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4"
            checked={value.includes(a.id)}
            onChange={(e) => {
              onChange(e.target.checked ? [...value, a.id] : value.filter((x) => x !== a.id));
            }}
          />
          <PlatformIcon platform={a.platform} className="size-5" />
          <span dir="auto">{a.name}</span>
        </label>
      ))}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
    </fieldset>
  );
}

type PhotoChoice = 'own' | 'ai' | 'none';

function NewPostDialog({
  accounts,
  aiPhotos,
  onClose,
}: {
  accounts: SocialPostsView['accounts'];
  /** AI photos are on and their key is saved. */
  aiPhotos: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('socialPosts');
  const d = useDates();
  const qc = useQueryClient();
  const toast = useToast();
  const [brief, setBrief] = useState('');
  const [picked, setPicked] = useState<string[]>(accounts.map((a) => a.id));
  const [when, setWhen] = useState(() =>
    isoToZonedInput(new Date(Date.now() + 24 * 3_600_000).toISOString(), d.timeZone).slice(0, 16),
  );
  const [photoChoice, setPhotoChoice] = useState<PhotoChoice>(aiPhotos ? 'ai' : 'own');
  const [file, setFile] = useState<File | null>(null);
  const create = useMutation({
    mutationFn: async () => {
      const post = await api<SocialPostView>('/social/posts', {
        method: 'POST',
        body: {
          brief,
          accountIds: picked,
          scheduledFor: zonedInputToIso(when, d.timeZone),
          withImage: photoChoice === 'ai',
        },
      });
      if (photoChoice === 'own' && file) {
        try {
          await upload<SocialPostView>(
            `/social/posts/${post.id}/photo`,
            photoForm(file, post.version),
          );
        } catch {
          // The post is saved; the photo can be uploaded again from its card.
          toast(t('photoFailed'), 'danger');
        }
      }
    },
    onSuccess: () => {
      toast(t('requested'), 'success');
      void qc.invalidateQueries({ queryKey: ['social'] });
      onClose();
    },
  });
  return (
    <Dialog
      open
      title={t('new')}
      description={t('newHelp')}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <Field label={t('brief')} hint={t('briefHint')} error={fieldError(create.error, 'brief')}>
          {(p) => (
            <textarea
              {...p}
              required
              rows={4}
              maxLength={2000}
              dir="auto"
              value={brief}
              onChange={(e) => {
                setBrief(e.target.value);
              }}
              className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none"
            />
          )}
        </Field>
        <AccountPicker
          accounts={accounts}
          value={picked}
          onChange={setPicked}
          error={fieldError(create.error, 'accountIds')}
        />
        <Field
          label={t('when')}
          hint={t('whenHint', { zone: d.timeZone })}
          error={fieldError(create.error, 'scheduledFor')}
        >
          {(p) => (
            <Input
              {...p}
              type="datetime-local"
              required
              value={when}
              onChange={(e) => {
                setWhen(e.target.value);
              }}
            />
          )}
        </Field>
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-medium">{t('photo')}</legend>
          {(['own', 'ai', 'none'] as const).map((c) => (
            <label key={c} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="photo"
                className="size-4"
                value={c}
                checked={photoChoice === c}
                disabled={c === 'ai' && !aiPhotos}
                onChange={() => {
                  setPhotoChoice(c);
                }}
              />
              <span className={c === 'ai' && !aiPhotos ? 'text-muted' : undefined}>
                {t(`photoChoice.${c}`)}
              </span>
            </label>
          ))}
          {!aiPhotos ? <p className="text-xs text-muted">{t('aiPhotosOff')}</p> : null}
          {fieldError(create.error, 'withImage') ? (
            <p className="text-sm text-danger">{fieldError(create.error, 'withImage')}</p>
          ) : null}
        </fieldset>
        {photoChoice === 'own' ? (
          <Field label={t('photoFile')} hint={t('photoFileHint')}>
            {(p) => (
              <input
                {...p}
                type="file"
                required
                accept={PHOTO_ACCEPT}
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                }}
                className="text-sm"
              />
            )}
          </Field>
        ) : null}
        {create.error &&
        !(create.error instanceof ApiError && create.error.problem.errors?.length) ? (
          <ProblemNote error={create.error} />
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button type="submit" busy={create.isPending}>
            <Sparkles className="size-4" aria-hidden />
            {t('create')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// ───────────── Plans ─────────────

function PlansCard({ data }: { data: SocialPostsView }) {
  const t = useTranslations('socialPosts');
  const d = useDates();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<SocialPlanView | 'new' | null>(null);
  const plans = useQuery({
    queryKey: ['social', 'plans'],
    queryFn: () => api<SocialPlanView[]>('/social/plans'),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/social/plans/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['social', 'plans'] });
    },
  });
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <CalendarRange className="size-5" aria-hidden />
            {t('plansTitle')}
          </h2>
          <p className="mt-1 text-sm text-muted">{t('plansHelp')}</p>
        </div>
        {data.can.create && data.accounts.length ? (
          <Button
            variant="secondary"
            onClick={() => {
              setEditing('new');
            }}
          >
            <Plus className="size-4" aria-hidden />
            {t('newPlan')}
          </Button>
        ) : null}
      </div>
      {plans.isPending ? (
        <Spinner label={t('loading')} />
      ) : plans.error ? (
        <ProblemNote error={plans.error} />
      ) : plans.data.length === 0 ? (
        <p className="text-sm text-muted">{t('noPlans')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {plans.data.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <span className="min-w-0 flex-1">
                <span className="font-medium" dir="auto">
                  {p.name}
                </span>
                <span className="block text-xs text-muted">
                  {p.weekdays.map((w) => t(`weekday.${String(w)}`)).join(', ')} · {p.timeOfDay} (
                  {p.timeZone}) · {t('topicsCount', { n: p.topics.length })}
                  {p.nextSlotAt ? ` · ${t('next', { when: d.dateTime(p.nextSlotAt) })}` : ''}
                </span>
              </span>
              <Badge tone={p.enabled ? 'success' : 'neutral'}>
                {p.enabled ? t('planOn') : t('planOff')}
              </Badge>
              {data.can.create ? (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setEditing(p);
                    }}
                  >
                    <Pencil className="size-4" aria-hidden />
                    {t('edit')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    busy={remove.isPending && remove.variables === p.id}
                    onClick={() => {
                      remove.mutate(p.id);
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                    {t('delete')}
                  </Button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <PlanDialog
          plan={editing === 'new' ? null : editing}
          accounts={data.accounts}
          onClose={() => {
            setEditing(null);
          }}
        />
      ) : null}
    </Card>
  );
}

function PlanDialog({
  plan,
  accounts,
  onClose,
}: {
  plan: SocialPlanView | null;
  accounts: SocialPostsView['accounts'];
  onClose: () => void;
}) {
  const t = useTranslations('socialPosts');
  const d = useDates();
  const qc = useQueryClient();
  const [name, setName] = useState(plan?.name ?? '');
  const [enabled, setEnabled] = useState(plan?.enabled ?? true);
  const [weekdays, setWeekdays] = useState<number[]>(plan?.weekdays ?? [1, 3, 5]);
  const [timeOfDay, setTime] = useState(plan?.timeOfDay ?? '10:00');
  const [timeZone, setZone] = useState(plan?.timeZone ?? d.timeZone);
  const [picked, setPicked] = useState<string[]>(plan?.accountIds ?? accounts.map((a) => a.id));
  const [topics, setTopics] = useState((plan?.topics ?? []).join('\n'));
  const [withImage, setWithImage] = useState(plan?.withImage ?? true);
  const save = useMutation({
    mutationFn: () =>
      api(plan ? `/social/plans/${plan.id}` : '/social/plans', {
        method: plan ? 'PUT' : 'POST',
        body: {
          name,
          enabled,
          weekdays,
          timeOfDay,
          timeZone,
          accountIds: picked,
          topics: topics
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean),
          withImage,
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['social', 'plans'] });
      onClose();
    },
  });
  return (
    <Dialog
      open
      title={plan ? t('editPlan') : t('newPlan')}
      description={t('planDialogHelp')}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t('planName')} error={fieldError(save.error, 'name')}>
          {(p) => (
            <Input
              {...p}
              required
              maxLength={100}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          )}
        </Field>
        <fieldset>
          <legend className="mb-1 text-sm font-medium">{t('days')}</legend>
          <div className="flex flex-wrap gap-1">
            {[0, 1, 2, 3, 4, 5, 6].map((w) => (
              <label
                key={w}
                className={cn(
                  'cursor-pointer rounded-md border border-line px-2 py-1 text-sm',
                  weekdays.includes(w) && 'bg-primary text-primary-fg',
                )}
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={weekdays.includes(w)}
                  onChange={(e) => {
                    setWeekdays((v) => (e.target.checked ? [...v, w] : v.filter((x) => x !== w)));
                  }}
                />
                {t(`weekday.${String(w)}`)}
              </label>
            ))}
          </div>
          {fieldError(save.error, 'weekdays') ? (
            <p className="text-sm text-danger">{fieldError(save.error, 'weekdays')}</p>
          ) : null}
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('time')} error={fieldError(save.error, 'timeOfDay')}>
            {(p) => (
              <Input
                {...p}
                type="time"
                required
                value={timeOfDay}
                onChange={(e) => {
                  setTime(e.target.value);
                }}
              />
            )}
          </Field>
          <Field label={t('timeZone')} error={fieldError(save.error, 'timeZone')}>
            {(p) => (
              <Input
                {...p}
                required
                dir="ltr"
                value={timeZone}
                onChange={(e) => {
                  setZone(e.target.value);
                }}
              />
            )}
          </Field>
        </div>
        <AccountPicker
          accounts={accounts}
          value={picked}
          onChange={setPicked}
          error={fieldError(save.error, 'accountIds')}
        />
        <Field label={t('topics')} hint={t('topicsHint')} error={fieldError(save.error, 'topics')}>
          {(p) => (
            <textarea
              {...p}
              rows={6}
              dir="auto"
              value={topics}
              onChange={(e) => {
                setTopics(e.target.value);
              }}
              className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none"
            />
          )}
        </Field>
        <label className="flex items-center justify-between gap-3 text-sm">
          {t('withImage')}
          <Switch checked={withImage} onCheckedChange={setWithImage} label={t('withImage')} />
        </label>
        <label className="flex items-center justify-between gap-3 text-sm">
          {t('planOn')}
          <Switch checked={enabled} onCheckedChange={setEnabled} label={t('planOn')} />
        </label>
        {save.error && !(save.error instanceof ApiError && save.error.problem.errors?.length) ? (
          <ProblemNote error={save.error} />
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button type="submit" busy={save.isPending}>
            {t('savePlan')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
