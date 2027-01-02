import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { type Prisma, recordAssignment } from '@flydesk/db';
import {
  type AssignmentEventView,
  type AttachmentView,
  baseMime,
  type BulkAssignResult,
  type ChannelOption,
  type StartChatResult,
  waDigits,
  type StaffOption,
  type ChatFileView,
  type ConversationDetail,
  type DealSide,
  type ConversationListQuery,
  type ConversationSummary,
  type AutoAssignInput,
  type AutoAssignView,
  type AdSourceView,
  type InboxCounts,
  type LabelColor,
  type MessageContent,
  type MessagePage,
  type MessageView,
  type ForwardRequest,
  type ForwardResult,
  mediaKindFor,
  type NoteView,
  type PermissionKey,
  type SendableMediaKind,
  type SendContactsRequest,
  type SendLocationRequest,
  type sendMediaFieldsSchema,
  WA_MEDIA_RULES,
  SERVICE_WINDOW_MS,
  scopeFilter,
  type updateChatContactSchema,
} from '@flydesk/shared';
import { linkLeads, mediaKey, previewOf, resolveContact, type StoredObject } from '@flydesk/inbox';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { visibleUsers } from '../users/founder-privacy.js';
import { fieldValues, toFieldView } from './client-fields.js';
import { GraphClient } from '../whatsapp/graph.client.js';
import { WhatsAppQrService } from '../whatsapp/whatsapp-qr.service.js';
import { MediaService } from '../media/media.service.js';

const TOKEN_CONTEXT = 'channel_account.access_token';
const PAGE = 50;

const ROW_INCLUDE = {
  contact: { include: { identities: true, status: true } },
  channelAccount: true,
  labels: { include: { label: true } },
  adSource: { select: { id: true, headline: true, sourceUrl: true } },
} as const;

export type Row = Prisma.ConversationGetPayload<{ include: typeof ROW_INCLUDE }>;

/**
 * The shared inbox (docs/RBAC_MATRIX.md, "Conversations"):
 * - Managers see and reply in their department's chats and assign them.
 * - Executives see chats assigned to them plus their departments' unassigned queue; replying to
 *   a queued chat claims it.
 * - Owners and the Founder see everything.
 */
@Injectable()
export class InboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly graph: GraphClient,
    private readonly media: MediaService,
    private readonly qr: WhatsAppQrService,
  ) {}

  // ───────────── Access ─────────────

  /** Row scope for a permission; also used by CallsService. */
  where(actor: StaffActor, key: PermissionKey): Prisma.ConversationWhereInput {
    const f = scopeFilter(actor, key);
    if (!f) throw Problem.forbidden();
    const base = { organizationId: actor.organizationId };
    switch (f.kind) {
      case 'all':
        return base;
      case 'branch':
        return { ...base, branchId: f.branchId };
      case 'department':
        return { ...base, departmentId: { in: [...f.departmentIds] } };
      case 'team':
      case 'own':
        return {
          ...base,
          OR: [
            { assigneeId: actor.userId },
            // The open queue: chats nobody holds yet, on the number's department or no department.
            // Never a colleague's own WhatsApp: only its owner and managers see those (ADR 0073).
            {
              assigneeId: null,
              AND: [
                {
                  OR: [{ departmentId: { in: [...actor.departmentIds] } }, { departmentId: null }],
                },
                {
                  OR: [
                    { channelAccount: { onBusinessApp: false } },
                    { channelAccount: { ownerUserId: null } },
                    { channelAccount: { ownerUserId: actor.userId } },
                  ],
                },
              ],
            },
          ],
        };
    }
  }

  allowed(
    actor: StaffActor,
    key: PermissionKey,
    c: {
      assigneeId: string | null;
      departmentId: string | null;
      branchId: string;
      channelAccount: { onBusinessApp: boolean; ownerUserId: string | null };
    },
  ): boolean {
    const f = scopeFilter(actor, key);
    if (!f) return false;
    switch (f.kind) {
      case 'all':
        return true;
      case 'branch':
        return c.branchId === f.branchId;
      case 'department':
        return Boolean(c.departmentId && f.departmentIds.includes(c.departmentId));
      case 'team':
      case 'own':
        return (
          c.assigneeId === actor.userId ||
          (c.assigneeId === null &&
            (!c.channelAccount.onBusinessApp ||
              c.channelAccount.ownerUserId === null ||
              c.channelAccount.ownerUserId === actor.userId) &&
            (c.departmentId === null || actor.departmentIds.includes(c.departmentId)))
        );
    }
  }

  async load(actor: StaffActor, id: string): Promise<Row> {
    const row = await this.prisma.db.conversation.findFirst({
      where: { AND: [{ id }, this.where(actor, 'conversation.read')] },
      include: ROW_INCLUDE,
    });
    if (!row) throw Problem.notFound();
    return row;
  }

  /** The business's base currency, for deals that have none yet. */
  async baseCurrency(actor: StaffActor): Promise<string> {
    const org = await this.prisma.db.organization.findUnique({
      where: { id: actor.organizationId },
      select: { baseCurrency: true },
    });
    return org?.baseCurrency ?? 'AED';
  }

  /** Display names, leaving out anyone the actor may not see (the hidden Founder). */
  async names(actor: StaffActor, ids: (string | null)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((x): x is string => Boolean(x)))];
    if (!unique.length) return new Map();
    const users = await this.prisma.db.user.findMany({
      where: { id: { in: unique }, ...visibleUsers(actor) },
      select: { id: true, displayName: true },
    });
    return new Map(users.map((u) => [u.id, u.displayName]));
  }

  private person(names: Map<string, string>, id: string | null) {
    if (!id) return null;
    const name = names.get(id);
    return name === undefined ? null : { id, name };
  }

  private summary(row: Row, names: Map<string, string>): ConversationSummary {
    const wa = row.contact.identities.find((i) => i.channel === 'whatsapp');
    return {
      id: row.id,
      status: row.status,
      contact: {
        id: row.contact.id,
        displayName: row.contact.displayName,
        phone: wa?.phoneE164 ?? null,
        type: row.contact.type,
        username: wa?.username ?? null,
        status:
          row.contact.status && !row.contact.status.deletedAt
            ? {
                id: row.contact.status.id,
                name: row.contact.status.name,
                color: row.contact.status.color as LabelColor,
                closed: row.contact.status.closed,
              }
            : null,
      },
      channel: {
        id: row.channelAccount.id,
        name: row.channelAccount.name,
        kind: row.channelAccount.kind,
      },
      assignee: this.person(names, row.assigneeId),
      // Held by someone the viewer may not see (the Founder, ADR 0015): shown as "Management".
      heldByManagement: row.assigneeId !== null && this.person(names, row.assigneeId) === null,
      lastMessageAt: row.lastMessageAt?.toISOString() ?? null,
      lastMessagePreview: row.lastMessagePreview,
      lastMessageDirection: row.lastMessageDir,
      lastMessageKind: row.lastMessageKind,
      unreadCount: row.unreadCount,
      windowClosesAt: row.lastInboundAt
        ? new Date(row.lastInboundAt.getTime() + SERVICE_WINDOW_MS).toISOString()
        : null,
      labels: row.labels
        .filter((l) => !l.label.deletedAt)
        .map((l) => ({ id: l.label.id, name: l.label.name, color: l.label.color as LabelColor }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      ad: row.adSource
        ? { id: row.adSource.id, headline: row.adSource.headline, url: row.adSource.sourceUrl }
        : null,
    };
  }

  // ───────────── Lists ─────────────

  async list(
    actor: StaffActor,
    q: Required<Pick<ConversationListQuery, 'view' | 'status'>> & ConversationListQuery,
  ): Promise<ConversationSummary[]> {
    const and: Prisma.ConversationWhereInput[] = [this.where(actor, 'conversation.read')];
    if (q.view === 'mine') and.push({ assigneeId: actor.userId });
    if (q.view === 'queue') and.push({ assigneeId: null });
    if (q.status === 'open') and.push({ status: { in: ['open', 'snoozed'] } });
    if (q.status === 'resolved') and.push({ status: 'resolved' });
    if (q.channelAccountId) and.push({ channelAccountId: q.channelAccountId });
    if (q.assigneeId) and.push({ assigneeId: q.assigneeId });
    if (q.labelId) and.push({ labels: { some: { labelId: q.labelId } } });
    if (q.before) and.push({ lastMessageAt: { lt: new Date(q.before) } });
    if (q.contactType) and.push({ contact: { type: q.contactType } });
    if (q.statusId === 'none') and.push({ contact: { statusId: null } });
    else if (q.statusId) and.push({ contact: { statusId: q.statusId } });
    if (q.filter === 'unread') and.push({ unreadCount: { gt: 0 } });
    if (q.filter === 'waiting') and.push({ lastMessageDir: 'inbound' });
    // "waiting" lists the longest-waiting customer first; everything else newest first.
    const oldestFirst = q.filter === 'waiting';
    if (q.cursor) {
      const [at = '', id = ''] = q.cursor.split('|');
      if (at === 'none') and.push({ lastMessageAt: null, id: { lt: id } });
      else {
        const t = new Date(at);
        and.push({
          OR: [
            { lastMessageAt: oldestFirst ? { gt: t } : { lt: t } },
            { lastMessageAt: t, id: oldestFirst ? { gt: id } : { lt: id } },
            ...(oldestFirst ? [] : [{ lastMessageAt: null }]),
          ],
        });
      }
    }
    if (q.search) {
      const digits = q.search.replace(/[^\d]/g, '');
      and.push({
        contact: {
          OR: [
            { displayName: { contains: q.search, mode: 'insensitive' } },
            ...(digits.length >= 4
              ? [{ identities: { some: { phoneE164: { contains: digits } } } }]
              : []),
          ],
        },
      });
    }
    const rows = await this.prisma.db.conversation.findMany({
      where: { AND: and },
      include: ROW_INCLUDE,
      orderBy: oldestFirst
        ? [{ lastMessageAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }]
        : [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
      take: PAGE,
    });
    const names = await this.names(
      actor,
      rows.map((r) => r.assigneeId),
    );
    return rows.map((r) => this.summary(r, names));
  }

  async counts(actor: StaffActor): Promise<InboxCounts> {
    const base = this.where(actor, 'conversation.read');
    const open = { status: { in: ['open' as const, 'snoozed' as const] } };
    // Alerts cover the chats this person answers: their own and the waiting queue.
    const mineOrQueue = { OR: [{ assigneeId: actor.userId }, { assigneeId: null }] };
    const [mine, queue, unread, alertUnread, latest] = await Promise.all([
      this.prisma.db.conversation.count({
        where: { AND: [base, open, { assigneeId: actor.userId }] },
      }),
      this.prisma.db.conversation.count({ where: { AND: [base, open, { assigneeId: null }] } }),
      this.prisma.db.conversation.count({
        where: { AND: [base, open, { unreadCount: { gt: 0 } }] },
      }),
      this.prisma.db.conversation.count({
        where: { AND: [base, open, mineOrQueue, { unreadCount: { gt: 0 } }] },
      }),
      this.prisma.db.conversation.aggregate({
        where: { AND: [base, open, mineOrQueue] },
        _max: { lastInboundAt: true },
      }),
    ]);
    return {
      mine,
      queue,
      unread,
      alertUnread,
      latestInboundAt: latest._max.lastInboundAt?.toISOString() ?? null,
    };
  }

  async detail(actor: StaffActor, id: string): Promise<ConversationDetail> {
    const row = await this.load(actor, id);
    const names = await this.names(actor, [row.assigneeId]);
    const dept = row.departmentId
      ? await this.prisma.db.department.findUnique({
          where: { id: row.departmentId },
          select: { key: true, name: true },
        })
      : null;
    const s = this.summary(row, names);
    const wa = row.contact.identities.find((i) => i.channel === 'whatsapp');
    const canReply = this.allowed(actor, 'conversation.reply', row);
    const windowOpen = Boolean(
      row.lastInboundAt && Date.now() < row.lastInboundAt.getTime() + SERVICE_WINDOW_MS,
    );
    const qr = row.channelAccount.linkMethod === 'qr';
    const [linked, optedOut] = qr
      ? await Promise.all([
          this.qr.isLive(row.channelAccount),
          this.qr.optedOut(row.organizationId, row.contactId),
        ])
      : [false, false];
    const channelOk =
      row.channelAccount.enabled && (qr ? linked : Boolean(row.channelAccount.accessTokenEnc));
    // A consultant's phone-app number: replies work here as on any number (ADR 0053), but the
    // chat stays with the number's owner and calls happen on the phone (ADR 0034).
    const onPhone = row.channelAccount.onBusinessApp;
    const main = onPhone && canReply ? await this.mainChannel(row) : null;
    return {
      ...s,
      contact: {
        ...s.contact,
        type: row.contact.type,
        bsuid: wa?.bsuid ?? null,
        profileName: wa?.profileName ?? null,
        preferredLanguage: row.contact.preferredLanguage,
        fields: fieldValues(row.contact.fields),
        deal: {
          side: (row.contact.dealSide as DealSide | null) ?? null,
          valueMinor:
            row.contact.dealValueMinor === null ? null : Number(row.contact.dealValueMinor),
          currency: row.contact.dealCurrency ?? (await this.baseCurrency(actor)),
          commissionMinor:
            row.contact.commissionMinor === null ? null : Number(row.contact.commissionMinor),
        },
      },
      department: dept,
      can: {
        reply: canReply,
        assign: this.allowed(actor, 'conversation.assign', row) && !onPhone,
        claim: row.assigneeId === null && canReply && !onPhone,
        call: canReply && channelOk && row.channelAccount.callingEnabled && !onPhone,
      },
      businessApp: onPhone,
      qr,
      handover: main ? { channelName: main.name } : null,
      replyBlockedReason: !canReply
        ? 'no_permission'
        : !channelOk
          ? 'channel_unavailable'
          : optedOut
            ? 'opted_out'
            : null,
      windowOpen,
    };
  }

  async messages(actor: StaffActor, id: string, before?: string): Promise<MessagePage> {
    const row = await this.load(actor, id);
    const rows = await this.prisma.db.message.findMany({
      where: {
        conversationId: row.id,
        type: { not: 'reaction' },
        ...(before ? { createdAt: { lt: new Date(before) } } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: PAGE + 1,
    });
    const more = rows.length > PAGE;
    const page = rows.slice(0, PAGE);
    const [attachments, reactions, names] = await Promise.all([
      this.prisma.db.attachment.findMany({
        where: { messageId: { in: page.map((m) => m.id) } },
      }),
      this.prisma.db.message.findMany({
        where: { conversationId: row.id, type: 'reaction' },
        orderBy: { createdAt: 'asc' },
        select: { content: true, direction: true },
        take: 1000,
      }),
      this.names(
        actor,
        page.map((m) => m.sentByUserId),
      ),
    ]);
    // Latest reaction per side wins; an empty emoji means it was removed.
    const byTarget = new Map<string, Map<'inbound' | 'outbound', string>>();
    for (const r of reactions) {
      const c = r.content as MessageContent;
      if (c.kind !== 'reaction') continue;
      const m = byTarget.get(c.targetExternalId) ?? new Map<'inbound' | 'outbound', string>();
      m.set(r.direction, c.emoji);
      byTarget.set(c.targetExternalId, m);
    }
    const views = page.map((m): MessageView => {
      const reacts = m.externalId ? byTarget.get(m.externalId) : undefined;
      return {
        id: m.id,
        createdAt: (m.sentAt ?? m.createdAt).toISOString(),
        direction: m.direction,
        type: m.type,
        status: m.status,
        content: m.content as MessageContent,
        replyToExternalId: m.replyToExternalId,
        externalId: m.externalId,
        sentBy: this.person(names, m.sentByUserId),
        error: errorText(m.error),
        attachments: attachments.filter((a) => a.messageId === m.id).map(attachmentView),
        origin: originOf(m.origin),
        reactions: [...(reacts ?? new Map<'inbound' | 'outbound', string>())]
          .filter(([, emoji]) => emoji)
          .map(([direction, emoji]) => ({ emoji, direction })),
      };
    });
    const last = page.at(-1);
    return {
      messages: views.reverse(),
      nextBefore: more && last ? last.createdAt.toISOString() : null,
    };
  }

  // ───────────── Actions ─────────────

  /**
   * Opening a chat clears its unread count and tells WhatsApp, so the customer sees blue ticks
   * (Meta marks that message and every earlier one read). Meta refusing is only logged on the
   * message: reading the chat must never fail because of it.
   */
  async markRead(actor: StaffActor, id: string): Promise<void> {
    const row = await this.load(actor, id);
    if (row.unreadCount === 0) return;
    await this.prisma.db.conversation.update({ where: { id: row.id }, data: { unreadCount: 0 } });
    const account = row.channelAccount;
    if (!account.enabled || !account.accessTokenEnc || !account.phoneNumberId) return;
    // Opening a phone-app chat here must never show the customer blue ticks (ADR 0034).
    if (account.onBusinessApp) return;
    const last = await this.prisma.db.message.findFirst({
      where: {
        conversationId: row.id,
        direction: 'inbound',
        externalId: { not: null },
        type: { notIn: ['reaction', 'call'] },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { externalId: true },
    });
    if (!last?.externalId) return;
    const token = this.crypto.decrypt(account.accessTokenEnc, TOKEN_CONTEXT);
    await this.graph.call('POST', `${account.phoneNumberId}/messages`, token, {
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: last.externalId,
    });
  }

  // ───────────── Sending ─────────────

  async sendText(
    actor: StaffActor,
    id: string,
    input: { body: string; replyToMessageId?: string | undefined; clientId: string },
  ): Promise<MessageView> {
    return this.send(actor, id, input.clientId, input.replyToMessageId, {
      type: 'text',
      content: { kind: 'text', body: input.body },
      payload: () => ({ body: input.body, preview_url: false }),
    });
  }

  async sendLocation(
    actor: StaffActor,
    id: string,
    input: SendLocationRequest,
  ): Promise<MessageView> {
    const place = {
      latitude: input.latitude,
      longitude: input.longitude,
      ...(input.name ? { name: input.name } : {}),
      ...(input.address ? { address: input.address } : {}),
    };
    return this.send(actor, id, input.clientId, input.replyToMessageId, {
      type: 'location',
      content: { kind: 'location', ...place },
      payload: () => place,
    });
  }

  /** Contact cards (WhatsApp's "Contact" attachment). */
  async sendContacts(
    actor: StaffActor,
    id: string,
    input: SendContactsRequest,
  ): Promise<MessageView> {
    const contacts = input.contacts.map((c) => ({ name: c.name, phones: c.phones }));
    return this.send(actor, id, input.clientId, input.replyToMessageId, {
      type: 'contacts',
      content: { kind: 'contacts', contacts },
      payload: () => contactsPayload(contacts),
    });
  }

  /** A file from staff: photo, video, audio, document, or a voice note recorded in FlyDesk. */
  async sendMedia(
    actor: StaffActor,
    id: string,
    file: { buffer: Buffer; mimetype: string; originalname: string; size: number },
    fields: z.output<typeof sendMediaFieldsSchema>,
  ): Promise<MessageView> {
    this.media.storage();
    // Cheap checks first, so a refused file never reaches the scanner or Meta.
    await this.load(actor, id);
    let bytes: Uint8Array = new Uint8Array(file.buffer);
    let mimeType = baseMime(file.mimetype || 'application/octet-stream');
    let fileName = cleanFileName(file.originalname);
    let kind: SendableMediaKind;
    if (fields.voice) {
      if (!mimeType.startsWith('audio/') && mimeType !== 'video/webm')
        throw Problem.validation([{ path: 'file', message: 'A voice message must be audio.' }]);
      bytes = await this.media.toVoiceNote(bytes);
      mimeType = 'audio/ogg';
      fileName = 'voice-message.ogg';
      kind = 'audio';
      if (bytes.byteLength > WA_MEDIA_RULES.audio.maxBytes)
        throw Problem.validation([{ path: 'file', message: 'This voice message is too long.' }]);
    } else {
      const check = mediaKindFor(mimeType, bytes.byteLength, fields.as);
      if (!check.ok)
        throw Problem.validation([
          {
            path: 'file',
            message:
              check.reason === 'size'
                ? `This file is too large for WhatsApp (up to ${String(Math.round((check.maxBytes ?? 0) / 1024 / 1024))} MB).`
                : 'WhatsApp does not accept this type of file.',
          },
        ]);
      kind = check.kind;
    }
    await this.media.scan(bytes);
    const caption = kind === 'audio' ? undefined : fields.caption || undefined;
    const content: MessageContent =
      kind === 'audio'
        ? { kind, mimeType, fileName, ...(fields.voice ? { voice: true } : {}) }
        : { kind, mimeType, fileName, ...(caption ? { caption } : {}) };
    return this.send(actor, id, fields.clientId, fields.replyToMessageId, {
      type: kind,
      content,
      file: { bytes, mimeType, fileName, kind },
      payload: (mediaId) => ({
        id: mediaId,
        ...(caption ? { caption } : {}),
        ...(kind === 'document' ? { filename: fileName } : {}),
        ...(kind === 'audio' && fields.voice ? { voice: true } : {}),
      }),
    });
  }

  /** Sends one of our messages on to up to five other chats. */
  async forward(
    actor: StaffActor,
    messageId: string,
    input: ForwardRequest,
  ): Promise<ForwardResult> {
    const source = await this.prisma.db.message.findFirst({
      where: { id: messageId, organizationId: actor.organizationId },
    });
    if (!source) throw Problem.notFound();
    await this.load(actor, source.conversationId);
    const c = source.content as MessageContent;
    const att =
      c.kind === 'image' || c.kind === 'video' || c.kind === 'audio' || c.kind === 'document'
        ? await this.prisma.db.attachment.findFirst({
            where: { messageId: source.id, status: 'stored' },
          })
        : null;
    let out: Outgoing;
    switch (c.kind) {
      case 'text':
        out = {
          type: 'text',
          content: c,
          payload: () => ({ body: c.body, preview_url: false }),
        };
        break;
      case 'location': {
        const place = {
          latitude: c.latitude,
          longitude: c.longitude,
          ...(c.name ? { name: c.name } : {}),
          ...(c.address ? { address: c.address } : {}),
        };
        out = { type: 'location', content: c, payload: () => place };
        break;
      }
      case 'contacts':
        out = { type: 'contacts', content: c, payload: () => contactsPayload(c.contacts) };
        break;
      case 'image':
      case 'video':
      case 'audio':
      case 'document': {
        if (!att?.storageKey)
          throw Problem.conflict('This file is not saved yet, so it cannot be forwarded.');
        const mimeType = att.mimeType ?? c.mimeType ?? 'application/octet-stream';
        const fileName = att.fileName ?? c.fileName ?? c.kind;
        const kind = c.kind;
        const voice = kind === 'audio' && c.voice === true;
        const caption = kind === 'audio' ? undefined : c.caption;
        out = {
          type: kind,
          content: c,
          file: { kind, mimeType, fileName, storageKey: att.storageKey },
          payload: (mediaId) => ({
            id: mediaId,
            ...(caption ? { caption } : {}),
            ...(kind === 'document' ? { filename: fileName } : {}),
            ...(voice ? { voice: true } : {}),
          }),
        };
        break;
      }
      default:
        throw Problem.validation([
          { path: 'messageId', message: 'This kind of message cannot be forwarded.' },
        ]);
    }
    const results: ForwardResult['results'] = [];
    for (const conversationId of [...new Set(input.conversationIds)]) {
      try {
        const m = await this.send(
          actor,
          conversationId,
          derivedId(input.clientId, conversationId),
          undefined,
          { ...out, forwardedFrom: source.id },
        );
        results.push({
          conversationId,
          ok: m.status !== 'failed',
          error: m.status === 'failed' ? m.error : null,
        });
      } catch (e) {
        results.push({
          conversationId,
          ok: false,
          error:
            e instanceof Problem
              ? (e.detail ?? e.errors?.[0]?.message ?? e.title)
              : 'Could not send.',
        });
      }
    }
    return { results };
  }

  /**
   * Every reply goes through here (TemplatesService too). The message is stored first (so it
   * shows at once, and a retry with the same client id never sends twice), then sent to Meta; the
   * result updates it.
   */
  async send(
    actor: StaffActor,
    id: string,
    clientId: string,
    replyToMessageId: string | undefined,
    out: Outgoing,
  ): Promise<MessageView> {
    const row = await this.load(actor, id);
    if (!this.allowed(actor, 'conversation.reply', row)) throw Problem.forbidden();
    const existing = await this.prisma.db.message.findFirst({
      where: { id: clientId, conversationId: row.id },
    });
    if (existing) return this.messageView(actor, row.id, existing.id);
    const account = row.channelAccount;
    const qr = account.linkMethod === 'qr';
    if (qr) await this.qr.assertSendable(account, out.content);
    else if (!account.enabled || !account.accessTokenEnc || !account.phoneNumberId)
      throw Problem.conflict('This WhatsApp number is paused or not connected.');
    // The 24-hour rule is Meta's (ADR 0055): the CRM no longer refuses a message itself. Meta
    // refuses it (error 131047) and the message shows as not delivered, with a clear reason.
    const wa = row.contact.identities.find((i) => i.channel === 'whatsapp');
    if (!wa?.waId && !wa?.bsuid) throw Problem.conflict('This contact has no WhatsApp identity.');
    const quoted = replyToMessageId
      ? await this.prisma.db.message.findFirst({
          where: { id: replyToMessageId, conversationId: row.id },
          select: { externalId: true },
        })
      : null;

    const createdAt = new Date();
    const attachmentId = out.file ? randomUUID() : null;
    // Looked at before the file is stored, so a refused message leaves nothing behind.
    const place = qr
      ? {
          account,
          messageId: clientId,
          messageCreatedAt: createdAt,
          conversationId: row.id,
          contactId: row.contactId,
          sentByUserId: actor.userId,
          bulk: Boolean(out.forwardedFrom),
          lastInboundAt: row.lastInboundAt,
          fingerprint: await this.fingerprint(out),
        }
      : null;
    if (place) await this.prisma.db.$transaction((tx) => this.qr.checkLimits(tx, place));
    let storageKey = out.file?.storageKey ?? null;
    if (out.file && !storageKey && out.file.bytes && attachmentId) {
      storageKey = mediaKey(row.organizationId, attachmentId, createdAt);
      await this.media.storage().put(storageKey, out.file.bytes, out.file.mimeType);
    }
    await this.prisma.db.$transaction(async (tx) => {
      // A number linked by QR code (ADR 0073): the gateway sends it when its turn comes.
      if (place) await this.qr.enqueue(tx, place);
      await tx.message.create({
        data: {
          id: clientId,
          createdAt,
          organizationId: row.organizationId,
          conversationId: row.id,
          direction: 'outbound',
          type: out.type,
          status: 'queued',
          content: out.content,
          replyToExternalId: quoted?.externalId ?? null,
          sentByUserId: actor.userId,
        },
      });
      if (out.file && attachmentId && storageKey)
        await tx.attachment.create({
          data: {
            id: attachmentId,
            organizationId: row.organizationId,
            messageId: clientId,
            messageCreatedAt: createdAt,
            conversationId: row.id,
            kind: out.file.kind,
            mimeType: out.file.mimeType,
            fileName: out.file.fileName,
            fileSize: out.file.bytes?.byteLength ?? null,
            storageKey,
            status: 'stored',
          },
        });
      if (row.assigneeId === null)
        await recordAssignment(tx, {
          organizationId: row.organizationId,
          conversationId: row.id,
          from: null,
          to: actor.userId,
          by: actor.userId,
          method: 'reply',
        });
      await tx.conversation.update({
        where: { id: row.id },
        data: {
          // Replying to a queued chat claims it (whoever replies handles it).
          ...(row.assigneeId === null ? { assigneeId: actor.userId } : {}),
          status: 'open',
          unreadCount: 0,
          lastMessageAt: createdAt,
          lastMessagePreview: previewOf(out.content),
          lastMessageDir: 'outbound',
          lastMessageKind: out.content.kind,
          version: { increment: 1 },
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: out.forwardedFrom ? 'conversation.message_forwarded' : 'conversation.message_sent',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'conversation',
        entityId: row.id,
        metadata: {
          messageId: clientId,
          kind: out.content.kind,
          ...(out.forwardedFrom ? { forwardedFrom: out.forwardedFrom } : {}),
        },
      });
    });

    if (qr || !account.accessTokenEnc || !account.phoneNumberId)
      return this.messageView(actor, row.id, clientId);

    const token = this.crypto.decrypt(account.accessTokenEnc, TOKEN_CONTEXT);
    let mediaId: string | null = null;
    let failure: { message: string; code: number | null } | null = null;
    if (out.file && storageKey) {
      const bytes = out.file.bytes ?? (await this.media.storage().bytes(storageKey));
      const up = await this.graph.upload(
        account.phoneNumberId,
        token,
        bytes,
        out.file.mimeType,
        out.file.fileName,
      );
      if (up.ok) mediaId = up.data.id;
      else failure = { message: up.error.message, code: up.error.code };
    }
    let wamid: string | undefined;
    if (!failure) {
      const res = await this.graph.call<{ messages?: { id?: string }[] }>(
        'POST',
        `${account.phoneNumberId}/messages`,
        token,
        {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          // Phone when we have it, otherwise the business-scoped user id (docs: `recipient`).
          ...(wa.waId ? { to: wa.waId } : { recipient: wa.bsuid }),
          type: out.type,
          [out.type]: out.payload(mediaId),
          ...(quoted?.externalId ? { context: { message_id: quoted.externalId } } : {}),
        },
      );
      wamid = res.ok ? res.data.messages?.[0]?.id : undefined;
      if (!res.ok) failure = { message: res.error.message, code: res.error.code };
      else if (!wamid) failure = { message: 'Meta did not return a message id.', code: null };
    }
    await this.prisma.db.$transaction(async (tx) => {
      await tx.message.update({
        where: { id_createdAt: { id: clientId, createdAt } },
        data: wamid
          ? { externalId: wamid, status: 'sent', sentAt: new Date() }
          : { status: 'failed', error: failure ?? { message: 'Not sent.' } },
      });
      if (attachmentId && mediaId)
        await tx.attachment.update({
          where: { id: attachmentId },
          data: { externalMediaId: mediaId },
        });
      if (wamid)
        await tx.messageRef.create({
          data: {
            channelAccountId: account.id,
            externalId: wamid,
            messageId: clientId,
            messageCreatedAt: createdAt,
            conversationId: row.id,
          },
        });
    });
    return this.messageView(actor, row.id, clientId);
  }

  /** What a message says or carries, to recognise the same one going to many people. */
  private async fingerprint(out: Outgoing): Promise<string> {
    const bytes = out.file
      ? (out.file.bytes ??
        (out.file.storageKey ? await this.media.storage().bytes(out.file.storageKey) : null))
      : null;
    return this.qr.fingerprint(out.content, bytes);
  }

  private async messageView(
    actor: StaffActor,
    conversationId: string,
    id: string,
  ): Promise<MessageView> {
    const m = await this.prisma.db.message.findFirstOrThrow({ where: { id, conversationId } });
    const [names, attachments] = await Promise.all([
      this.names(actor, [m.sentByUserId]),
      this.prisma.db.attachment.findMany({ where: { messageId: m.id } }),
    ]);
    return {
      id: m.id,
      createdAt: (m.sentAt ?? m.createdAt).toISOString(),
      direction: m.direction,
      type: m.type,
      status: m.status,
      content: m.content as MessageContent,
      replyToExternalId: m.replyToExternalId,
      externalId: m.externalId,
      sentBy: this.person(names, m.sentByUserId),
      error: errorText(m.error),
      attachments: attachments.map(attachmentView),
      reactions: [],
      origin: originOf(m.origin),
    };
  }

  // ───────────── Files ─────────────

  /** Photos, videos, audio and documents in a chat, newest first (contact panel "Media and docs"). */
  async files(actor: StaffActor, id: string): Promise<ChatFileView[]> {
    const row = await this.load(actor, id);
    const rows = await this.prisma.db.attachment.findMany({
      where: { conversationId: row.id },
      orderBy: { createdAt: 'desc' },
      take: 300,
    });
    const dirs = await this.prisma.db.message.findMany({
      where: { conversationId: row.id, id: { in: rows.map((r) => r.messageId) } },
      select: { id: true, direction: true },
    });
    const dir = new Map(dirs.map((d) => [d.id, d.direction]));
    return rows.map((a) => ({
      ...attachmentView(a),
      messageId: a.messageId,
      createdAt: a.createdAt.toISOString(),
      direction: dir.get(a.messageId) ?? 'inbound',
    }));
  }

  /** A stored chat file, after checking the viewer may see its chat. */
  async fileContent(
    actor: StaffActor,
    attachmentId: string,
    range: string | undefined,
  ): Promise<{ object: StoredObject; mimeType: string; fileName: string; size: number | null }> {
    const att = await this.prisma.db.attachment.findFirst({
      where: { id: attachmentId, organizationId: actor.organizationId },
    });
    if (!att) throw Problem.notFound();
    await this.load(actor, att.conversationId);
    if (att.status !== 'stored' || !att.storageKey)
      throw Problem.conflict('This file is not saved yet.');
    const object = await this.media.storage().get(att.storageKey, range);
    return {
      object,
      mimeType: att.mimeType ?? 'application/octet-stream',
      fileName: att.fileName ?? `${att.kind}-${att.id.slice(0, 8)}`,
      size: att.fileSize,
    };
  }

  async assign(actor: StaffActor, id: string, assigneeId: string | null): Promise<void> {
    const row = await this.load(actor, id);
    const claiming = assigneeId === actor.userId && row.assigneeId === null;
    const may = claiming
      ? this.allowed(actor, 'conversation.reply', row)
      : this.allowed(actor, 'conversation.assign', row);
    if (!may) throw Problem.forbidden();
    if (row.channelAccount.onBusinessApp)
      throw Problem.conflict(
        'Chats on a consultant’s phone stay with them. Change the number’s owner in Settings > WhatsApp.',
      );
    if (assigneeId) await this.checkAssignee(actor, assigneeId);
    if (row.assigneeId === assigneeId) return;
    await this.prisma.db.$transaction(async (tx) => {
      await tx.conversation.update({
        where: { id: row.id },
        data: { assigneeId, version: { increment: 1 } },
      });
      await recordAssignment(tx, {
        organizationId: row.organizationId,
        conversationId: row.id,
        from: row.assigneeId,
        to: assigneeId,
        by: actor.userId,
        method: claiming ? 'claim' : 'manual',
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: claiming ? 'conversation.claimed' : 'conversation.assigned',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'conversation',
        entityId: row.id,
        diff: { assigneeId: { from: row.assigneeId, to: assigneeId } },
      });
    });
  }

  async setStatus(
    actor: StaffActor,
    id: string,
    status: 'open' | 'snoozed' | 'resolved',
  ): Promise<void> {
    const row = await this.load(actor, id);
    if (!this.allowed(actor, 'conversation.reply', row)) throw Problem.forbidden();
    if (row.status === status) return;
    await this.prisma.db.$transaction(async (tx) => {
      await tx.conversation.update({
        where: { id: row.id },
        data: { status, version: { increment: 1 } },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'conversation.status_changed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'conversation',
        entityId: row.id,
        diff: { status: { from: row.status, to: status } },
      });
    });
  }

  async notes(actor: StaffActor, id: string): Promise<NoteView[]> {
    if (!scopeFilter(actor, 'note.read')) throw Problem.forbidden();
    const row = await this.load(actor, id);
    const notes = await this.prisma.db.conversationNote.findMany({
      where: { conversationId: row.id, deletedAt: null },
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
    const names = await this.names(
      actor,
      notes.map((n) => n.authorId),
    );
    return notes.map((n) => ({
      id: n.id,
      body: n.body,
      author: this.person(names, n.authorId),
      createdAt: n.createdAt.toISOString(),
    }));
  }

  /**
   * Who assigned this chat to whom, and when (owner, items 11-12). Automatic assignment and anything
   * the hidden Founder did read "System Assign"; a chat handed to the Founder reads "Management".
   */
  async assignments(actor: StaffActor, id: string): Promise<AssignmentEventView[]> {
    const row = await this.load(actor, id);
    const events = await this.prisma.db.conversationAssignment.findMany({
      where: { conversationId: row.id },
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
    const names = await this.names(
      actor,
      events.flatMap((e) => [e.toUserId, e.byUserId]),
    );
    return events.map((e) => {
      const to = this.person(names, e.toUserId);
      const by = this.person(names, e.byUserId);
      return {
        id: e.id,
        at: e.createdAt.toISOString(),
        method: e.method,
        to,
        toManagement: e.toUserId !== null && to === null,
        by,
        system: by === null,
      };
    });
  }

  async addNote(actor: StaffActor, id: string, body: string): Promise<{ id: string }> {
    if (!scopeFilter(actor, 'note.create')) throw Problem.forbidden();
    const row = await this.load(actor, id);
    return this.prisma.db.$transaction(async (tx) => {
      const note = await tx.conversationNote.create({
        data: {
          organizationId: actor.organizationId,
          conversationId: row.id,
          authorId: actor.userId,
          body,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'conversation.note_added',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'conversation',
        entityId: row.id,
        metadata: { noteId: note.id },
      });
      return { id: note.id };
    });
  }

  /** Name, kind and language of the person in this chat; anyone who can reply here may fix them. */
  async updateContact(
    actor: StaffActor,
    id: string,
    input: z.output<typeof updateChatContactSchema>,
  ): Promise<void> {
    const row = await this.load(actor, id);
    if (!this.allowed(actor, 'conversation.reply', row)) throw Problem.forbidden();
    const c = row.contact;
    const diff: Record<string, { from: string | null; to: string | null }> = {};
    if (input.displayName !== undefined && input.displayName !== c.displayName)
      diff.displayName = { from: c.displayName, to: input.displayName };
    if (input.type !== undefined && input.type !== c.type)
      diff.type = { from: c.type, to: input.type };
    if (input.preferredLanguage !== undefined && input.preferredLanguage !== c.preferredLanguage)
      diff.preferredLanguage = { from: c.preferredLanguage, to: input.preferredLanguage };
    let toStageValue: string | null = null;
    if (input.statusId !== undefined && input.statusId !== c.statusId) {
      if (input.statusId !== null) {
        const known = await this.prisma.db.clientStatus.findFirst({
          where: { id: input.statusId, organizationId: actor.organizationId, deletedAt: null },
          select: { stage: true },
        });
        toStageValue = known?.stage ?? null;
        if (!known)
          throw Problem.validation([
            { path: 'statusId', message: 'Choose a status from the list.' },
          ]);
      }
      diff.statusId = { from: c.statusId, to: input.statusId };
    }
    const fields = input.fields
      ? await this.mergeFields(actor, c.fields, input.fields, diff)
      : null;
    const deal = input.deal ? this.dealChanges(c, input.deal, diff) : {};
    if (!Object.keys(diff).length) return;
    await this.prisma.db.$transaction(async (tx) => {
      await tx.contact.update({
        where: { id: c.id },
        data: {
          ...(diff.displayName ? { displayName: input.displayName } : {}),
          ...(diff.type ? { type: input.type } : {}),
          ...(diff.preferredLanguage ? { preferredLanguage: input.preferredLanguage } : {}),
          ...(diff.statusId ? { statusId: input.statusId, statusChangedAt: new Date() } : {}),
          ...(fields ? { fields } : {}),
          ...deal,
          version: { increment: 1 },
        },
      });
      if (diff.statusId)
        await tx.clientStatusChange.create({
          data: {
            organizationId: actor.organizationId,
            contactId: c.id,
            fromStatusId: c.statusId,
            toStatusId: input.statusId ?? null,
            toStage: toStageValue,
            // The deal is credited to whoever holds the chat (ADR 0064).
            consultantId: row.assigneeId,
            changedBy: actor.userId,
          },
        });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'contact.updated',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'contact',
        entityId: c.id,
        diff,
        metadata: { conversationId: row.id },
      });
    });
  }

  /**
   * The parts of the client's deal that change (ADR 0064), with `deal.*` entries added to the
   * diff. A currency is kept once set; amounts without one use the business's base currency.
   */
  private dealChanges(
    c: {
      dealSide: string | null;
      dealValueMinor: bigint | null;
      dealCurrency: string | null;
      commissionMinor: bigint | null;
    },
    d: NonNullable<z.output<typeof updateChatContactSchema>['deal']>,
    diff: Record<string, { from: string | null; to: string | null }>,
  ): Prisma.ContactUncheckedUpdateInput {
    const out: Prisma.ContactUncheckedUpdateInput = {};
    const str = (v: bigint | number | null) => (v === null ? null : String(v));
    if (d.side !== undefined && d.side !== c.dealSide) {
      diff['deal.side'] = { from: c.dealSide, to: d.side };
      out.dealSide = d.side;
    }
    if (d.valueMinor !== undefined && str(d.valueMinor) !== str(c.dealValueMinor)) {
      diff['deal.value'] = { from: str(c.dealValueMinor), to: str(d.valueMinor) };
      out.dealValueMinor = d.valueMinor === null ? null : BigInt(d.valueMinor);
    }
    if (d.commissionMinor !== undefined && str(d.commissionMinor) !== str(c.commissionMinor)) {
      diff['deal.commission'] = { from: str(c.commissionMinor), to: str(d.commissionMinor) };
      out.commissionMinor = d.commissionMinor === null ? null : BigInt(d.commissionMinor);
    }
    if (d.currency !== undefined && d.currency !== c.dealCurrency) {
      diff['deal.currency'] = { from: c.dealCurrency, to: d.currency };
      out.dealCurrency = d.currency;
    }
    return out;
  }

  /**
   * Applies client detail changes (ADR 0044): each id must be one of the business's fields and a
   * choice must be one of its choices. Adds `field:<label>` entries to the diff; null when nothing
   * changed.
   */
  private async mergeFields(
    actor: StaffActor,
    current: Prisma.JsonValue,
    changes: Record<string, string | null>,
    diff: Record<string, { from: string | null; to: string | null }>,
  ): Promise<Record<string, string> | null> {
    const ids = Object.keys(changes);
    if (!ids.length) return null;
    const defs = await this.prisma.db.clientField.findMany({
      where: { id: { in: ids }, organizationId: actor.organizationId, deletedAt: null },
    });
    const byId = new Map(defs.map((d) => [d.id, toFieldView(d)]));
    const values = new Map(Object.entries(fieldValues(current)));
    let changed = false;
    for (const [id, raw] of Object.entries(changes)) {
      const def = byId.get(id);
      if (!def)
        throw Problem.validation([
          { path: `fields.${id}`, message: 'This detail no longer exists.' },
        ]);
      const to = raw?.trim() ? raw.trim() : null;
      if (to && def.kind === 'choice' && !def.options.includes(to))
        throw Problem.validation([
          { path: `fields.${id}`, message: `Choose one of the choices for ${def.label}.` },
        ]);
      const from = values.get(id) ?? null;
      if (from === to) continue;
      changed = true;
      diff[`field:${def.label}`] = { from, to };
      if (to) values.set(id, to);
      else values.delete(id);
    }
    return changed ? Object.fromEntries(values) : null;
  }

  // ───────────── New chats ─────────────

  /**
   * Numbers the actor can start a chat from (connected and switched on). A consultant's phone-app
   * number is offered only to its owner, because every chat on it is theirs (ADR 0034, 0053).
   */
  async channels(actor: StaffActor): Promise<ChannelOption[]> {
    if (!scopeFilter(actor, 'conversation.reply')) throw Problem.forbidden();
    const rows = await this.prisma.db.channelAccount.findMany({
      where: {
        organizationId: actor.organizationId,
        enabled: true,
        accessTokenEnc: { not: null },
        phoneNumberId: { not: null },
        OR: [{ onBusinessApp: false }, { ownerUserId: actor.userId }],
      },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, displayPhone: true },
    });
    const qr = (await this.qr.liveNumbers(actor.organizationId)).filter((a) =>
      this.mayUseQr(actor, a),
    );
    return [
      ...rows.map((r) => ({ ...r, link: 'meta' as const })),
      ...qr.map((r) => ({
        id: r.id,
        name: r.name,
        displayPhone: r.displayPhone,
        link: 'qr' as const,
      })),
    ];
  }

  /**
   * A QR number (ADR 0073) can be used by its owner, and by people who may reply in every chat
   * the owner has, such as a manager or an app working as one. The chat stays the owner's.
   */
  private mayUseQr(
    actor: StaffActor,
    a: {
      onBusinessApp: boolean;
      ownerUserId: string | null;
      departmentId: string | null;
      branchId: string;
    },
  ): boolean {
    return (
      a.ownerUserId !== null &&
      this.allowed(actor, 'conversation.reply', {
        assigneeId: a.ownerUserId,
        departmentId: a.departmentId,
        branchId: a.branchId,
        channelAccount: a,
      })
    );
  }

  /**
   * The number a connected app writes from when it names none: the main one, else its own QR
   * number, else the only QR number it may use.
   */
  async defaultChannel(actor: StaffActor): Promise<string | null> {
    const main = await this.mainChannel({
      organizationId: actor.organizationId,
      departmentId: null,
    });
    if (main) return main.id;
    const usable = (await this.qr.liveNumbers(actor.organizationId)).filter((a) =>
      this.mayUseQr(actor, a),
    );
    const own = usable.filter((a) => a.ownerUserId === actor.userId);
    if (own.length) return own.length === 1 ? (own[0]?.id ?? null) : null;
    return usable.length === 1 ? (usable[0]?.id ?? null) : null;
  }

  /**
   * Opens the chat with a phone number, adding the person to FlyDesk if they are new. A brand-new
   * chat goes to whoever started it. WhatsApp then only allows a template until they write back.
   */
  async startChat(
    actor: StaffActor,
    input: { channelAccountId: string; phone: string; name?: string | undefined },
  ): Promise<StartChatResult> {
    if (!scopeFilter(actor, 'conversation.reply')) throw Problem.forbidden();
    const waId = waDigits(input.phone);
    if (!waId)
      throw Problem.validation([
        { path: 'phone', message: 'Type the full number with the country code.' },
      ]);
    const account = await this.prisma.db.channelAccount.findFirst({
      where: { id: input.channelAccountId, organizationId: actor.organizationId },
    });
    const qr = account?.linkMethod === 'qr';
    if (
      !account?.enabled ||
      (qr ? !(await this.qr.isLive(account)) : !account.accessTokenEnc || !account.phoneNumberId)
    )
      throw Problem.conflict('This WhatsApp number is paused or not connected.');
    if (
      qr
        ? !this.mayUseQr(actor, account)
        : account.onBusinessApp && account.ownerUserId !== actor.userId
    )
      throw Problem.conflict('Only the consultant who owns this number can start chats on it.');
    const lockKey = account.phoneNumberId ?? account.id;
    // Every chat on a QR number is its owner's, whoever starts it.
    const holder = (qr ? account.ownerUserId : null) ?? actor.userId;
    const result = await this.prisma.db.$transaction(async (tx) => {
      // The same lock the webhook filing takes, so a reply arriving now never makes a second contact.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))::text AS locked`;
      const before = await tx.contactIdentity.findFirst({
        where: { organizationId: actor.organizationId, channel: 'whatsapp', waId },
        select: { id: true },
      });
      const contactId = await resolveContact(tx, account, {
        bsuid: undefined,
        parentBsuid: undefined,
        waId,
        username: undefined,
        profileName: undefined,
      });
      if (!before && input.name)
        await tx.contact.update({ where: { id: contactId }, data: { displayName: input.name } });
      const existing = await tx.conversation.findUnique({
        where: { channelAccountId_contactId: { channelAccountId: account.id, contactId } },
      });
      const conversation =
        existing ??
        (await tx.conversation.create({
          data: {
            organizationId: account.organizationId,
            branchId: account.branchId,
            channelAccountId: account.id,
            contactId,
            departmentId: account.departmentId,
            assigneeId: holder,
          },
        }));
      if (qr)
        await linkLeads(
          tx,
          account.organizationId,
          contactId,
          conversation.id,
          account.ownerUserId,
        );
      if (!existing)
        await recordAssignment(tx, {
          organizationId: account.organizationId,
          conversationId: conversation.id,
          from: null,
          to: holder,
          by: actor.userId,
          method: 'new_chat',
        });
      if (!existing)
        await this.audit.recordIn(tx, {
          organizationId: actor.organizationId,
          action: 'conversation.started',
          actorId: actor.userId,
          impersonatorId: actor.impersonatorId,
          entityType: 'conversation',
          entityId: conversation.id,
          metadata: { newContact: !before },
        });
      return { conversation, created: !existing };
    });
    // An existing chat with a colleague stays theirs; say so without naming anyone.
    if (
      !this.allowed(actor, 'conversation.read', { ...result.conversation, channelAccount: account })
    )
      throw Problem.conflict('A colleague is already looking after this customer.');
    return { conversationId: result.conversation.id, created: result.created };
  }

  // ───────────── Phone-app chats (ADR 0034) ─────────────

  /**
   * The main (API) number a phone-app chat can be continued on: one in the chat's department
   * first, otherwise the oldest connected one.
   */
  async mainChannel(row: { organizationId: string; departmentId: string | null }) {
    const rows = await this.prisma.db.channelAccount.findMany({
      where: {
        organizationId: row.organizationId,
        kind: 'wa_number',
        onBusinessApp: false,
        enabled: true,
        accessTokenEnc: { not: null },
        phoneNumberId: { not: null },
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, departmentId: true },
    });
    return (
      rows.find((r) => r.departmentId && r.departmentId === row.departmentId) ?? rows[0] ?? null
    );
  }

  /**
   * Continues a phone-app chat in the CRM on the main number: opens (or finds) the same customer's
   * chat there. It stays with the consultant who had it. If more than 24 hours passed since the
   * customer last wrote to the main number, WhatsApp then only allows a template there.
   */
  async continueOnMain(actor: StaffActor, id: string): Promise<StartChatResult> {
    const row = await this.load(actor, id);
    if (!row.channelAccount.onBusinessApp)
      throw Problem.conflict('This chat is already in the CRM.');
    if (!this.allowed(actor, 'conversation.reply', row)) throw Problem.forbidden();
    const main = await this.mainChannel(row);
    if (!main) throw Problem.notConfigured('No main WhatsApp number is connected in the CRM.');
    const holder = row.assigneeId ?? actor.userId;
    const result = await this.prisma.db.$transaction(async (tx) => {
      const existing = await tx.conversation.findUnique({
        where: {
          channelAccountId_contactId: { channelAccountId: main.id, contactId: row.contactId },
        },
      });
      const conversation =
        existing ??
        (await tx.conversation.create({
          data: {
            organizationId: row.organizationId,
            branchId: row.branchId,
            channelAccountId: main.id,
            contactId: row.contactId,
            departmentId: main.departmentId ?? row.departmentId,
            assigneeId: holder,
          },
        }));
      const takeOver = existing && existing.assigneeId === null;
      if (takeOver)
        await tx.conversation.update({
          where: { id: existing.id },
          data: { assigneeId: holder, version: { increment: 1 } },
        });
      if (!existing || takeOver)
        await recordAssignment(tx, {
          organizationId: row.organizationId,
          conversationId: conversation.id,
          from: null,
          to: holder,
          by: actor.userId,
          method: 'handover',
        });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'conversation.continued_on_main',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'conversation',
        entityId: conversation.id,
        metadata: { fromConversationId: row.id, created: !existing },
      });
      return {
        conversation: takeOver ? { ...conversation, assigneeId: holder } : conversation,
        created: !existing,
      };
    });
    if (
      !this.allowed(actor, 'conversation.read', {
        ...result.conversation, // The main number, never a consultant's own.
        channelAccount: { onBusinessApp: false, ownerUserId: null },
      })
    )
      throw Problem.conflict('A colleague is already looking after this customer.');
    return { conversationId: result.conversation.id, created: result.created };
  }

  /** People a chat can be assigned to; the hidden Founder only appears to the Founder. */
  async staff(actor: StaffActor): Promise<StaffOption[]> {
    if (!scopeFilter(actor, 'conversation.assign')) throw Problem.forbidden();
    const users = await this.prisma.db.user.findMany({
      where: {
        organizationId: actor.organizationId,
        status: 'active',
        deletedAt: null,
        ...visibleUsers(actor),
      },
      select: { id: true, displayName: true },
      orderBy: { displayName: 'asc' },
      take: 500,
    });
    const load = await this.prisma.db.conversation.groupBy({
      by: ['assigneeId'],
      where: {
        organizationId: actor.organizationId,
        status: { in: ['open', 'snoozed'] },
        assigneeId: { in: users.map((u) => u.id) },
      },
      _count: { _all: true },
    });
    const open = new Map(load.map((r) => [r.assigneeId, r._count._all]));
    return users.map((u) => ({ id: u.id, name: u.displayName, openChats: open.get(u.id) ?? 0 }));
  }

  // ───────────── Sharing new chats (ADR 0027) ─────────────

  private canEditAutoAssign(actor: StaffActor, departmentId: string | null): boolean {
    const f = scopeFilter(actor, 'conversation.assign');
    if (!f) return false;
    if (f.kind === 'all') return true;
    if (f.kind === 'department' || f.kind === 'team')
      return Boolean(departmentId && actor.departmentIds.includes(departmentId));
    return false;
  }

  /** Active, non-Founder people among these ids, in the given order. */
  private async assignablePeople(actor: StaffActor, ids: readonly string[]): Promise<string[]> {
    if (!ids.length) return [];
    const rows = await this.prisma.db.user.findMany({
      where: {
        id: { in: [...ids] },
        organizationId: actor.organizationId,
        status: 'active',
        deletedAt: null,
        roles: { none: { role: { level: 0 } } },
      },
      select: { id: true },
    });
    const ok = new Set(rows.map((r) => r.id));
    return [...new Set(ids)].filter((id) => ok.has(id));
  }

  async autoAssign(actor: StaffActor): Promise<AutoAssignView[]> {
    if (!scopeFilter(actor, 'conversation.assign')) throw Problem.forbidden();
    const accounts = await this.prisma.db.channelAccount.findMany({
      // Chats on a QR number are always its owner's (ADR 0073).
      where: { organizationId: actor.organizationId, kind: 'wa_number', linkMethod: 'meta' },
      orderBy: { createdAt: 'asc' },
    });
    const views: AutoAssignView[] = [];
    for (const a of accounts)
      views.push({
        channelAccountId: a.id,
        name: a.name,
        phone: a.displayPhone,
        userIds: await this.assignablePeople(actor, a.autoAssignUserIds),
        canEdit: this.canEditAutoAssign(actor, a.departmentId),
      });
    return views;
  }

  async setAutoAssign(
    actor: StaffActor,
    channelAccountId: string,
    input: AutoAssignInput,
  ): Promise<AutoAssignView> {
    const account = await this.prisma.db.channelAccount.findFirst({
      where: {
        id: channelAccountId,
        organizationId: actor.organizationId,
        kind: 'wa_number',
        linkMethod: 'meta',
      },
    });
    if (!account) throw Problem.notFound();
    if (!this.canEditAutoAssign(actor, account.departmentId)) throw Problem.forbidden();
    const userIds = await this.assignablePeople(actor, input.userIds);
    if (userIds.length !== new Set(input.userIds).size)
      throw Problem.validation([{ path: 'userIds', message: 'Choose active staff only.' }]);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.channelAccount.update({
        where: { id: account.id },
        data: { autoAssignUserIds: userIds },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'conversation.auto_assign_changed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'channel_account',
        entityId: account.id,
        diff: { userIds: { from: account.autoAssignUserIds, to: userIds } },
      });
    });
    return {
      channelAccountId: account.id,
      name: account.name,
      phone: account.displayPhone,
      userIds,
      canEdit: true,
    };
  }

  // ───────────── Sharing new chats by ad (ADR 0028) ─────────────

  private adView(
    actor: StaffActor,
    a: Prisma.AdSourceGetPayload<{ include: { channelAccount: true } }>,
    userIds: string[],
    chats: number,
  ): AdSourceView {
    return {
      id: a.id,
      channelAccountId: a.channelAccountId,
      numberName: a.channelAccount.name,
      sourceType: a.sourceType,
      headline: a.headline,
      body: a.body,
      url: a.sourceUrl,
      thumbnailUrl: a.thumbnailUrl,
      chats,
      firstSeenAt: a.firstSeenAt.toISOString(),
      lastSeenAt: a.lastSeenAt.toISOString(),
      userIds,
      canEdit: this.canEditAutoAssign(actor, a.channelAccount.departmentId),
    };
  }

  /** Ads customers came from, newest first, with who their new chats go to. */
  async ads(actor: StaffActor): Promise<AdSourceView[]> {
    if (!scopeFilter(actor, 'conversation.assign')) throw Problem.forbidden();
    const rows = await this.prisma.db.adSource.findMany({
      where: { organizationId: actor.organizationId },
      include: { channelAccount: true },
      orderBy: { lastSeenAt: 'desc' },
      take: 200,
    });
    const counts = await this.prisma.db.conversation.groupBy({
      by: ['adSourceId'],
      where: { organizationId: actor.organizationId, adSourceId: { in: rows.map((r) => r.id) } },
      _count: { _all: true },
    });
    const chats = new Map(counts.map((c) => [c.adSourceId, c._count._all]));
    const views: AdSourceView[] = [];
    for (const a of rows)
      views.push(
        this.adView(
          actor,
          a,
          await this.assignablePeople(actor, a.assignUserIds),
          chats.get(a.id) ?? 0,
        ),
      );
    return views;
  }

  async setAdAssign(actor: StaffActor, id: string, input: AutoAssignInput): Promise<AdSourceView> {
    const ad = await this.prisma.db.adSource.findFirst({
      where: { id, organizationId: actor.organizationId },
      include: { channelAccount: true },
    });
    if (!ad) throw Problem.notFound();
    if (!this.canEditAutoAssign(actor, ad.channelAccount.departmentId)) throw Problem.forbidden();
    const userIds = await this.assignablePeople(actor, input.userIds);
    if (userIds.length !== new Set(input.userIds).size)
      throw Problem.validation([{ path: 'userIds', message: 'Choose active staff only.' }]);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.adSource.update({ where: { id: ad.id }, data: { assignUserIds: userIds } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'conversation.ad_assign_changed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'ad_source',
        entityId: ad.id,
        diff: { userIds: { from: ad.assignUserIds, to: userIds } },
      });
    });
    const chats = await this.prisma.db.conversation.count({ where: { adSourceId: ad.id } });
    return this.adView(actor, ad, userIds, chats);
  }

  /**
   * Many chats to one colleague, or back to the queue, in one step. Chats the actor may not assign
   * are skipped and counted rather than failing the whole batch.
   */
  async bulkAssign(
    actor: StaffActor,
    ids: readonly string[],
    assigneeId: string | null,
  ): Promise<BulkAssignResult> {
    const unique = [...new Set(ids)];
    if (assigneeId) await this.checkAssignee(actor, assigneeId);
    const rows = await this.prisma.db.conversation.findMany({
      where: {
        AND: [
          { id: { in: unique } },
          this.where(actor, 'conversation.assign'),
          // Chats on a consultant's phone stay with them (ADR 0034).
          { channelAccount: { onBusinessApp: false } },
        ],
      },
      select: { id: true, assigneeId: true },
    });
    const changing = rows.filter((r) => r.assigneeId !== assigneeId);
    if (changing.length > 0)
      await this.prisma.db.$transaction(async (tx) => {
        await tx.conversation.updateMany({
          where: { id: { in: changing.map((r) => r.id) } },
          data: { assigneeId, version: { increment: 1 } },
        });
        for (const r of changing) {
          await recordAssignment(tx, {
            organizationId: actor.organizationId,
            conversationId: r.id,
            from: r.assigneeId,
            to: assigneeId,
            by: actor.userId,
            method: 'bulk',
          });
          await this.audit.recordIn(tx, {
            organizationId: actor.organizationId,
            action: 'conversation.assigned',
            actorId: actor.userId,
            impersonatorId: actor.impersonatorId,
            entityType: 'conversation',
            entityId: r.id,
            diff: { assigneeId: { from: r.assigneeId, to: assigneeId }, bulk: true },
          });
        }
      });
    return {
      assigned: changing.length,
      unchanged: rows.length - changing.length,
      skipped: unique.length - rows.length,
    };
  }

  private async checkAssignee(actor: StaffActor, assigneeId: string): Promise<void> {
    const ok = await this.prisma.db.user.count({
      where: {
        id: assigneeId,
        organizationId: actor.organizationId,
        status: 'active',
        deletedAt: null,
        ...visibleUsers(actor),
      },
    });
    if (!ok)
      throw Problem.validation([{ path: 'assigneeId', message: 'Choose an active colleague.' }]);
  }
}

type AttachmentRow = Prisma.AttachmentGetPayload<object>;

function attachmentView(a: AttachmentRow): AttachmentView {
  return {
    id: a.id,
    kind: a.kind,
    mimeType: a.mimeType,
    fileName: a.fileName,
    fileSize: a.fileSize,
    status: a.status,
  };
}

/** What a reply sends: our stored content plus the WhatsApp object for its type. */
export interface Outgoing {
  type: string;
  content: MessageContent;
  /** The WhatsApp object for `type` (a list for contacts); gets the media id once a file is uploaded. */
  payload: (mediaId: string | null) => Record<string, unknown> | Record<string, unknown>[];
  /** New bytes to store, or an already stored file (forwarding). */
  file?: {
    kind: string;
    mimeType: string;
    fileName: string;
    bytes?: Uint8Array;
    storageKey?: string;
  };
  forwardedFrom?: string;
  /** Allowed outside the 24-hour window (approved templates). */
  anyTime?: boolean;
}

/** Keeps a file name readable and safe for a download header. */
export function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const clean = base
    .replace(/[\p{Cc}"<>|:*?]/gu, '')
    .trim()
    .slice(-200);
  return clean || 'file';
}

/** Stable id per (forward click, target chat), so a retried forward never sends twice. */
export function derivedId(clientId: string, conversationId: string): string {
  const h = createHash('sha256').update(`${clientId}:${conversationId}`).digest('hex');
  const variant = ['8', '9', 'a', 'b'][parseInt(h[16] ?? '0', 16) & 3] ?? '8';
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Meta's code when a free-form message is sent more than 24 hours after the customer wrote. */
const OUTSIDE_WINDOW = 131047;

function errorText(e: Prisma.JsonValue | null): string | null {
  if (!e) return null;
  const first = (Array.isArray(e) ? e[0] : e) as
    { title?: string; message?: string; code?: number | string } | undefined;
  if (Number(first?.code) === OUTSIDE_WINDOW)
    return 'More than 24 hours since the customer last wrote, so WhatsApp refused it. Send a template instead.';
  return first?.message ?? first?.title ?? 'WhatsApp could not deliver this message.';
}

function originOf(v: string | null): MessageView['origin'] {
  return v === 'business_app' || v === 'history' || v === 'export' ? v : null;
}

/**
 * Cloud API `contacts` objects: `name.formatted_name` is required. A phone written with its
 * country code (+…) also carries its digits as `wa_id`, so the customer gets Message and Save
 * buttons when that number is on WhatsApp; a local number goes as typed (Invite button).
 */
export function contactsPayload(
  contacts: readonly { name: string; phones: readonly string[] }[],
): Record<string, unknown>[] {
  return contacts.map((c) => ({
    name: { formatted_name: c.name, first_name: c.name },
    phones: c.phones.map((p) =>
      p.startsWith('+') ? { phone: p, wa_id: p.replace(/\D/g, '') } : { phone: p },
    ),
  }));
}
