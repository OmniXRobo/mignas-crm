'use client';

import {
  type ChannelOption,
  TEMPLATE_LANGUAGES,
  type TemplateButtonDraft,
  type TemplateDraft,
  type TemplateList,
  type TemplateView,
  templateVariables,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Phone,
  Plus,
  RefreshCw,
  Reply,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, upload } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { STATUS_TONE } from '../inbox/templates';
import { Page } from '../staff-shell';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

type HeaderKind = 'none' | 'text' | 'image' | 'video' | 'document';

const HEADER_ACCEPT: Record<'image' | 'video' | 'document', string> = {
  image: 'image/jpeg,image/png',
  video: 'video/mp4',
  document: 'application/pdf',
};

/**
 * The business's WhatsApp templates: what Meta approved, what is waiting, and why one was
 * rejected. Managers write new ones here and send them to Meta for approval (ADR 0040).
 */
export function TemplatesPage() {
  const t = useTranslations('templates');
  const ti = useTranslations('inbox');
  const me = useMe();
  const dates = useDates();
  const qc = useQueryClient();
  const channels = useQuery({
    queryKey: ['inbox', 'channels'],
    queryFn: () => api<ChannelOption[]>('/inbox/channels'),
  });
  const [channelId, setChannelId] = useState('');
  const channel = channelId || channels.data?.[0]?.id || '';
  const key = ['templates', channel];
  const list = useQuery({
    queryKey: key,
    queryFn: () => api<TemplateList>(`/inbox/channels/${channel}/templates`),
    enabled: !!channel,
  });
  const refresh = useMutation({
    mutationFn: () =>
      api<TemplateList>(`/inbox/channels/${channel}/templates/sync`, { method: 'POST' }),
    onSuccess: (l) => {
      qc.setQueryData(key, l);
    },
  });
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState<TemplateView | null>(null);
  const canSubmit = me.can('template.submit');

  if (editing && channel)
    return (
      <Page title={t('newTitle')} permission="conversation.reply">
        <TemplateBuilder
          channelId={channel}
          onDone={(created) => {
            setEditing(false);
            if (created) void qc.invalidateQueries({ queryKey: ['templates'] });
            void qc.invalidateQueries({ queryKey: ['inbox', 'templates'] });
          }}
        />
      </Page>
    );

  return (
    <Page
      title={t('title')}
      permission="conversation.reply"
      actions={
        <div className="flex gap-2">
          <Button
            variant="secondary"
            busy={refresh.isPending}
            disabled={!channel}
            onClick={() => {
              refresh.mutate();
            }}
          >
            <RefreshCw className="size-4" aria-hidden />
            {t('refresh')}
          </Button>
          {canSubmit ? (
            <Button
              disabled={!channel}
              onClick={() => {
                setEditing(true);
              }}
            >
              <Plus className="size-4" aria-hidden />
              {t('new')}
            </Button>
          ) : null}
        </div>
      }
    >
      <p className="-mt-3 text-sm text-muted">{t('help')}</p>
      {channels.isPending ? (
        <Spinner label={t('loading')} />
      ) : channels.error ? (
        <ProblemNote error={channels.error} />
      ) : !channels.data.length ? (
        <Card className="text-sm text-muted">{t('noNumbers')}</Card>
      ) : (
        <>
          {channels.data.length > 1 ? (
            <label className="flex items-center gap-2 text-sm">
              <span className="text-muted">{t('number')}</span>
              <Select
                className="h-10 w-auto"
                value={channel}
                onChange={(e) => {
                  setChannelId(e.target.value);
                }}
              >
                {channels.data.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.displayPhone ? ` (${c.displayPhone})` : ''}
                  </option>
                ))}
              </Select>
            </label>
          ) : null}
          <ProblemNote error={refresh.error} />
          {list.data ? (
            <p className="text-sm text-muted">
              {list.data.syncError
                ? ti('templatesSyncFailed', { error: list.data.syncError })
                : list.data.syncedAt
                  ? ti('templatesSyncedAt', { when: dates.relative(list.data.syncedAt) })
                  : ti('templatesNeverSynced')}
            </p>
          ) : null}
          {list.isPending ? (
            <Spinner label={t('loading')} />
          ) : list.error ? (
            <ProblemNote error={list.error} />
          ) : !list.data.templates.length ? (
            <Card className="text-center text-sm text-muted">{t('empty')}</Card>
          ) : (
            <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-sm">
              {list.data.templates.map((x) => (
                <button
                  key={x.id}
                  type="button"
                  onClick={() => {
                    setOpen(x);
                  }}
                  className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-start hover:bg-surface2"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{x.name}</span>
                    <span className="block truncate text-sm text-muted" dir="auto">
                      {bodyText(x)}
                    </span>
                  </span>
                  <span className="text-xs text-muted">
                    {x.language} · {ti(`templateCategory_${categoryKey(x.category)}`)}
                  </span>
                  <Badge tone={STATUS_TONE[x.status]}>{ti(`templateStatus_${x.status}`)}</Badge>
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {open ? (
        <TemplateDetail
          template={open}
          canDelete={canSubmit}
          onClose={() => {
            setOpen(null);
          }}
          onDeleted={() => {
            setOpen(null);
            void qc.invalidateQueries({ queryKey: ['templates'] });
            void qc.invalidateQueries({ queryKey: ['inbox', 'templates'] });
          }}
        />
      ) : null}
    </Page>
  );
}

function categoryKey(c: string): 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' {
  return c === 'MARKETING' || c === 'AUTHENTICATION' ? c : 'UTILITY';
}

function bodyText(x: TemplateView): string {
  return x.components.find((c) => c.type.toUpperCase() === 'BODY')?.text ?? '';
}

function TemplateDetail({
  template: x,
  canDelete,
  onClose,
  onDeleted,
}: {
  template: TemplateView;
  canDelete: boolean;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const t = useTranslations('templates');
  const ti = useTranslations('inbox');
  const tc = useTranslations('common');
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const del = useMutation({
    mutationFn: () => api(`/inbox/templates/${x.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast(t('deleted', { name: x.name }));
      onDeleted();
    },
  });
  const header = x.components.find((c) => c.type.toUpperCase() === 'HEADER');
  const footer = x.components.find((c) => c.type.toUpperCase() === 'FOOTER');
  const buttons = x.components.find((c) => c.type.toUpperCase() === 'BUTTONS')?.buttons ?? [];
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={x.name}
      description={`${x.language} · ${ti(`templateCategory_${categoryKey(x.category)}`)}`}
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-2">
          <Badge tone={STATUS_TONE[x.status]}>{ti(`templateStatus_${x.status}`)}</Badge>
        </div>
        {x.reason ? (
          <p className="rounded-lg bg-surface2 p-3 text-sm">
            <span className="font-medium">{t('reason')}</span> {x.reason}
          </p>
        ) : null}
        <Preview
          header={
            header
              ? header.format?.toUpperCase() === 'TEXT'
                ? { kind: 'text', text: header.text ?? '' }
                : { kind: headerKind(header.format) }
              : null
          }
          body={bodyText(x)}
          footer={footer?.text ?? ''}
          buttons={buttons.map((b) => ({ type: b.type.toUpperCase(), text: b.text ?? '' }))}
        />
        <ProblemNote error={del.error} />
        <div className="flex justify-between gap-2">
          {canDelete ? (
            confirm ? (
              <div className="flex flex-col gap-2">
                <p className="text-sm text-danger">{t('deleteConfirm', { name: x.name })}</p>
                <div className="flex gap-2">
                  <Button
                    variant="danger"
                    busy={del.isPending}
                    onClick={() => {
                      del.mutate();
                    }}
                  >
                    {t('deleteYes')}
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setConfirm(false);
                    }}
                  >
                    {tc('cancel')}
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                variant="ghost"
                className="text-danger"
                onClick={() => {
                  setConfirm(true);
                }}
              >
                <Trash2 className="size-4" aria-hidden />
                {t('delete')}
              </Button>
            )
          ) : (
            <span />
          )}
          {!confirm ? (
            <Button variant="secondary" onClick={onClose}>
              {tc('close')}
            </Button>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}

function headerKind(format: string | undefined): 'image' | 'video' | 'document' {
  const f = format?.toUpperCase();
  return f === 'VIDEO' ? 'video' : f === 'DOCUMENT' ? 'document' : 'image';
}

/** A WhatsApp-style bubble showing how the template will look. */
function Preview({
  header,
  body,
  footer,
  buttons,
  fileUrl,
  examples = {},
}: {
  header: { kind: 'text'; text: string } | { kind: 'image' | 'video' | 'document' } | null;
  body: string;
  footer: string;
  buttons: { type: string; text: string }[];
  fileUrl?: string | null;
  examples?: Record<string, string>;
}) {
  const t = useTranslations('templates');
  const shown = body.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/g, (m, v: string) => examples[v] || m);
  const Icon = { image: ImageIcon, video: Video, document: FileText } as const;
  return (
    <div className="rounded-xl bg-wall p-4">
      <div className="max-w-80 overflow-hidden rounded-lg bg-bubble-in text-sm shadow-sm">
        {header?.kind === 'text' ? (
          <p className="px-3 pt-2 font-semibold" dir="auto">
            {header.text}
          </p>
        ) : header ? (
          fileUrl && header.kind === 'image' ? (
            <img src={fileUrl} alt="" className="max-h-48 w-full object-cover" />
          ) : (
            <div className="flex h-28 items-center justify-center bg-surface2 text-muted">
              {(() => {
                const I = Icon[header.kind];
                return <I className="size-8" aria-hidden />;
              })()}
            </div>
          )
        ) : null}
        <p className="px-3 py-2 break-words whitespace-pre-wrap" dir="auto">
          {shown || <span className="text-muted">{t('previewEmpty')}</span>}
        </p>
        {footer ? (
          <p className="px-3 pb-2 text-xs text-muted" dir="auto">
            {footer}
          </p>
        ) : null}
        {buttons.length ? (
          <div className="divide-y divide-line border-t border-line">
            {buttons.map((b, i) => (
              <div
                key={i}
                className="flex items-center justify-center gap-2 py-2 text-link"
                dir="auto"
              >
                {b.type === 'URL' ? (
                  <ExternalLink className="size-4" aria-hidden />
                ) : b.type === 'PHONE_NUMBER' ? (
                  <Phone className="size-4" aria-hidden />
                ) : (
                  <Reply className="size-4" aria-hidden />
                )}
                {b.text || '…'}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function TemplateBuilder({
  channelId,
  onDone,
}: {
  channelId: string;
  onDone: (created: boolean) => void;
}) {
  const t = useTranslations('templates');
  const tc = useTranslations('common');
  const toast = useToast();
  const [name, setName] = useState('');
  const [language, setLanguage] = useState<(typeof TEMPLATE_LANGUAGES)[number]>('en');
  const [category, setCategory] = useState<'MARKETING' | 'UTILITY'>('UTILITY');
  const [headerKind, setHeaderKind] = useState<HeaderKind>('none');
  const [headerText, setHeaderText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [body, setBody] = useState('');
  const [examples, setExamples] = useState<Record<string, string>>({});
  const [footer, setFooter] = useState('');
  const [buttons, setButtons] = useState<TemplateButtonDraft[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const vars = useMemo(() => templateVariables(body), [body]);
  const fileUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(
    () => () => {
      if (fileUrl) URL.revokeObjectURL(fileUrl);
    },
    [fileUrl],
  );

  const addVariable = () => {
    const named = vars.length > 0 && !/^\d+$/.test(vars[0] ?? '');
    const next = named ? `{{name_${String(vars.length + 1)}}}` : `{{${String(vars.length + 1)}}}`;
    const el = bodyRef.current;
    const at = el?.selectionStart ?? body.length;
    setBody(body.slice(0, at) + next + body.slice(at));
    el?.focus();
  };

  const submit = useMutation({
    mutationFn: () => {
      const draft: TemplateDraft = {
        channelAccountId: channelId,
        name,
        language,
        category,
        header:
          headerKind === 'none'
            ? null
            : headerKind === 'text'
              ? { kind: 'text', text: headerText }
              : { kind: headerKind },
        body,
        examples: Object.fromEntries(vars.map((v) => [v, examples[v] ?? ''])),
        ...(footer.trim() ? { footer } : {}),
        buttons,
      };
      const form = new FormData();
      form.append('data', JSON.stringify(draft));
      if (file && headerKind !== 'none' && headerKind !== 'text') form.append('file', file);
      setProgress(0);
      return upload<TemplateView>('/inbox/templates', form, setProgress).finally(() => {
        setProgress(null);
      });
    },
    onSuccess: (x) => {
      toast(t('submitted', { name: x.name }));
      onDone(true);
    },
  });
  const errors = submit.error instanceof ApiError ? submit.error.fieldErrors() : {};
  const err = (path: string) => errors[`data.${path}`] ?? errors[path];
  const metaError = errors.meta;

  const setButton = (i: number, b: TemplateButtonDraft) => {
    setButtons((xs) => xs.map((x, j) => (j === i ? b : x)));
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <form
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          submit.mutate();
        }}
      >
        <Card className="flex flex-col gap-4">
          <Field label={t('name')} error={err('name')} hint={t('nameHint')}>
            {(p) => (
              <Input
                {...p}
                value={name}
                maxLength={512}
                dir="ltr"
                placeholder="welcome_offer"
                onChange={(e) => {
                  setName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'));
                }}
              />
            )}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('language')}>
              {(p) => (
                <Select
                  {...p}
                  value={language}
                  onChange={(e) => {
                    setLanguage(e.target.value as typeof language);
                  }}
                >
                  {TEMPLATE_LANGUAGES.map((l) => (
                    <option key={l} value={l}>
                      {t(`lang_${l}`)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('category')} hint={t(`categoryHint_${category}`)}>
              {(p) => (
                <Select
                  {...p}
                  value={category}
                  onChange={(e) => {
                    setCategory(e.target.value as typeof category);
                  }}
                >
                  <option value="UTILITY">{t('category_UTILITY')}</option>
                  <option value="MARKETING">{t('category_MARKETING')}</option>
                </Select>
              )}
            </Field>
          </div>
        </Card>

        <Card className="flex flex-col gap-4">
          <h2 className="font-semibold">{t('header')}</h2>
          <div className="flex flex-wrap gap-2">
            {(['none', 'text', 'image', 'video', 'document'] as const).map((k) => (
              <Button
                key={k}
                size="sm"
                variant={headerKind === k ? 'primary' : 'secondary'}
                aria-pressed={headerKind === k}
                onClick={() => {
                  setHeaderKind(k);
                  setFile(null);
                }}
              >
                {t(`header_${k}`)}
              </Button>
            ))}
          </div>
          {headerKind === 'text' ? (
            <Field label={t('headerText')} error={err('header.text')}>
              {(p) => (
                <Input
                  {...p}
                  value={headerText}
                  maxLength={60}
                  dir="auto"
                  onChange={(e) => {
                    setHeaderText(e.target.value);
                  }}
                />
              )}
            </Field>
          ) : headerKind !== 'none' ? (
            <Field label={t('headerFile')} error={err('file')} hint={t('headerFileHint')}>
              {(p) => (
                <input
                  {...p}
                  type="file"
                  accept={HEADER_ACCEPT[headerKind]}
                  className="text-sm file:me-3 file:rounded-lg file:border file:border-line file:bg-surface2 file:px-3 file:py-2 file:text-text"
                  onChange={(e) => {
                    setFile(e.target.files?.[0] ?? null);
                  }}
                />
              )}
            </Field>
          ) : null}
        </Card>

        <Card className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold">{t('body')}</h2>
            <Button size="sm" variant="secondary" onClick={addVariable}>
              <Plus className="size-4" aria-hidden />
              {t('addVariable')}
            </Button>
          </div>
          <Field
            label={t('bodyLabel')}
            error={err('body')}
            hint={t('bodyHint', { example: '{{1}}' })}
          >
            {(p) => (
              <textarea
                {...p}
                ref={bodyRef}
                value={body}
                maxLength={1024}
                rows={6}
                dir="auto"
                onChange={(e) => {
                  setBody(e.target.value);
                }}
                className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none aria-invalid:border-danger"
              />
            )}
          </Field>
          {vars.length ? (
            <div className="flex flex-col gap-3">
              <p className="text-sm text-muted">{t('examplesHelp')}</p>
              {vars.map((v) => (
                <Field key={v} label={`{{${v}}}`} error={err(`examples.${v}`)}>
                  {(p) => (
                    <Input
                      {...p}
                      value={examples[v] ?? ''}
                      maxLength={200}
                      dir="auto"
                      onChange={(e) => {
                        setExamples((x) => ({ ...x, [v]: e.target.value }));
                      }}
                    />
                  )}
                </Field>
              ))}
            </div>
          ) : null}
          <Field label={t('footer')} error={err('footer')} hint={t('footerHint')}>
            {(p) => (
              <Input
                {...p}
                value={footer}
                maxLength={60}
                dir="auto"
                onChange={(e) => {
                  setFooter(e.target.value);
                }}
              />
            )}
          </Field>
        </Card>

        <Card className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{t('buttons')}</h2>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ['QUICK_REPLY', { type: 'QUICK_REPLY', text: '' }],
                  ['URL', { type: 'URL', text: '', url: 'https://' }],
                  ['PHONE_NUMBER', { type: 'PHONE_NUMBER', text: '', phone: '+971' }],
                ] as const
              ).map(([k, blank]) => (
                <Button
                  key={k}
                  size="sm"
                  variant="secondary"
                  disabled={
                    buttons.length >= 10 ||
                    (k === 'URL' && buttons.filter((b) => b.type === 'URL').length >= 2) ||
                    (k === 'PHONE_NUMBER' && buttons.some((b) => b.type === 'PHONE_NUMBER'))
                  }
                  onClick={() => {
                    setButtons((xs) => [...xs, { ...blank }]);
                  }}
                >
                  <Plus className="size-4" aria-hidden />
                  {t(`button_${k}`)}
                </Button>
              ))}
            </div>
          </div>
          {err('buttons') ? <p className="text-sm text-danger">{err('buttons')}</p> : null}
          {buttons.map((b, i) => (
            <div key={i} className="flex flex-wrap items-start gap-2 rounded-lg bg-surface2 p-3">
              <div className="min-w-40 flex-1">
                <Field label={t(`button_${b.type}`)} error={err(`buttons.${String(i)}.text`)}>
                  {(p) => (
                    <Input
                      {...p}
                      value={b.text}
                      maxLength={25}
                      dir="auto"
                      onChange={(e) => {
                        setButton(i, { ...b, text: e.target.value });
                      }}
                    />
                  )}
                </Field>
              </div>
              {b.type === 'URL' ? (
                <div className="min-w-56 flex-[2]">
                  <Field label={t('buttonUrl')} error={err(`buttons.${String(i)}.url`)}>
                    {(p) => (
                      <Input
                        {...p}
                        value={b.url}
                        dir="ltr"
                        onChange={(e) => {
                          setButton(i, { ...b, url: e.target.value });
                        }}
                      />
                    )}
                  </Field>
                </div>
              ) : b.type === 'PHONE_NUMBER' ? (
                <div className="min-w-44 flex-1">
                  <Field label={t('buttonPhone')} error={err(`buttons.${String(i)}.phone`)}>
                    {(p) => (
                      <Input
                        {...p}
                        value={b.phone}
                        dir="ltr"
                        inputMode="tel"
                        onChange={(e) => {
                          setButton(i, { ...b, phone: e.target.value });
                        }}
                      />
                    )}
                  </Field>
                </div>
              ) : null}
              <Button
                variant="ghost"
                className="mt-7"
                aria-label={t('removeButton')}
                onClick={() => {
                  setButtons((xs) => xs.filter((_, j) => j !== i));
                }}
              >
                <X className="size-4" aria-hidden />
              </Button>
            </div>
          ))}
        </Card>

        {metaError ? (
          <p className="rounded-lg border border-danger p-3 text-sm text-danger">{metaError}</p>
        ) : submit.error && !Object.keys(errors).length ? (
          <ProblemNote error={submit.error} />
        ) : Object.keys(errors).length ? (
          <p className="text-sm text-danger">{t('fixErrors')}</p>
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-3">
          {progress !== null && progress < 1 && file ? (
            <span className="text-sm text-muted tabular-nums">{Math.round(progress * 100)}%</span>
          ) : null}
          <Button
            variant="ghost"
            onClick={() => {
              onDone(false);
            }}
          >
            {tc('cancel')}
          </Button>
          <Button type="submit" busy={submit.isPending} disabled={!name || !body.trim()}>
            {t('submit')}
          </Button>
        </div>
      </form>
      <aside className="flex flex-col gap-3 lg:sticky lg:top-4 lg:self-start">
        <h2 className="font-semibold">{t('preview')}</h2>
        <Preview
          header={
            headerKind === 'none'
              ? null
              : headerKind === 'text'
                ? { kind: 'text', text: headerText }
                : { kind: headerKind }
          }
          body={body}
          footer={footer}
          buttons={buttons}
          fileUrl={fileUrl}
          examples={examples}
        />
        <p className="text-sm text-muted">{t('reviewNote')}</p>
      </aside>
    </div>
  );
}
