'use client';

import {
  HOSTINGER_MAIL_SERVER,
  type MailboxStatus,
  type MailServerView,
  type MyMailboxView,
  SIGNATURE_IMAGE_MAX_BYTES,
  type SignatureImageView,
  type SmtpSecurity,
} from '@flydesk/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ImageUp, Mail, ServerCog, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { api, ApiError, upload } from '@/lib/api';
import { cn } from '../ui/cn';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { useToast } from '../toast';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { PasswordInput } from '../ui/password-input';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';

export const MAILBOX_KEY = ['email', 'mailbox'];
const SERVER_KEY = ['email', 'server'];

export function MailboxStatusBadge({ status }: { status: MailboxStatus }) {
  const t = useTranslations('email');
  return (
    <Badge tone={status === 'connected' ? 'success' : 'danger'}>{t(`status_${status}`)}</Badge>
  );
}

const textarea =
  'w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-text placeholder:text-muted focus:border-primary focus:outline-none';

/**
 * Each person's own company mailbox (ADR 0065): address, password, the name people see and the
 * signature. A new address or password is checked with the mail server before it is saved.
 */
export function MyMailboxCard({ onConnected }: { onConnected?: () => void }) {
  const t = useTranslations('email');
  const me = useMe();
  const toast = useToast();
  const qc = useQueryClient();
  const dates = useDates();
  const view = useQuery({
    queryKey: MAILBOX_KEY,
    queryFn: () => api<MyMailboxView>('/email/mailbox'),
  });
  const v = view.data;
  const [form, setForm] = useState({ address: '', password: '', displayName: '', signature: '' });
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (v?.mailbox)
      setForm({
        address: v.mailbox.address,
        password: '',
        displayName: v.mailbox.displayName,
        signature: v.mailbox.signature,
      });
  }, [v]);
  const save = useMutation({
    mutationFn: () => api<MyMailboxView>('/email/mailbox', { method: 'PUT', body: form }),
    onSuccess: (data) => {
      qc.setQueryData(MAILBOX_KEY, data);
      void qc.invalidateQueries({ queryKey: ['email'] });
      toast(v?.mailbox ? t('mailboxSaved') : t('mailboxConnected'), 'success');
      setForm((f) => ({ ...f, password: '' }));
      setEditing(false);
      onConnected?.();
    },
  });
  const disconnect = useMutation({
    mutationFn: () => api('/email/mailbox', { method: 'DELETE' }),
    onSuccess: () => {
      setForm({ address: '', password: '', displayName: '', signature: '' });
      void qc.invalidateQueries({ queryKey: ['email'] });
      toast(t('mailboxDisconnected'), 'success');
    },
  });
  const err = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const mailbox = v?.mailbox ?? null;
  const showForm = !mailbox || editing || mailbox.status === 'error';

  return (
    <Card className="flex flex-col gap-4">
      <div className="flex items-start gap-3">
        <Mail className="mt-1 size-5 text-link" aria-hidden />
        <div>
          <h2 className="text-lg font-semibold">{t('mailboxTitle')}</h2>
          <p className="text-sm text-muted">{t('mailboxHelp')}</p>
        </div>
      </div>
      {view.isPending ? (
        <Spinner />
      ) : view.error ? (
        <ProblemNote error={view.error} />
      ) : !v?.serverConfigured ? (
        <p className="rounded-lg border border-line bg-surface2 p-3 text-sm">
          {me.can('email.manage') ? t('serverMissingAdmin') : t('serverMissing')}
        </p>
      ) : (
        <>
          {mailbox ? (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span className="font-medium" dir="ltr">
                {mailbox.address}
              </span>
              <MailboxStatusBadge status={mailbox.status} />
              {mailbox.lastCheckedAt ? (
                <span className="text-muted">
                  {t('lastChecked', { when: dates.relative(mailbox.lastCheckedAt) })}
                </span>
              ) : null}
            </div>
          ) : null}
          {mailbox?.status === 'error' && mailbox.lastError ? (
            <p className="rounded-lg border border-danger/40 bg-surface2 p-3 text-sm text-danger">
              {mailbox.lastError} {t('enterPasswordAgain')}
            </p>
          ) : null}
          {showForm ? (
            <form
              className="flex max-w-xl flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate();
              }}
            >
              <Field
                label={t('address')}
                error={err.address}
                hint={
                  v.domains.length
                    ? t('addressHint', { domains: v.domains.map((d) => `@${d}`).join(', ') })
                    : undefined
                }
              >
                {(p) => (
                  <Input
                    {...p}
                    type="email"
                    required
                    dir="ltr"
                    autoComplete="off"
                    value={form.address}
                    onChange={(e) => {
                      setForm({ ...form, address: e.target.value });
                    }}
                  />
                )}
              </Field>
              <Field
                label={t('password')}
                error={err.password}
                hint={mailbox ? t('passwordKept') : t('passwordHint')}
              >
                {(p) => (
                  <PasswordInput
                    {...p}
                    autoComplete="new-password"
                    required={!mailbox}
                    value={form.password}
                    onChange={(e) => {
                      setForm({ ...form, password: e.target.value });
                    }}
                  />
                )}
              </Field>
              <Field label={t('displayName')} error={err.displayName} hint={t('displayNameHint')}>
                {(p) => (
                  <Input
                    {...p}
                    placeholder={me.displayName}
                    value={form.displayName}
                    onChange={(e) => {
                      setForm({ ...form, displayName: e.target.value });
                    }}
                  />
                )}
              </Field>
              <Field label={t('signature')} error={err.signature} hint={t('signatureHint')}>
                {(p) => (
                  <textarea
                    {...p}
                    rows={5}
                    className={textarea}
                    placeholder={t('signaturePlaceholder')}
                    value={form.signature}
                    onChange={(e) => {
                      setForm({ ...form, signature: e.target.value });
                    }}
                  />
                )}
              </Field>
              {save.error && !Object.keys(err).length ? <ProblemNote error={save.error} /> : null}
              <div className="flex flex-wrap gap-2">
                <Button type="submit" busy={save.isPending}>
                  {mailbox ? t('saveMailbox') : t('connect')}
                </Button>
                {mailbox && editing ? (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setEditing(false);
                    }}
                  >
                    {t('cancel')}
                  </Button>
                ) : null}
              </div>
            </form>
          ) : (
            <div className="flex flex-col gap-3">
              {mailbox.signature ? (
                <div>
                  <p className="text-sm font-medium">{t('signature')}</p>
                  <p className="mt-1 text-sm whitespace-pre-wrap text-muted">{mailbox.signature}</p>
                </div>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  onClick={() => {
                    setEditing(true);
                  }}
                >
                  {t('editMailbox')}
                </Button>
                <Button
                  variant="ghost"
                  busy={disconnect.isPending}
                  onClick={() => {
                    disconnect.mutate();
                  }}
                >
                  {t('disconnect')}
                </Button>
              </div>
            </div>
          )}
          {mailbox ? <SignatureImageField image={mailbox.signatureImage} /> : null}
        </>
      )}
    </Card>
  );
}

/**
 * A photo or logo under the signature: PNG or JPEG, up to 300 KB. It goes inside every message
 * sent from the CRM, so readers see it without loading pictures.
 */
function SignatureImageField({ image }: { image: SignatureImageView | null }) {
  const t = useTranslations('email');
  const toast = useToast();
  const qc = useQueryClient();
  const [tooBig, setTooBig] = useState(false);
  const change = useMutation({
    mutationFn: (file: File | null) => {
      if (!file) return api<MyMailboxView>('/email/mailbox/signature-image', { method: 'DELETE' });
      const form = new FormData();
      form.append('file', file, file.name);
      return upload<MyMailboxView>('/email/mailbox/signature-image', form);
    },
    onSuccess: (data, file) => {
      qc.setQueryData(MAILBOX_KEY, data);
      toast(file ? t('signatureImageSaved') : t('signatureImageRemoved'), 'success');
    },
  });
  return (
    <div className="flex flex-col gap-2 border-t border-line pt-4">
      <p className="text-sm font-medium">{t('signatureImage')}</p>
      <div className="flex flex-wrap items-center gap-3">
        {image ? (
          <img
            src={`/api/v1/email/mailbox/signature-image?v=${encodeURIComponent(image.updatedAt)}`}
            alt={t('signatureImageAlt')}
            width={image.showWidth}
            height={image.showHeight}
            className="h-auto max-w-full rounded border border-line bg-white"
          />
        ) : (
          <p className="text-sm text-muted">{t('signatureImageNone')}</p>
        )}
        <label
          className={cn(
            'inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-line bg-surface2 px-3 text-sm',
            change.isPending && 'pointer-events-none opacity-60',
          )}
        >
          <ImageUp className="size-4" aria-hidden />
          {image ? t('signatureImageReplace') : t('signatureImageUpload')}
          <input
            type="file"
            accept="image/png,image/jpeg"
            className="sr-only"
            disabled={change.isPending}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              setTooBig(f.size > SIGNATURE_IMAGE_MAX_BYTES);
              if (f.size <= SIGNATURE_IMAGE_MAX_BYTES) change.mutate(f);
            }}
          />
        </label>
        {image ? (
          <Button
            size="sm"
            variant="ghost"
            busy={change.isPending && change.variables === null}
            onClick={() => {
              change.mutate(null);
            }}
          >
            <Trash2 className="size-4" aria-hidden />
            {t('signatureImageRemove')}
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted">{t('signatureImageHint')}</p>
      {tooBig ? (
        <p className="text-sm text-danger" role="alert">
          {t('signatureImageTooBig')}
        </p>
      ) : null}
      <ProblemNote error={change.error} />
    </div>
  );
}

interface ServerForm {
  imapHost: string;
  imapPort: string;
  smtpHost: string;
  smtpPort: string;
  smtpSecurity: SmtpSecurity;
  domains: string;
}

/**
 * The business's mail server (administrators): Hostinger's settings are filled in, other
 * providers can be entered. Lists who has connected a mailbox, never anyone's mail.
 */
export function MailServerCard() {
  const t = useTranslations('email');
  const toast = useToast();
  const qc = useQueryClient();
  const dates = useDates();
  const view = useQuery({
    queryKey: SERVER_KEY,
    queryFn: () => api<MailServerView>('/email/server'),
  });
  const v = view.data;
  const [form, setForm] = useState<ServerForm>({
    imapHost: HOSTINGER_MAIL_SERVER.imapHost,
    imapPort: String(HOSTINGER_MAIL_SERVER.imapPort),
    smtpHost: HOSTINGER_MAIL_SERVER.smtpHost,
    smtpPort: String(HOSTINGER_MAIL_SERVER.smtpPort),
    smtpSecurity: HOSTINGER_MAIL_SERVER.smtpSecurity,
    domains: '',
  });
  useEffect(() => {
    if (v?.server)
      setForm({
        imapHost: v.server.imapHost,
        imapPort: String(v.server.imapPort),
        smtpHost: v.server.smtpHost,
        smtpPort: String(v.server.smtpPort),
        smtpSecurity: v.server.smtpSecurity,
        domains: v.server.domains.join(', '),
      });
  }, [v]);
  const save = useMutation({
    mutationFn: () =>
      api<MailServerView>('/email/server', {
        method: 'PUT',
        body: {
          ...form,
          imapPort: Number(form.imapPort),
          smtpPort: Number(form.smtpPort),
          domains: form.domains
            .split(/[\s,]+/)
            .map((d) => d.replace(/^@/, '').trim())
            .filter(Boolean),
        },
      }),
    onSuccess: (data) => {
      qc.setQueryData(SERVER_KEY, data);
      void qc.invalidateQueries({ queryKey: MAILBOX_KEY });
      toast(t('serverSaved'), 'success');
    },
  });
  const [removing, setRemoving] = useState<{ userId: string; name: string } | null>(null);
  const remove = useMutation({
    mutationFn: (userId: string) => api(`/email/mailboxes/${userId}`, { method: 'DELETE' }),
    onSuccess: () => {
      setRemoving(null);
      void qc.invalidateQueries({ queryKey: SERVER_KEY });
    },
  });
  const err = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm({ ...form, [k]: e.target.value });
  };

  return (
    <Card className="flex flex-col gap-4">
      <div className="flex items-start gap-3">
        <ServerCog className="mt-1 size-5 text-link" aria-hidden />
        <div>
          <h2 className="text-lg font-semibold">{t('serverTitle')}</h2>
          <p className="text-sm text-muted">{t('serverHelp')}</p>
        </div>
      </div>
      {view.isPending ? (
        <Spinner />
      ) : view.error ? (
        <ProblemNote error={view.error} />
      ) : (
        <>
          {!v?.server ? (
            <p className="rounded-lg border border-line bg-surface2 p-3 text-sm">
              {t('serverHostinger')}
            </p>
          ) : null}
          <form
            className="grid max-w-2xl gap-3 sm:grid-cols-[1fr_8rem]"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate();
            }}
          >
            <Field label={t('imapHost')} error={err.imapHost}>
              {(p) => (
                <Input {...p} dir="ltr" required value={form.imapHost} onChange={set('imapHost')} />
              )}
            </Field>
            <Field label={t('port')} error={err.imapPort}>
              {(p) => (
                <Input
                  {...p}
                  dir="ltr"
                  inputMode="numeric"
                  required
                  value={form.imapPort}
                  onChange={set('imapPort')}
                />
              )}
            </Field>
            <Field label={t('smtpHost')} error={err.smtpHost}>
              {(p) => (
                <Input {...p} dir="ltr" required value={form.smtpHost} onChange={set('smtpHost')} />
              )}
            </Field>
            <Field label={t('port')} error={err.smtpPort}>
              {(p) => (
                <Input
                  {...p}
                  dir="ltr"
                  inputMode="numeric"
                  required
                  value={form.smtpPort}
                  onChange={set('smtpPort')}
                />
              )}
            </Field>
            <Field label={t('smtpSecurity')} error={err.smtpSecurity}>
              {(p) => (
                <Select {...p} value={form.smtpSecurity} onChange={set('smtpSecurity')}>
                  <option value="tls">{t('security_tls')}</option>
                  <option value="starttls">{t('security_starttls')}</option>
                </Select>
              )}
            </Field>
            <div className="sm:col-span-2">
              <Field
                label={t('domains')}
                error={err.domains ?? err['domains.0']}
                hint={t('domainsHint')}
              >
                {(p) => (
                  <Input
                    {...p}
                    dir="ltr"
                    placeholder="example.com"
                    value={form.domains}
                    onChange={set('domains')}
                  />
                )}
              </Field>
            </div>
            {save.error && !Object.keys(err).length ? (
              <div className="sm:col-span-2">
                <ProblemNote error={save.error} />
              </div>
            ) : null}
            <div className="sm:col-span-2">
              <Button type="submit" busy={save.isPending}>
                {t('saveServer')}
              </Button>
            </div>
          </form>

          {v?.server ? (
            <div className="flex flex-col gap-2">
              <h3 className="font-medium">{t('teamTitle')}</h3>
              {v.mailboxes.length === 0 ? (
                <p className="text-sm text-muted">{t('teamEmpty')}</p>
              ) : (
                <ul className="divide-y divide-line rounded-lg border border-line">
                  {v.mailboxes.map((m) => (
                    <li key={m.userId} className="flex flex-wrap items-center gap-3 p-3 text-sm">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium">{m.userName}</p>
                        <p className="truncate text-muted" dir="ltr">
                          {m.address}
                        </p>
                        {m.status === 'error' && m.lastError ? (
                          <p className="text-danger">{m.lastError}</p>
                        ) : null}
                      </div>
                      <MailboxStatusBadge status={m.status} />
                      <span className="text-muted">
                        {t('connectedOn', { when: dates.dateTime(m.connectedAt) })}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setRemoving({ userId: m.userId, name: m.userName });
                        }}
                      >
                        {t('remove')}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
        </>
      )}
      <Dialog
        open={removing !== null}
        onOpenChange={(o) => {
          if (!o) setRemoving(null);
        }}
        title={t('removeTitle', { name: removing?.name ?? '' })}
        description={t('removeHelp')}
      >
        {remove.error ? <ProblemNote error={remove.error} /> : null}
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              setRemoving(null);
            }}
          >
            {t('cancel')}
          </Button>
          <Button
            variant="danger"
            busy={remove.isPending}
            onClick={() => {
              if (removing) remove.mutate(removing.userId);
            }}
          >
            {t('remove')}
          </Button>
        </div>
      </Dialog>
    </Card>
  );
}
