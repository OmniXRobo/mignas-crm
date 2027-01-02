'use client';

import {
  MAIL_ATTACHMENTS_MAX_BYTES,
  MAIL_ATTACHMENTS_MAX_FILES,
  type MailMessageView,
  type MailRef,
  type MailSendResult,
  type SignatureImageView,
} from '@flydesk/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ImageOff, ImagePlus, Paperclip, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { ApiError, upload } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useToast } from '../toast';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Field, Input } from '../ui/field';
import { ProblemNote } from '../ui/problem';

export type ComposeMode = 'new' | 'reply' | 'replyAll' | 'forward';

export interface ComposeStart {
  mode: ComposeMode;
  /** The message answered or forwarded. */
  original?: MailMessageView;
}

interface Draft {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  replyTo?: MailRef;
  forwardOf?: MailRef;
}

const list = (s: string): string[] =>
  s
    .split(/[\s,;]+/)
    .map((x) => x.trim())
    .filter(Boolean);

const prefixed = (prefix: string, subject: string): string =>
  new RegExp(`^${prefix}:`, 'i').test(subject.trim()) ? subject : `${prefix}: ${subject}`;

const quote = (text: string): string =>
  text
    .trimEnd()
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n');

function sizeLabel(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;
}

/** The draft a reply, reply-all or forward starts from: the signature above the quoted original. */
function useStartDraft(myAddress: string, signature: string) {
  const t = useTranslations('email');
  const dates = useDates();
  const sig = signature ? `\n\n-- \n${signature}` : '';
  return (start: ComposeStart): Draft => {
    const o = start.original;
    if (!o || start.mode === 'new') return { to: '', cc: '', bcc: '', subject: '', body: sig };
    const who = o.from ? (o.from.name ? `${o.from.name} <${o.from.address}>` : o.from.address) : '';
    const when = o.date ? dates.dateTime(o.date) : '';
    const ref = { folder: o.folder, uid: o.uid };
    if (start.mode === 'forward') {
      const header = [
        t('forwardedHeader'),
        `${t('from')}: ${who}`,
        when ? `${t('date')}: ${when}` : '',
        `${t('subject')}: ${o.subject}`,
        `${t('to')}: ${o.to.map((a) => a.address).join(', ')}`,
      ]
        .filter(Boolean)
        .join('\n');
      return {
        to: '',
        cc: '',
        bcc: '',
        subject: prefixed('Fwd', o.subject),
        body: `${sig}\n\n${header}\n\n${o.text}`,
        forwardOf: ref,
      };
    }
    const replyTo = o.replyTo.length ? o.replyTo : o.from ? [o.from] : [];
    const me = myAddress.toLowerCase();
    const to = replyTo.map((a) => a.address);
    const cc =
      start.mode === 'replyAll'
        ? [...o.to, ...o.cc]
            .map((a) => a.address)
            .filter((a) => a.toLowerCase() !== me && !to.includes(a))
        : [];
    return {
      to: to.join(', '),
      cc: cc.join(', '),
      bcc: '',
      subject: prefixed('Re', o.subject),
      body: `${sig}\n\n${t('wrote', { when, who })}\n${quote(o.text)}`,
      replyTo: ref,
    };
  };
}

/** Write, reply, reply all or forward, with attachments, from the person's own mailbox. */
export function ComposeDialog({
  start,
  onClose,
  address,
  signature,
  signatureImage,
}: {
  start: ComposeStart | null;
  onClose: () => void;
  address: string;
  signature: string;
  signatureImage: SignatureImageView | null;
}) {
  const t = useTranslations('email');
  return (
    <Dialog
      open={start !== null}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={
        start?.mode === 'forward'
          ? t('forward')
          : start?.mode === 'reply' || start?.mode === 'replyAll'
            ? t('reply')
            : t('newMessage')
      }
      description={t('composeFrom', { address })}
      wide
    >
      {start ? (
        <ComposeForm
          key={`${start.mode}-${String(start.original?.uid ?? 0)}`}
          start={start}
          address={address}
          signature={signature}
          signatureImage={signatureImage}
          onSent={onClose}
        />
      ) : null}
    </Dialog>
  );
}

function ComposeForm({
  start,
  address,
  signature,
  signatureImage,
  onSent,
}: {
  start: ComposeStart;
  address: string;
  signature: string;
  signatureImage: SignatureImageView | null;
  onSent: () => void;
}) {
  const t = useTranslations('email');
  const toast = useToast();
  const qc = useQueryClient();
  const initial = useStartDraft(address, signature);
  const [draft, setDraft] = useState<Draft>(() => initial(start));
  const [files, setFiles] = useState<File[]>([]);
  const [withPicture, setWithPicture] = useState(Boolean(signatureImage));
  const [showCc, setShowCc] = useState(Boolean(draft.cc));
  const [progress, setProgress] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const forwarded = start.mode === 'forward' ? (start.original?.attachments ?? []) : [];
  const total = files.reduce((n, f) => n + f.size, 0) + forwarded.reduce((n, a) => n + a.size, 0);
  const tooBig = total > MAIL_ATTACHMENTS_MAX_BYTES;

  const send = useMutation({
    mutationFn: () => {
      const form = new FormData();
      form.append(
        'message',
        JSON.stringify({
          to: list(draft.to),
          cc: list(draft.cc),
          bcc: list(draft.bcc),
          subject: draft.subject,
          body: draft.body,
          ...(draft.replyTo ? { replyTo: draft.replyTo } : {}),
          ...(draft.forwardOf ? { forwardOf: draft.forwardOf } : {}),
          signatureImage: Boolean(signatureImage) && withPicture,
        }),
      );
      for (const f of files) form.append('files', f, f.name);
      return upload<MailSendResult>('/email/send', form, setProgress);
    },
    onSuccess: (r) => {
      toast(r.savedToSent ? t('sent') : t('sentNotSaved'), 'success');
      void qc.invalidateQueries({ queryKey: ['email'] });
      onSent();
    },
  });
  const raw = send.error instanceof ApiError ? send.error.fieldErrors() : {};
  const err = Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [k.replace(/^message\./, '').split('.')[0] ?? k, v]),
  );
  const set = (k: 'to' | 'cc' | 'bcc' | 'subject') => (e: { target: { value: string } }) => {
    setDraft({ ...draft, [k]: e.target.value });
  };

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!tooBig) send.mutate();
      }}
    >
      <Field label={t('to')} error={err.to} hint={t('recipientsHint')}>
        {(p) => <Input {...p} dir="ltr" required autoFocus value={draft.to} onChange={set('to')} />}
      </Field>
      {showCc ? (
        <>
          <Field label={t('cc')} error={err.cc}>
            {(p) => <Input {...p} dir="ltr" value={draft.cc} onChange={set('cc')} />}
          </Field>
          <Field label={t('bcc')} error={err.bcc}>
            {(p) => <Input {...p} dir="ltr" value={draft.bcc} onChange={set('bcc')} />}
          </Field>
        </>
      ) : (
        <button
          type="button"
          className="self-start text-sm text-link"
          onClick={() => {
            setShowCc(true);
          }}
        >
          {t('addCc')}
        </button>
      )}
      <Field label={t('subject')} error={err.subject}>
        {(p) => <Input {...p} value={draft.subject} onChange={set('subject')} />}
      </Field>
      <Field label={t('message')} error={err.body}>
        {(p) => (
          <textarea
            {...p}
            rows={12}
            dir="auto"
            value={draft.body}
            onChange={(e) => {
              setDraft({ ...draft, body: e.target.value });
            }}
            className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-text focus:border-primary focus:outline-none"
          />
        )}
      </Field>
      {signatureImage ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface2 px-3 py-2">
          {withPicture ? (
            <img
              src={`/api/v1/email/mailbox/signature-image?v=${encodeURIComponent(signatureImage.updatedAt)}`}
              alt={t('signatureImageAlt')}
              width={Math.min(signatureImage.showWidth, 160)}
              className="h-auto max-w-full rounded bg-white"
            />
          ) : null}
          <p className="min-w-0 flex-1 text-xs text-muted">
            {withPicture ? t('signatureImageIncluded') : t('signatureImageLeftOut')}
          </p>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setWithPicture(!withPicture);
            }}
          >
            {withPicture ? (
              <ImageOff className="size-4" aria-hidden />
            ) : (
              <ImagePlus className="size-4" aria-hidden />
            )}
            {withPicture ? t('signatureImageLeaveOut') : t('signatureImageAddBack')}
          </Button>
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        {forwarded.length || files.length ? (
          <ul className="flex flex-wrap gap-2">
            {forwarded.map((a) => (
              <li
                key={`fwd-${String(a.index)}`}
                className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface2 px-2 py-1 text-xs"
              >
                <Paperclip className="size-3" aria-hidden />
                {a.fileName} · {sizeLabel(a.size)}
              </li>
            ))}
            {files.map((f, i) => (
              <li
                key={`${f.name}-${String(i)}`}
                className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface2 px-2 py-1 text-xs"
              >
                <Paperclip className="size-3" aria-hidden />
                {f.name} · {sizeLabel(f.size)}
                <button
                  type="button"
                  aria-label={t('removeFile', { name: f.name })}
                  className="rounded p-0.5 text-muted hover:text-text"
                  onClick={() => {
                    setFiles(files.filter((_, j) => j !== i));
                  }}
                >
                  <X className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {tooBig ? <p className="text-sm text-danger">{t('tooBig')}</p> : null}
        {err.files ? <p className="text-sm text-danger">{err.files}</p> : null}
        <input
          ref={input}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            setFiles((prev) => [...prev, ...picked].slice(0, MAIL_ATTACHMENTS_MAX_FILES));
            e.target.value = '';
          }}
        />
      </div>

      {send.error && !Object.keys(err).length ? <ProblemNote error={send.error} /> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          variant="secondary"
          disabled={files.length >= MAIL_ATTACHMENTS_MAX_FILES}
          onClick={() => input.current?.click()}
        >
          <Paperclip className="size-4" aria-hidden />
          {t('attach')}
        </Button>
        <Button type="submit" busy={send.isPending} disabled={tooBig}>
          {send.isPending && files.length
            ? t('sending', { percent: Math.round(progress * 100) })
            : t('send')}
        </Button>
      </div>
    </form>
  );
}
