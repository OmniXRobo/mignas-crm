'use client';

import {
  type ConversationDetail,
  fillPlaceholders,
  type MessageContent,
  type MessageView,
  type SendTemplateRequest,
  templateForm,
} from '@flydesk/shared';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { api, upload } from '@/lib/api';
import { useToast } from '../toast';
import { mimeOf } from './files';
import { useRefreshInbox } from './hooks';
import type { ProductsSend } from './products';
import type { TemplateSend } from './templates';

/** A message on its way: shown at once, replaced by the server's copy when it lands. */
export interface Pending {
  m: MessageView;
  progress?: number;
}

export interface PendingSink {
  add: (p: Pending) => void;
  progress: (id: string, fraction: number) => void;
  done: (id: string) => void;
}

function draft(content: MessageContent, replyTo: MessageView | null, id: string): MessageView {
  return {
    id,
    createdAt: new Date().toISOString(),
    direction: 'outbound',
    type: content.kind,
    status: 'queued',
    content,
    replyToExternalId: replyTo?.externalId ?? null,
    externalId: null,
    sentBy: null,
    error: null,
    attachments: [],
    reactions: [],
    origin: null,
  };
}

/**
 * Sending for the composer: every message gets a client id first, so pressing Send again after
 * a network error can never send it twice (the API returns the stored copy).
 */
export function useSender(c: ConversationDetail, sink: PendingSink) {
  const t = useTranslations('inbox');
  const toast = useToast();
  const refresh = useRefreshInbox();

  const finish = useCallback(
    async (id: string, m: MessageView | null, error: unknown) => {
      await refresh();
      sink.done(id);
      if (m?.status === 'failed') toast(t('notDelivered'), 'danger');
      if (error) toast(error instanceof Error ? error.message : t('sendFailed'), 'danger');
    },
    [refresh, sink, t, toast],
  );

  const sendText = useCallback(
    async (body: string, replyTo: MessageView | null): Promise<boolean> => {
      const clientId = crypto.randomUUID();
      sink.add({ m: draft({ kind: 'text', body }, replyTo, clientId) });
      try {
        const m = await api<MessageView>(`/inbox/conversations/${c.id}/messages`, {
          body: { body, clientId, ...(replyTo ? { replyToMessageId: replyTo.id } : {}) },
        });
        await finish(clientId, m, null);
        return true;
      } catch (e) {
        await finish(clientId, null, e);
        return false;
      }
    },
    [c.id, finish, sink],
  );

  const sendFile = useCallback(
    async (
      file: File,
      opts: { caption?: string; voice?: boolean; replyTo?: MessageView | null },
    ): Promise<void> => {
      const clientId = crypto.randomUUID();
      const mime = mimeOf(file);
      const kind = opts.voice
        ? 'audio'
        : mime.startsWith('image/')
          ? 'image'
          : mime.startsWith('video/')
            ? 'video'
            : mime.startsWith('audio/')
              ? 'audio'
              : 'document';
      const content: MessageContent =
        kind === 'audio'
          ? { kind, fileName: file.name, mimeType: mime, ...(opts.voice ? { voice: true } : {}) }
          : {
              kind,
              fileName: file.name,
              mimeType: mime,
              ...(opts.caption ? { caption: opts.caption } : {}),
            };
      sink.add({ m: draft(content, opts.replyTo ?? null, clientId), progress: 0 });
      const form = new FormData();
      form.set('clientId', clientId);
      if (opts.caption) form.set('caption', opts.caption);
      if (opts.voice) form.set('voice', 'true');
      if (opts.replyTo) form.set('replyToMessageId', opts.replyTo.id);
      form.set('file', new File([file], file.name, { type: mime }));
      try {
        const m = await upload<MessageView>(`/inbox/conversations/${c.id}/media`, form, (p) => {
          sink.progress(clientId, p);
        });
        await finish(clientId, m, null);
      } catch (e) {
        await finish(clientId, null, e);
      }
    },
    [c.id, finish, sink],
  );

  const sendLocation = useCallback(
    async (place: { latitude: number; longitude: number; name?: string; address?: string }) => {
      const clientId = crypto.randomUUID();
      sink.add({ m: draft({ kind: 'location', ...place }, null, clientId) });
      try {
        const m = await api<MessageView>(`/inbox/conversations/${c.id}/location`, {
          body: { ...place, clientId },
        });
        await finish(clientId, m, null);
      } catch (e) {
        await finish(clientId, null, e);
      }
    },
    [c.id, finish, sink],
  );

  const sendContact = useCallback(
    async (card: { name: string; phones: string[] }) => {
      const clientId = crypto.randomUUID();
      sink.add({ m: draft({ kind: 'contacts', contacts: [card] }, null, clientId) });
      try {
        const m = await api<MessageView>(`/inbox/conversations/${c.id}/contacts`, {
          body: { contacts: [card], clientId },
        });
        await finish(clientId, m, null);
      } catch (e) {
        await finish(clientId, null, e);
      }
    },
    [c.id, finish, sink],
  );

  const sendTemplate = useCallback(
    async (s: TemplateSend): Promise<void> => {
      const clientId = crypto.randomUUID();
      const form = templateForm(s.template.components);
      const headerText =
        form.header?.kind === 'text'
          ? fillPlaceholders(form.header.text, s.header)
          : (s.location?.name ?? s.location?.address);
      sink.add({
        m: draft(
          {
            kind: 'template',
            name: s.template.name,
            language: s.template.language,
            ...(headerText ? { header: headerText } : {}),
            body: fillPlaceholders(form.body.text, s.body),
            ...(form.footer ? { footer: form.footer } : {}),
            ...(form.buttons.length ? { buttons: form.buttons.map((b) => b.text) } : {}),
          },
          null,
          clientId,
        ),
        ...(s.file ? { progress: 0 } : {}),
      });
      const data: SendTemplateRequest = {
        clientId,
        templateId: s.template.id,
        header: s.header,
        body: s.body,
        buttons: s.buttons,
        ...(s.location ? { location: s.location } : {}),
      };
      const fd = new FormData();
      fd.set('data', JSON.stringify(data));
      if (s.file) fd.set('file', new File([s.file], s.file.name, { type: mimeOf(s.file) }));
      try {
        const m = await upload<MessageView>(`/inbox/conversations/${c.id}/template`, fd, (p) => {
          sink.progress(clientId, p);
        });
        await finish(clientId, m, null);
      } catch (e) {
        await finish(clientId, null, e);
      }
    },
    [c.id, finish, sink],
  );

  const sendProducts = useCallback(
    async ({ preview, ...req }: ProductsSend): Promise<void> => {
      const clientId = crypto.randomUUID();
      sink.add({ m: draft(preview, null, clientId) });
      try {
        const m = await api<MessageView>(`/inbox/conversations/${c.id}/products`, {
          body: { ...req, clientId },
        });
        await finish(clientId, m, null);
      } catch (e) {
        await finish(clientId, null, e);
      }
    },
    [c.id, finish, sink],
  );

  return { sendText, sendFile, sendLocation, sendContact, sendTemplate, sendProducts };
}
