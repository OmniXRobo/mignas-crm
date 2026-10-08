import { Injectable } from '@nestjs/common';
import type { Prisma } from '@flydesk/db';
import {
  baseMime,
  fillPlaceholders,
  mediaKindFor,
  type MessageContent,
  type MessageView,
  type sendTemplateSchema,
  scopeFilter,
  type TemplateComponent,
  type TemplateList,
  templateForm,
  type TemplateStatus,
  templateStatusSchema,
  type TemplateView,
} from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { GraphClient } from '../whatsapp/graph.client.js';
import { InboxService, type Outgoing } from './inbox.service.js';
import { MediaService } from '../media/media.service.js';

const TOKEN_CONTEXT = 'channel_account.access_token';
/** The list is copied from Meta again when older than this (Meta also tells us of changes). */
const STALE_MS = 15 * 60_000;
/** "Refresh" more often than this just returns the current copy. */
const MIN_SYNC_GAP_MS = 20_000;
const MAX_PAGES = 50;

type TemplateRow = Prisma.MessageTemplateGetPayload<object>;
type SendInput = z.output<typeof sendTemplateSchema>;

interface MetaTemplate {
  id?: string;
  name?: string;
  language?: string;
  status?: string;
  category?: string;
  parameter_format?: string;
  components?: TemplateComponent[];
  rejected_reason?: string;
}

/**
 * WhatsApp message templates (ADR 0019): a copy of the templates approved in Meta's WhatsApp
 * Manager, and sending them in a chat, which WhatsApp allows at any time (unlike free text, which
 * needs the customer to have written in the last 24 hours).
 */
@Injectable()
export class TemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly graph: GraphClient,
    private readonly inbox: InboxService,
    private readonly media: MediaService,
  ) {}

  /** Templates for a chat's number, copied again from Meta first when the copy is old. */
  async forConversation(actor: StaffActor, conversationId: string): Promise<TemplateList> {
    const row = await this.inbox.load(actor, conversationId);
    if (!this.inbox.allowed(actor, 'conversation.reply', row)) throw Problem.forbidden();
    return this.list(actor, row.channelAccountId, false);
  }

  async list(actor: StaffActor, channelAccountId: string, force: boolean): Promise<TemplateList> {
    if (!scopeFilter(actor, 'conversation.reply')) throw Problem.forbidden();
    let account = await this.prisma.db.channelAccount.findFirst({
      where: { id: channelAccountId, organizationId: actor.organizationId },
    });
    if (!account) throw Problem.notFound();
    const age = account.templatesSyncedAt
      ? Date.now() - account.templatesSyncedAt.getTime()
      : Infinity;
    if (account.wabaId && (age > STALE_MS || (force && age > MIN_SYNC_GAP_MS))) {
      await this.sync(account.id);
      account = await this.prisma.db.channelAccount.findUniqueOrThrow({
        where: { id: account.id },
      });
    }
    const rows = account.wabaId
      ? await this.prisma.db.messageTemplate.findMany({
          where: { organizationId: actor.organizationId, wabaId: account.wabaId },
          orderBy: [{ name: 'asc' }, { language: 'asc' }],
          take: 2000,
        })
      : [];
    return {
      templates: rows.map(view),
      syncedAt: account.templatesSyncedAt?.toISOString() ?? null,
      syncError: account.templatesSyncError,
    };
  }

  /**
   * Copies every template of the number's WhatsApp account from Meta. A failure keeps the old
   * copy and is shown next to the list.
   */
  private async sync(channelAccountId: string): Promise<void> {
    const account = await this.prisma.db.channelAccount.findUniqueOrThrow({
      where: { id: channelAccountId },
    });
    const wabaId = account.wabaId;
    if (!wabaId) return;
    const fail = (message: string) =>
      this.prisma.db.channelAccount.updateMany({
        where: { organizationId: account.organizationId, wabaId },
        data: { templatesSyncedAt: new Date(), templatesSyncError: message.slice(0, 500) },
      });
    if (!account.enabled || !account.accessTokenEnc) {
      await fail('This WhatsApp number is paused or not connected.');
      return;
    }
    const token = this.crypto.decrypt(account.accessTokenEnc, TOKEN_CONTEXT);
    const fields = 'id,name,language,status,category,parameter_format,components,rejected_reason';
    const found: MetaTemplate[] = [];
    let after: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const q = new URLSearchParams({ fields, limit: '100', ...(after ? { after } : {}) });
      const res = await this.graph.call<{
        data?: MetaTemplate[];
        paging?: { cursors?: { after?: string }; next?: string };
      }>('GET', `${wabaId}/message_templates?${q.toString()}`, token);
      if (!res.ok) {
        await fail(res.error.message);
        return;
      }
      found.push(...(res.data.data ?? []));
      after = res.data.paging?.next ? res.data.paging.cursors?.after : undefined;
      if (!after) break;
    }
    const valid = found.filter(
      (t): t is MetaTemplate & { id: string; name: string; language: string } =>
        Boolean(t.id && t.name && t.language),
    );
    await this.prisma.db.$transaction(
      async (tx) => {
        for (const t of valid) {
          const data = {
            name: t.name,
            language: t.language,
            category: (t.category ?? 'UTILITY').toUpperCase(),
            status: (t.status ?? 'PENDING').toUpperCase(),
            parameterFormat: t.parameter_format?.toLowerCase() === 'named' ? 'named' : 'positional',
            components: (t.components ?? []) as unknown as Prisma.InputJsonValue,
            reason: t.rejected_reason && t.rejected_reason !== 'NONE' ? t.rejected_reason : null,
          };
          await tx.messageTemplate.upsert({
            where: {
              organizationId_wabaId_externalId: {
                organizationId: account.organizationId,
                wabaId,
                externalId: t.id,
              },
            },
            create: { organizationId: account.organizationId, wabaId, externalId: t.id, ...data },
            update: data,
          });
        }
        // Deleted in WhatsApp Manager: gone here too (sent messages keep their own copy).
        await tx.messageTemplate.deleteMany({
          where: {
            organizationId: account.organizationId,
            wabaId,
            externalId: { notIn: valid.map((t) => t.id) },
          },
        });
        await tx.channelAccount.updateMany({
          where: { organizationId: account.organizationId, wabaId },
          data: { templatesSyncedAt: new Date(), templatesSyncError: null },
        });
      },
      { timeout: 30_000 },
    );
  }

  /** Sends an approved template in a chat, with its variables filled in. */
  async send(
    actor: StaffActor,
    conversationId: string,
    input: SendInput,
    file: { buffer: Buffer; mimetype: string; originalname: string; size: number } | undefined,
  ): Promise<MessageView> {
    const row = await this.inbox.load(actor, conversationId);
    if (!this.inbox.allowed(actor, 'conversation.reply', row)) throw Problem.forbidden();
    const existing = await this.prisma.db.message.findFirst({
      where: { id: input.clientId, conversationId: row.id },
      select: { id: true },
    });
    // A retried click: InboxService.send returns the stored copy without sending again.
    if (existing) return this.inbox.send(actor, row.id, input.clientId, undefined, retryOnly());
    const t = await this.prisma.db.messageTemplate.findFirst({
      where: { id: input.templateId, organizationId: actor.organizationId },
    });
    if (!t || t.wabaId !== row.channelAccount.wabaId) throw Problem.notFound();
    const v = view(t);
    if (!v.sendable)
      throw Problem.conflict(
        v.status !== 'APPROVED'
          ? 'This template is not approved by WhatsApp yet.'
          : 'This kind of template cannot be sent from the CRM.',
      );
    const form = templateForm(v.components);
    const named = t.parameterFormat === 'named';
    const errors: { path: string; message: string }[] = [];
    const need = (group: 'header' | 'body', names: string[], values: Record<string, string>) => {
      for (const n of names)
        if (!values[n]?.trim())
          errors.push({ path: `${group}.${n}`, message: 'Fill in every variable.' });
    };
    const param = (name: string, text: string) =>
      named ? { type: 'text', parameter_name: name, text } : { type: 'text', text };

    let headerText: string | undefined;
    let headerParams: (mediaId: string | null) => Record<string, unknown>[] = () => [];
    let upload: Outgoing['file'];
    const header = form.header;
    if (header?.kind === 'text') {
      need('header', header.params, input.header);
      headerText = fillPlaceholders(header.text, input.header);
      if (header.params.length)
        headerParams = () => header.params.map((n) => param(n, input.header[n] ?? ''));
    } else if (header?.kind === 'location') {
      const loc = input.location;
      if (!loc) errors.push({ path: 'location', message: 'Choose the location to show.' });
      else {
        headerText = loc.name ?? loc.address;
        headerParams = () => [
          {
            type: 'location',
            location: {
              latitude: String(loc.latitude),
              longitude: String(loc.longitude),
              ...(loc.name ? { name: loc.name } : {}),
              ...(loc.address ? { address: loc.address } : {}),
            },
          },
        ];
      }
    } else if (header) {
      const kind = header.kind;
      if (!file?.size) errors.push({ path: 'file', message: `Choose the ${kind} to send.` });
      else {
        this.media.storage();
        const bytes = new Uint8Array(file.buffer);
        const mimeType = baseMime(file.mimetype || 'application/octet-stream');
        const check = mediaKindFor(mimeType, bytes.byteLength, kind);
        if (!check.ok || check.kind !== kind)
          errors.push({
            path: 'file',
            message:
              check.ok || check.reason !== 'size'
                ? `This template needs a ${kind} that WhatsApp accepts.`
                : 'This file is too large for WhatsApp.',
          });
        else {
          await this.media.scan(bytes);
          const fileName = cleanName(file.originalname, kind);
          upload = { kind, mimeType, fileName, bytes };
          headerParams = (mediaId) => [
            {
              type: kind,
              [kind]: {
                id: mediaId,
                ...(kind === 'document' ? { filename: fileName } : {}),
              },
            },
          ];
        }
      }
    }
    need('body', form.body.params, input.body);
    const buttonComponents: Record<string, unknown>[] = [];
    for (const b of form.buttons) {
      if (!b.param) continue;
      const value = input.buttons[String(b.index)]?.trim();
      if (!value) {
        errors.push({ path: `buttons.${String(b.index)}`, message: 'Fill in every variable.' });
        continue;
      }
      buttonComponents.push(
        b.param.kind === 'url'
          ? {
              type: 'button',
              sub_type: 'url',
              index: String(b.index),
              parameters: [param(b.param.name, value)],
            }
          : {
              type: 'button',
              sub_type: 'copy_code',
              index: b.index,
              parameters: [{ type: 'coupon_code', coupon_code: value }],
            },
      );
    }
    if (errors.length) throw Problem.validation(errors);

    const body = fillPlaceholders(form.body.text, input.body);
    const content: MessageContent = {
      kind: 'template',
      name: t.name,
      language: t.language,
      ...(headerText ? { header: headerText } : {}),
      body,
      ...(form.footer ? { footer: form.footer } : {}),
      ...(form.buttons.length ? { buttons: form.buttons.map((b) => b.text) } : {}),
    };
    const bodyParams = form.body.params.map((n) => param(n, input.body[n] ?? ''));
    const out: Outgoing = {
      type: 'template',
      content,
      anyTime: true,
      ...(upload ? { file: upload } : {}),
      payload: (mediaId) => {
        const hp = headerParams(mediaId);
        return {
          name: t.name,
          language: { code: t.language },
          components: [
            ...(hp.length ? [{ type: 'header', parameters: hp }] : []),
            ...(bodyParams.length ? [{ type: 'body', parameters: bodyParams }] : []),
            ...buttonComponents,
          ],
        };
      },
    };
    const sent = await this.inbox.send(actor, row.id, input.clientId, undefined, out);
    await this.audit.record({
      organizationId: actor.organizationId,
      action: 'conversation.template_sent',
      actorId: actor.userId,
      impersonatorId: actor.impersonatorId,
      entityType: 'conversation',
      entityId: row.id,
      metadata: { messageId: sent.id, template: t.name, language: t.language },
    });
    return sent;
  }
}

/** An Outgoing that is never sent: InboxService.send finds the stored copy first. */
function retryOnly(): Outgoing {
  return {
    type: 'template',
    content: { kind: 'template', name: '', language: '' },
    anyTime: true,
    payload: () => ({}),
  };
}

function statusOf(s: string): TemplateStatus {
  const r = templateStatusSchema.safeParse(s);
  return r.success ? r.data : 'OTHER';
}

function view(t: TemplateRow): TemplateView {
  const components = (Array.isArray(t.components)
    ? t.components
    : []) as unknown as TemplateComponent[];
  const status = statusOf(t.status);
  const form = templateForm(components);
  return {
    id: t.id,
    name: t.name,
    language: t.language,
    category: t.category,
    status,
    parameterFormat: t.parameterFormat === 'named' ? 'named' : 'positional',
    components,
    reason: t.reason,
    // Authentication templates carry one-time codes for sign-in flows, not chat messages.
    sendable: status === 'APPROVED' && t.category !== 'AUTHENTICATION' && !form.unsupported,
    updatedAt: t.updatedAt.toISOString(),
  };
}

function cleanName(name: string, kind: string): string {
  const base = (name.split(/[\\/]/).pop() ?? '').replace(/[\p{Cc}"<>|:*?]/gu, '').trim();
  return base.slice(-200) || kind;
}
