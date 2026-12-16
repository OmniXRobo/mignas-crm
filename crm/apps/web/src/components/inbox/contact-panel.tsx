'use client';

import {
  CONTACT_LANGUAGES,
  CONTACT_TYPES,
  type ChatFileView,
  type ConversationDetail,
  type ImportChatExportResult,
  type LeadView,
} from '@flydesk/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Download, FileDown, FileText, FileUp, Mic, Pencil, Video, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { api, ApiError, upload } from '@/lib/api';
import { useDates } from '@/lib/format';
import { useMe } from '@/lib/me';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Field, Input, Select } from '../ui/field';
import { ProblemNote } from '../ui/problem';
import { Spinner } from '../ui/spinner';
import { Avatar } from './chat-list';
import { fileUrl, formatSize } from './files';
import { useNotes, useRefreshInbox } from './hooks';
import { LeadRow } from '../pages/leads';
import { ChatAppointments } from '../appointments/appointments';
import { ClientDetails } from './client-fields';
import { ChatClientStatus } from './client-status';
import { DealEditor } from '../pipeline/pipeline';
import { ChatLabels } from './labels';

/** Contact details and internal notes, beside the chat (over it on small screens). */
export function ContactPanel({ c, onClose }: { c: ConversationDetail; onClose: () => void }) {
  const t = useTranslations('inbox');
  const me = useMe();
  const dates = useDates();
  const [editing, setEditing] = useState(false);
  const windowOpen = c.windowClosesAt ? new Date(c.windowClosesAt).getTime() > Date.now() : false;

  const rows: [string, ReactNode][] = [
    [t('phone'), c.contact.phone ? <bdi dir="ltr">{c.contact.phone}</bdi> : t('notShared')],
    ...(c.contact.profileName && c.contact.profileName !== c.contact.displayName
      ? ([[t('profileName'), <bdi key="p">{c.contact.profileName}</bdi>]] as [string, ReactNode][])
      : []),
    [t('contactType'), t(`contactType_${c.contact.type}` as 'contactType_lead')],
    [
      t('contactLanguage'),
      c.contact.preferredLanguage
        ? t(`language_${c.contact.preferredLanguage}` as 'language_en')
        : t('notSet'),
    ],
    ...(c.ad
      ? ([
          [
            t('cameFromAd'),
            c.ad.url ? (
              <a
                key="ad"
                href={c.ad.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-link hover:underline"
                dir="auto"
              >
                {c.ad.headline ?? t('adNoTitle')}
              </a>
            ) : (
              <span key="ad" dir="auto">
                {c.ad.headline ?? t('adNoTitle')}
              </span>
            ),
          ],
        ] as [string, ReactNode][])
      : []),
    [t('number'), c.channel.name],
    [t('department'), c.department?.name ?? t('noDepartment')],
    [t('assignee'), c.assignee?.name ?? (c.heldByManagement ? t('management') : t('unassigned'))],
    [
      t('replyWindow'),
      c.windowClosesAt
        ? windowOpen
          ? t('windowOpenUntil', { time: dates.dateTime(c.windowClosesAt) })
          : t('windowClosed')
        : t('windowNever'),
    ],
  ];

  return (
    <aside
      aria-label={t('contactInfo')}
      className="absolute inset-0 z-20 flex flex-col border-s border-line bg-surface lg:static lg:w-80 lg:shrink-0"
    >
      <div className="flex h-16 shrink-0 items-center gap-2 border-b border-line bg-surface2 px-3">
        <button
          type="button"
          onClick={onClose}
          className="rounded-full p-2 text-muted hover:bg-surface"
          aria-label={t('closeInfo')}
        >
          <X className="size-5" aria-hidden />
        </button>
        <h2 className="font-semibold">{t('contactInfo')}</h2>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col items-center gap-2 border-b border-line p-5 text-center">
          <Avatar name={c.contact.displayName} size="lg" />
          <p className="text-lg font-semibold" dir="auto">
            {c.contact.displayName}
          </p>
          {c.can.reply ? (
            <button
              type="button"
              onClick={() => {
                setEditing(true);
              }}
              className="flex items-center gap-1 rounded px-2 py-1 text-sm text-link hover:bg-surface2"
            >
              <Pencil className="size-3.5" aria-hidden />
              {t('editContact')}
            </button>
          ) : null}
        </div>
        <dl className="flex flex-col gap-3 border-b border-line p-4 text-sm">
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs text-muted">{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <ChatClientStatus conversationId={c.id} status={c.contact.status} canEdit={c.can.reply} />
        <ChatAppointments conversationId={c.id} phone={c.contact.phone} canBook={c.can.reply} />
        <div className="border-b border-line p-4 empty:hidden">
          <ClientDetails
            conversationId={c.id}
            values={c.contact.fields}
            canEdit={c.can.reply}
            headingId="cdetails-h"
          />
        </div>
        <div className="border-b border-line p-4">
          <DealEditor conversationId={c.id} deal={c.contact.deal} canEdit={c.can.reply} />
        </div>
        <ChatLabels conversationId={c.id} labels={c.labels} canEdit={c.can.reply} />
        <LeadAnswers id={c.id} />
        <Files id={c.id} />
        {me.can('conversation.export') ? (
          <div className="border-b border-line p-4">
            <a
              href={`/api/v1/inbox/conversations/${c.id}/export?tz=${encodeURIComponent(dates.timeZone)}`}
              download
              className="flex items-center gap-2 text-sm text-link hover:underline"
            >
              <FileDown className="size-4" aria-hidden />
              {t('exportChat')}
            </a>
            <p className="mt-1 text-xs text-muted">{t('exportChatHelp')}</p>
          </div>
        ) : null}
        {c.can.reply ? <ImportExport c={c} /> : null}
        {me.can('note.read') ? <Notes id={c.id} canAdd={me.can('note.create')} /> : null}
      </div>
      {editing ? (
        <EditContactDialog
          c={c}
          onClose={() => {
            setEditing(false);
          }}
        />
      ) : null}
    </aside>
  );
}

function Notes({ id, canAdd }: { id: string; canAdd: boolean }) {
  const t = useTranslations('inbox');
  const dates = useDates();
  const notes = useNotes(id, true);
  const refresh = useRefreshInbox();
  const [body, setBody] = useState('');
  const add = useMutation({
    mutationFn: () => api(`/inbox/conversations/${id}/notes`, { body: { body: body.trim() } }),
    onSuccess: () => {
      setBody('');
      void refresh();
    },
  });
  return (
    <section aria-labelledby="notes-h" className="flex flex-col gap-3 p-4">
      <h3 id="notes-h" className="font-semibold">
        {t('notes')}
      </h3>
      <p className="text-xs text-muted">{t('notesHelp')}</p>
      {notes.isPending ? (
        <Spinner label={t('loading')} />
      ) : notes.error ? (
        <ProblemNote error={notes.error} />
      ) : notes.data.length === 0 ? (
        <p className="text-sm text-muted">{t('noNotes')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {notes.data.map((n) => (
            <li
              key={n.id}
              className="rounded-lg border border-[var(--fd-note-border)] bg-[var(--fd-note)] p-2.5 text-sm text-[var(--fd-note-text)]"
            >
              <p className="break-words whitespace-pre-wrap" dir="auto">
                {n.body}
              </p>
              <p className="mt-1 text-xs">
                {n.author?.name ?? t('management')} · {dates.dateTime(n.createdAt)}
              </p>
            </li>
          ))}
        </ul>
      )}
      {canAdd ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (body.trim()) add.mutate();
          }}
        >
          <label htmlFor="note-body" className="sr-only">
            {t('addNote')}
          </label>
          <textarea
            id="note-body"
            rows={2}
            value={body}
            maxLength={4000}
            dir="auto"
            onChange={(e) => {
              setBody(e.target.value);
            }}
            placeholder={t('notePlaceholder')}
            className="resize-y rounded-lg border border-line bg-surface px-3 py-2 text-sm placeholder:text-muted focus:border-primary focus:outline-none"
          />
          <ProblemNote error={add.error} />
          <Button type="submit" size="sm" busy={add.isPending} disabled={!body.trim()}>
            {t('addNote')}
          </Button>
        </form>
      ) : null}
    </section>
  );
}

/** What the customer filled in on a Meta lead form before this chat began (ADR 0041). */
function LeadAnswers({ id }: { id: string }) {
  const t = useTranslations('leads');
  const leads = useQuery({
    queryKey: ['leads', 'conversation', id],
    queryFn: () => api<LeadView[]>(`/leads/conversations/${id}`),
  });
  if (!leads.data?.length) return null;
  return (
    <section aria-labelledby="leads-h" className="border-b border-line px-4 pt-4">
      <h3 id="leads-h" className="font-semibold">
        {t('panelTitle')}
      </h3>
      <ul className="flex flex-col divide-y divide-line">
        {leads.data.map((l) => (
          <LeadRow key={l.id} lead={l} />
        ))}
      </ul>
    </section>
  );
}

/** Every photo, video, audio clip and document in the chat, newest first, ready to download. */
function Files({ id }: { id: string }) {
  const t = useTranslations('inbox');
  const locale = useLocale();
  const files = useQuery({
    queryKey: ['inbox', 'files', id],
    queryFn: () => api<ChatFileView[]>(`/inbox/conversations/${id}/files`),
  });
  const stored = files.data?.filter((f) => f.status === 'stored') ?? [];
  const photos = stored.filter((f) => f.kind === 'image' || f.kind === 'sticker');
  const others = stored.filter((f) => f.kind !== 'image' && f.kind !== 'sticker');
  return (
    <section aria-labelledby="files-h" className="flex flex-col gap-3 border-b border-line p-4">
      <h3 id="files-h" className="font-semibold">
        {t('mediaAndDocs')}
        {stored.length ? (
          <span className="ms-1 text-sm font-normal text-muted">({stored.length})</span>
        ) : null}
      </h3>
      {files.isPending ? (
        <Spinner label={t('loading')} />
      ) : files.error ? (
        <ProblemNote error={files.error} />
      ) : stored.length === 0 ? (
        <p className="text-sm text-muted">{t('noFiles')}</p>
      ) : (
        <>
          {photos.length ? (
            <ul className="grid grid-cols-3 gap-1.5">
              {photos.slice(0, 9).map((f) => (
                <li key={f.id}>
                  <a
                    href={fileUrl(f.id)}
                    target="_blank"
                    rel="noopener"
                    aria-label={f.fileName ?? t('kind_image')}
                  >
                    <img
                      src={fileUrl(f.id)}
                      alt=""
                      loading="lazy"
                      className="aspect-square w-full rounded object-cover"
                    />
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
          {others.length ? (
            <ul className="flex flex-col gap-1">
              {others.slice(0, 20).map((f) => {
                const Icon = f.kind === 'video' ? Video : f.kind === 'audio' ? Mic : FileText;
                return (
                  <li key={f.id}>
                    <a
                      href={fileUrl(f.id, true)}
                      download={f.fileName ?? undefined}
                      className="flex items-center gap-2 rounded px-1 py-1.5 text-sm hover:bg-surface2"
                    >
                      <Icon className="size-4 shrink-0 text-muted" aria-hidden />
                      <span className="min-w-0 flex-1 truncate" dir="auto">
                        {f.fileName ?? t(`kind_${f.kind}` as 'kind_document')}
                      </span>
                      <span className="shrink-0 text-xs text-muted">
                        {formatSize(f.fileSize, locale)}
                      </span>
                      <Download className="size-4 shrink-0 text-muted" aria-label={t('download')} />
                    </a>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </>
      )}
    </section>
  );
}

/** Fix the person's name, what kind of contact they are, and the language they prefer. */
function EditContactDialog({ c, onClose }: { c: ConversationDetail; onClose: () => void }) {
  const t = useTranslations('inbox');
  const tc = useTranslations('common');
  const refresh = useRefreshInbox();
  const [name, setName] = useState(c.contact.displayName);
  const [type, setType] = useState(c.contact.type);
  const [language, setLanguage] = useState(c.contact.preferredLanguage ?? '');
  const save = useMutation({
    mutationFn: () =>
      api(`/inbox/conversations/${c.id}/contact`, {
        method: 'PATCH',
        body: { displayName: name, type, preferredLanguage: language || null },
      }),
    onSuccess: () => {
      void refresh();
      onClose();
    },
  });
  const errors = save.error instanceof ApiError ? save.error.fieldErrors() : {};
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t('editContact')}
      description={t('editContactHelp')}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label={t('contactName')} error={errors.displayName}>
          {(p) => (
            <Input
              {...p}
              value={name}
              maxLength={120}
              required
              dir="auto"
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          )}
        </Field>
        <Field label={t('contactType')} error={errors.type}>
          {(p) => (
            <Select
              {...p}
              value={type}
              onChange={(e) => {
                setType(e.target.value);
              }}
            >
              {CONTACT_TYPES.map((k) => (
                <option key={k} value={k}>
                  {t(`contactType_${k}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('contactLanguage')} error={errors.preferredLanguage}>
          {(p) => (
            <Select
              {...p}
              value={language}
              onChange={(e) => {
                setLanguage(e.target.value);
              }}
            >
              <option value="">{t('notSet')}</option>
              {CONTACT_LANGUAGES.map((k) => (
                <option key={k} value={k}>
                  {t(`language_${k}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {Object.keys(errors).length ? null : <ProblemNote error={save.error} />}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {tc('cancel')}
          </Button>
          <Button type="submit" busy={save.isPending}>
            {tc('save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Older messages from WhatsApp's "Export chat" file (ADR 0035): beyond the 6 months Meta copies.
 * If the file does not show which side is ours, the person picks their name and it runs again.
 */
function ImportExport({ c }: { c: ConversationDetail }) {
  const t = useTranslations('inbox');
  const dates = useDates();
  const refresh = useRefreshInbox();
  const [file, setFile] = useState<File | null>(null);
  const [businessName, setBusinessName] = useState('');
  const [result, setResult] = useState<ImportChatExportResult | null>(null);
  const run = useMutation({
    mutationFn: (f: File) => {
      const form = new FormData();
      form.set('file', f);
      if (businessName) form.set('businessName', businessName);
      return upload<ImportChatExportResult>(`/inbox/conversations/${c.id}/import-export`, form);
    },
    onSuccess: async (r) => {
      setResult(r);
      if (!r.needsSender) await refresh();
    },
  });
  return (
    <div className="flex flex-col gap-2 border-b border-line p-4 text-sm">
      <label className="flex w-fit cursor-pointer items-center gap-2 text-link hover:underline">
        <FileUp className="size-4" aria-hidden />
        {t('importExport')}
        <input
          type="file"
          accept=".txt,.zip,text/plain,application/zip"
          className="sr-only"
          onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            e.target.value = '';
            if (!f) return;
            setFile(f);
            setResult(null);
            setBusinessName('');
            run.mutate(f);
          }}
        />
      </label>
      <p className="text-xs text-muted">{t('importExportHelp')}</p>
      {run.isPending ? <Spinner /> : null}
      {result?.needsSender && file ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run.mutate(file);
          }}
        >
          <Field label={t('importWhoIsUs')}>
            {(p) => (
              <Select
                {...p}
                value={businessName}
                onChange={(e) => {
                  setBusinessName(e.target.value);
                }}
              >
                <option value="">—</option>
                {result.participants.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <div>
            <Button type="submit" size="sm" busy={run.isPending} disabled={!businessName}>
              {t('importRun')}
            </Button>
          </div>
        </form>
      ) : null}
      {result && !result.needsSender ? (
        <p role="status" className="text-success">
          {result.imported
            ? t('importDone', {
                count: result.imported,
                files: result.files,
                from: result.from ? dates.day(result.from) : '',
                to: result.to ? dates.day(result.to) : '',
              })
            : t('importNothing')}
        </p>
      ) : null}
      <ProblemNote error={run.error} />
    </div>
  );
}
