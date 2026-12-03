'use client';

import {
  type ConversationDetail,
  fillPlaceholders,
  type TemplateList,
  type TemplateView,
  templateForm,
} from '@flydesk/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, FileText, RefreshCw, Search, Send } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Field, Input } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { ACCEPT } from './files';
import { parseCoordinates } from './location-dialog';

/**
 * Where the templates come from and who they go to: a chat, or (for messages started elsewhere,
 * like a payment reminder) a WhatsApp number and a person's name.
 */
export interface TemplateSource {
  channelId: string;
  /** The list for a chat, or for a number. */
  listPath: string;
  cacheKey: string;
  firstName: string;
  /** Suggested values by variable name, e.g. { date: '12 Oct', time: '10:00' }. */
  hints?: Record<string, string>;
}

export function chatTemplateSource(c: ConversationDetail): TemplateSource {
  return {
    channelId: c.channel.id,
    listPath: `/inbox/conversations/${c.id}/templates`,
    cacheKey: c.id,
    firstName: c.contact.displayName.trim().split(/\s+/)[0] ?? '',
  };
}

export function useTemplates(src: TemplateSource) {
  return useQuery({
    queryKey: ['inbox', 'templates', src.cacheKey],
    queryFn: () => api<TemplateList>(src.listPath),
    staleTime: 60_000,
  });
}

/** What the dialog hands to the sender. */
export interface TemplateSend {
  template: TemplateView;
  header: Record<string, string>;
  body: Record<string, string>;
  buttons: Record<string, string>;
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  file?: File;
}

export const STATUS_TONE = {
  APPROVED: 'success',
  PENDING: 'warning',
  IN_REVIEW: 'warning',
  REJECTED: 'danger',
  PAUSED: 'warning',
  DISABLED: 'danger',
  OTHER: 'neutral',
} as const;

/**
 * Pick an approved WhatsApp template, fill in its variables and send it. Templates are the only
 * way to write to a customer more than 24 hours after their last message.
 */
export function TemplateDialog({
  c,
  source,
  onSend,
  onClose,
}: {
  c?: ConversationDetail;
  source?: TemplateSource;
  onSend: (s: TemplateSend) => void;
  onClose: () => void;
}) {
  const t = useTranslations('inbox');
  const src = source ?? (c ? chatTemplateSource(c) : null);
  if (!src) throw new Error('TemplateDialog needs a chat or a source');
  const list = useTemplates(src);
  const [picked, setPicked] = useState<TemplateView | null>(null);
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={picked ? picked.name : t('templates')}
      description={picked ? undefined : t('templatesHelp')}
    >
      {picked ? (
        <TemplateFill
          src={src}
          template={picked}
          onBack={() => {
            setPicked(null);
          }}
          onSend={(s) => {
            onSend(s);
            onClose();
          }}
        />
      ) : list.isPending ? (
        <Spinner label={t('loading')} />
      ) : list.error ? (
        <ProblemNote error={list.error} />
      ) : (
        <TemplatePicker src={src} list={list.data} onPick={setPicked} />
      )}
    </Dialog>
  );
}

function TemplatePicker({
  src,
  list,
  onPick,
}: {
  src: TemplateSource;
  list: TemplateList;
  onPick: (t: TemplateView) => void;
}) {
  const t = useTranslations('inbox');
  const format = useFormatter();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<unknown>(null);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return list.templates
      .filter(
        (x) =>
          !s ||
          x.name.toLowerCase().includes(s) ||
          templateForm(x.components).body.text.toLowerCase().includes(s),
      )
      .sort((a, b) => Number(b.sendable) - Number(a.sendable) || a.name.localeCompare(b.name));
  }, [list.templates, q]);

  const refresh = async () => {
    setSyncing(true);
    setSyncError(null);
    try {
      const fresh = await api<TemplateList>(`/inbox/channels/${src.channelId}/templates/sync`, {
        method: 'POST',
      });
      qc.setQueryData(['inbox', 'templates', src.cacheKey], fresh);
    } catch (e) {
      setSyncError(e);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted"
            aria-hidden
          />
          <Input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
            }}
            aria-label={t('searchTemplates')}
            placeholder={t('searchTemplates')}
            className="ps-9"
          />
        </div>
        <Button variant="secondary" onClick={() => void refresh()} busy={syncing}>
          <RefreshCw className="size-4" aria-hidden />
          {t('refreshTemplates')}
        </Button>
      </div>
      {list.syncError ? null : (
        <p className="text-xs text-muted">
          {list.syncedAt
            ? t('templatesSyncedAt', { when: format.relativeTime(new Date(list.syncedAt)) })
            : t('templatesNeverSynced')}
        </p>
      )}
      {list.syncError ? (
        <p role="alert" className="rounded-lg bg-surface2 p-3 text-sm text-danger">
          {t('templatesSyncFailed', { error: list.syncError })}
        </p>
      ) : null}
      <ProblemNote error={syncError} />
      {shown.length === 0 ? (
        <p className="rounded-lg bg-surface2 p-4 text-sm text-muted">
          {list.templates.length ? t('noTemplatesMatch') : t('noTemplates')}
        </p>
      ) : (
        <ul
          className="flex max-h-[55dvh] flex-col gap-2 overflow-y-auto"
          aria-label={t('templates')}
        >
          {shown.map((x) => {
            const body = templateForm(x.components).body.text;
            return (
              <li key={x.id}>
                <button
                  type="button"
                  disabled={!x.sendable}
                  onClick={() => {
                    onPick(x);
                  }}
                  className="flex w-full flex-col gap-1 rounded-lg border border-line p-3 text-start hover:bg-surface2 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-medium" dir="ltr">
                      {x.name}
                    </span>
                    <Badge>{x.language}</Badge>
                    <Badge>
                      {t.has(`templateCategory_${x.category}`)
                        ? t(`templateCategory_${x.category}`)
                        : x.category}
                    </Badge>
                    {x.status !== 'APPROVED' ? (
                      <Badge tone={STATUS_TONE[x.status]}>{t(`templateStatus_${x.status}`)}</Badge>
                    ) : null}
                  </span>
                  <span className="line-clamp-2 text-sm text-muted" dir="auto">
                    {body}
                  </span>
                  {!x.sendable && x.status === 'APPROVED' ? (
                    <span className="text-xs text-muted">{t('templateNotSendable')}</span>
                  ) : x.reason ? (
                    <span className="text-xs text-danger">{x.reason}</span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function TemplateFill({
  src,
  template,
  onBack,
  onSend,
}: {
  src: TemplateSource;
  template: TemplateView;
  onBack: () => void;
  onSend: (s: TemplateSend) => void;
}) {
  const t = useTranslations('inbox');
  const form = useMemo(() => templateForm(template.components), [template]);
  // A variable called name or first_name starts with the person's first name; others take a
  // suggested value whose name matches, ignoring case and underscores.
  const hints = useMemo(
    () =>
      new Map(
        Object.entries(src.hints ?? {}).map(([k, v]) => [k.toLowerCase().replace(/_/g, ''), v]),
      ),
    [src.hints],
  );
  const guess = (n: string) =>
    /^(first_?name|name|customer_?name|candidate_?name)$/i.test(n)
      ? src.firstName
      : (hints.get(n.toLowerCase().replace(/_/g, '')) ?? '');
  const [header, setHeader] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (form.header?.kind === 'text' ? form.header.params : []).map((n) => [n, guess(n)]),
    ),
  );
  const [body, setBody] = useState<Record<string, string>>(() =>
    Object.fromEntries(form.body.params.map((n) => [n, guess(n)])),
  );
  const [buttons, setButtons] = useState<Record<string, string>>({});
  const [file, setFile] = useState<File | null>(null);
  const [where, setWhere] = useState('');
  const [placeName, setPlaceName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const label = (n: string) => (/^\d+$/.test(n) ? t('variableNumber', { n }) : n);
  const headerText =
    form.header?.kind === 'text' ? fillPlaceholders(form.header.text, header) : null;
  const bodyText = fillPlaceholders(form.body.text, body);

  const submit = () => {
    const missing =
      (form.header?.kind === 'text' && form.header.params.some((n) => !header[n]?.trim())) ||
      form.body.params.some((n) => !body[n]?.trim()) ||
      form.buttons.some((b) => b.param && !buttons[String(b.index)]?.trim());
    if (missing) {
      setError(t('fillAllVariables'));
      return;
    }
    let location: TemplateSend['location'];
    if (form.header?.kind === 'location') {
      const p = parseCoordinates(where);
      if (!p) {
        setError(t('locationInvalid'));
        return;
      }
      location = { ...p, ...(placeName.trim() ? { name: placeName.trim() } : {}) };
    }
    const media = form.header && ['image', 'video', 'document'].includes(form.header.kind);
    if (media && !file) {
      setError(t('templateNeedsFile'));
      return;
    }
    onSend({
      template,
      header,
      body,
      buttons,
      ...(location ? { location } : {}),
      ...(media && file ? { file } : {}),
    });
  };

  const fields = (
    group: Record<string, string>,
    set: (f: (x: Record<string, string>) => Record<string, string>) => void,
    names: string[],
    prefix: string,
  ) =>
    names.map((n) => (
      <Field key={`${prefix}-${n}`} label={`${prefix} · ${label(n)}`}>
        {(p) => (
          <Input
            {...p}
            value={group[n] ?? ''}
            maxLength={1024}
            dir="auto"
            onChange={(e) => {
              const v = e.target.value;
              set((x) => ({ ...x, [n]: v }));
              setError(null);
            }}
          />
        )}
      </Field>
    ));

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {/* Preview, as the customer will see it. */}
      <div className="rounded-lg bg-wall p-3">
        <div className="ms-auto max-w-[85%] rounded-lg bg-bubble-out px-3 py-2 text-sm shadow-sm">
          {form.header && form.header.kind !== 'text' ? (
            <p className="mb-1 flex items-center gap-1.5 text-xs text-muted">
              <FileText className="size-3.5" aria-hidden />
              {file ? file.name : t(`templateHeader_${form.header.kind}`)}
            </p>
          ) : null}
          {headerText ? (
            <p className="font-semibold" dir="auto">
              {headerText}
            </p>
          ) : null}
          <p className="break-words whitespace-pre-wrap" dir="auto">
            {bodyText}
          </p>
          {form.footer ? (
            <p className="mt-1 text-xs text-muted" dir="auto">
              {form.footer}
            </p>
          ) : null}
          {form.buttons.length ? (
            <div className="mt-2 flex flex-col gap-1 border-t border-line pt-2">
              {form.buttons.map((b) => (
                <span key={b.index} className="text-center text-link" dir="auto">
                  {b.text}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      {form.header?.kind === 'text'
        ? fields(header, setHeader, form.header.params, t('templateHeaderPart'))
        : null}
      {form.header && ['image', 'video', 'document'].includes(form.header.kind) ? (
        <Field label={t(`templateHeader_${form.header.kind}`)}>
          {(p) => (
            <input
              {...p}
              type="file"
              accept={
                form.header?.kind === 'image'
                  ? 'image/jpeg,image/png'
                  : form.header?.kind === 'video'
                    ? 'video/mp4,video/3gpp'
                    : ACCEPT.document
              }
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setError(null);
              }}
              className="text-sm"
            />
          )}
        </Field>
      ) : null}
      {form.header?.kind === 'location' ? (
        <>
          <Field label={t('locationWhere')} hint={t('locationWhereHint')}>
            {(p) => (
              <Input
                {...p}
                value={where}
                dir="ltr"
                onChange={(e) => {
                  setWhere(e.target.value);
                  setError(null);
                }}
              />
            )}
          </Field>
          <Field label={t('locationName')}>
            {(p) => (
              <Input
                {...p}
                value={placeName}
                maxLength={200}
                dir="auto"
                onChange={(e) => {
                  setPlaceName(e.target.value);
                }}
              />
            )}
          </Field>
        </>
      ) : null}
      {fields(body, setBody, form.body.params, t('templateBodyPart'))}
      {form.buttons
        .filter((b) => b.param)
        .map((b) => (
          <Field
            key={`b-${String(b.index)}`}
            label={
              b.param?.kind === 'coupon'
                ? t('templateCoupon')
                : t('templateButtonLink', { button: b.text })
            }
          >
            {(p) => (
              <Input
                {...p}
                value={buttons[String(b.index)] ?? ''}
                maxLength={b.param?.kind === 'coupon' ? 20 : 1024}
                dir="ltr"
                onChange={(e) => {
                  const v = e.target.value;
                  setButtons((x) => ({ ...x, [String(b.index)]: v }));
                  setError(null);
                }}
              />
            )}
          </Field>
        ))}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {template.category === 'MARKETING' ? (
        <p className="text-xs text-muted">{t('templateMarketingNote')}</p>
      ) : null}
      <div className="flex justify-between gap-2">
        <Button variant="ghost" onClick={onBack}>
          <ArrowLeft className="size-4 rtl:-scale-x-100" aria-hidden />
          {t('allTemplates')}
        </Button>
        <Button type="submit">
          <Send className="size-4 rtl:-scale-x-100" aria-hidden />
          {t('send')}
        </Button>
      </div>
    </form>
  );
}
