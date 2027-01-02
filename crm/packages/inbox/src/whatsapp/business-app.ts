import { appendAudit, recordAssignment, type Prisma } from '@flydesk/db';
import { z } from 'zod';
import { normalizeWaMessage, previewOf } from './normalize.js';
import { type WaContact, waContactSchema, waMessageSchema } from './payload.js';
import { type Account, resolveContact, type Tx, waTime } from './contacts.js';

/**
 * Consultants' numbers that stay in the WhatsApp Business phone app and are mirrored into the CRM
 * (Meta "coexistence", ADR 0034, docs/integrations/meta-whatsapp-business-app.md). Four webhook
 * fields carry what happens on the phone:
 *
 * - `smb_message_echoes`: a message the consultant sent from the phone app.
 * - `history`: up to 180 days of past 1:1 chats, in chunks, once, after linking; plus follow-up
 *   webhooks with the media ids of the last 14 days' photos and files.
 * - `smb_app_state_sync`: the phone's contacts (added or removed).
 * - `account_update`: the link was removed or restored (e.g. the phone was not opened for ~14 days).
 *
 * Everything filed here is marked `origin` so the CRM shows it as phone-app chat, never notifies
 * staff about it, and never answers it from the CRM.
 */

export interface BusinessAppAccount extends Account {
  onBusinessApp: boolean;
  ownerUserId: string | null;
}

// ───────────── Payload shapes (read 2026-11-28 from Meta's coexistence page) ─────────────

/** A `message_echoes[]` item: like an inbound message, plus who it went to. */
const echoSchema = waMessageSchema.extend({
  to: z.string().optional(),
  to_user_id: z.string().optional(),
  to_parent_user_id: z.string().optional(),
});
export type WaEcho = z.infer<typeof echoSchema>;

export const waEchoesValueSchema = z.looseObject({
  metadata: z.looseObject({
    phone_number_id: z.string(),
    display_phone_number: z.string().optional(),
  }),
  contacts: z.array(waContactSchema).optional(),
  message_echoes: z.array(z.unknown()).optional(),
});

/** A message inside a history thread. `from_user_id` is only there when the customer sent it. */
const historyMessageSchema = echoSchema.extend({
  history_context: z.looseObject({ status: z.string().optional() }).optional(),
});

const historyThreadSchema = z.looseObject({
  id: z.string().optional(),
  context: z
    .looseObject({
      wa_id: z.string().optional(),
      user_id: z.string().optional(),
      parent_user_id: z.string().optional(),
      username: z.string().optional(),
      /** Only from numbers linked by QR code: the name saved on the phone (ADR 0073). */
      name: z.string().optional(),
    })
    .optional(),
  messages: z.array(z.unknown()).optional(),
});

const historyChunkSchema = z.looseObject({
  metadata: z
    .looseObject({
      phase: z.number().optional(),
      chunk_order: z.number().optional(),
      progress: z.number().optional(),
    })
    .optional(),
  threads: z.array(historyThreadSchema).optional(),
  errors: z
    .array(
      z.looseObject({
        code: z.number().optional(),
        title: z.string().optional(),
        message: z.string().optional(),
      }),
    )
    .optional(),
});

/** The `history` field: either chunks of threads, or (media follow-up) a plain `messages` list. */
export const waHistoryValueSchema = z.looseObject({
  metadata: z.looseObject({
    phone_number_id: z.string(),
    display_phone_number: z.string().optional(),
  }),
  history: z.array(z.unknown()).optional(),
  messages: z.array(z.unknown()).optional(),
});

const stateSyncItemSchema = z.looseObject({
  type: z.string(),
  action: z.string().optional(),
  contact: z
    .looseObject({
      full_name: z.string().optional(),
      first_name: z.string().optional(),
      phone_number: z.string().optional(),
      user_id: z.string().optional(),
      parent_user_id: z.string().optional(),
      username: z.string().optional(),
    })
    .optional(),
});

export const waStateSyncValueSchema = z.looseObject({
  metadata: z.looseObject({ phone_number_id: z.string() }),
  state_sync: z.array(z.unknown()).optional(),
});

export const waAccountUpdateValueSchema = z.looseObject({
  event: z.string(),
  waba_info: z
    .looseObject({ waba_id: z.union([z.string(), z.number()]).transform(String) })
    .optional(),
  disconnection_info: z
    .looseObject({ reason: z.string().optional(), initiated_by: z.string().optional() })
    .optional(),
});

/** Meta's code when the consultant turned history sharing off in the phone app. */
export const HISTORY_DECLINED = 2593109;

export interface BusinessAppResult {
  messages: number;
  duplicates: number;
  contacts: number;
  skipped: string[];
}

// ───────────── Shared filing ─────────────

const HISTORY_STATUS: Record<string, 'sent' | 'delivered' | 'read' | 'played' | 'failed'> = {
  sent: 'sent',
  pending: 'sent',
  delivered: 'delivered',
  read: 'read',
  played: 'played',
  error: 'failed',
};

/** Only digits: Meta's numbers sometimes come with a plus sign or spaces. */
function digits(v: string | undefined): string | undefined {
  const d = v?.replace(/\D/g, '');
  return d ? d : undefined;
}

/**
 * The consultant who owns the number holds every chat on it. Returns the new holder, or undefined
 * when nothing changes (no owner set, or already theirs).
 */
export async function ownerAssignee(
  tx: Tx,
  account: BusinessAppAccount,
  current: string | null,
): Promise<string | undefined> {
  if (!account.onBusinessApp || !account.ownerUserId || current === account.ownerUserId)
    return undefined;
  const owner = await tx.user.findFirst({
    where: {
      id: account.ownerUserId,
      organizationId: account.organizationId,
      status: 'active',
      deletedAt: null,
    },
    select: { id: true },
  });
  return owner?.id;
}

async function giveToOwner(
  tx: Tx,
  account: BusinessAppAccount,
  conversationId: string,
  current: string | null,
): Promise<string | undefined> {
  const owner = await ownerAssignee(tx, account, current);
  if (owner === undefined) return undefined;
  await recordAssignment(tx, {
    organizationId: account.organizationId,
    conversationId,
    from: current,
    to: owner,
    by: null,
    method: 'business_app',
  });
  await appendAudit(tx, {
    organizationId: account.organizationId,
    action: 'conversation.auto_assigned',
    actorType: 'system',
    entityType: 'conversation',
    entityId: conversationId,
    diff: { assigneeId: { from: current, to: owner }, reason: 'business_app_owner' },
  });
  return owner;
}

interface Filing {
  direction: 'inbound' | 'outbound';
  origin: 'business_app' | 'history';
  status: 'received' | 'sent' | 'delivered' | 'read' | 'played' | 'failed';
  contactId: string;
}

/** Files one phone-app message. Returns false when it was already filed. */
async function fileMessage(
  tx: Tx,
  account: BusinessAppAccount,
  m: z.infer<typeof historyMessageSchema>,
  f: Filing,
): Promise<boolean> {
  const seen = await tx.messageRef.findUnique({
    where: { channelAccountId_externalId: { channelAccountId: account.id, externalId: m.id } },
  });
  if (seen) return false;

  const conversation = await tx.conversation.upsert({
    where: {
      channelAccountId_contactId: { channelAccountId: account.id, contactId: f.contactId },
    },
    create: {
      organizationId: account.organizationId,
      branchId: account.branchId,
      channelAccountId: account.id,
      contactId: f.contactId,
      departmentId: account.departmentId,
    },
    update: {},
  });

  const n = normalizeWaMessage(m);
  const sentAt = waTime(m.timestamp);
  // The chat is ordered by created_at: past chats take their own time, like the Respond.io import.
  const createdAt = f.origin === 'history' ? sentAt : new Date();
  const message = await tx.message.create({
    data: {
      createdAt,
      organizationId: account.organizationId,
      conversationId: conversation.id,
      direction: f.direction,
      type: m.type,
      externalId: m.id,
      status: f.status,
      content: n.content,
      raw: m as unknown as Prisma.InputJsonValue,
      replyToExternalId: n.replyToExternalId,
      // Sent from the consultant's phone: shown as theirs.
      sentByUserId: f.direction === 'outbound' ? account.ownerUserId : null,
      origin: f.origin,
      sentAt,
      ...(f.status === 'delivered' || f.status === 'read' || f.status === 'played'
        ? { deliveredAt: sentAt }
        : {}),
      ...(f.status === 'read' || f.status === 'played' ? { readAt: sentAt } : {}),
    },
  });
  await tx.messageRef.create({
    data: {
      channelAccountId: account.id,
      externalId: m.id,
      messageId: message.id,
      messageCreatedAt: createdAt,
      conversationId: conversation.id,
    },
  });
  if (n.media) {
    await tx.attachment.create({
      data: {
        organizationId: account.organizationId,
        messageId: message.id,
        messageCreatedAt: createdAt,
        conversationId: conversation.id,
        kind: n.media.kind,
        mimeType: n.media.mimeType ?? null,
        fileName: n.media.fileName ?? null,
        sha256: n.media.sha256 ?? null,
        externalMediaId: n.media.mediaId || null,
      },
    });
  }

  // Reactions are shown on the message they react to, not as the chat's last line.
  const newer =
    n.content.kind !== 'reaction' &&
    (!conversation.lastMessageAt || sentAt >= conversation.lastMessageAt);
  const owner = await giveToOwner(tx, account, conversation.id, conversation.assigneeId);
  await tx.conversation.update({
    where: { id: conversation.id },
    data: {
      ...(owner !== undefined ? { assigneeId: owner } : {}),
      // Only live messages reopen a chat; the history import leaves it as it is.
      ...(f.origin === 'business_app' ? { status: 'open' as const } : {}),
      // Answered from the phone: the consultant has read the chat (ADR 0062).
      ...(f.origin === 'business_app' && f.direction === 'outbound' ? { unreadCount: 0 } : {}),
      ...(f.direction === 'inbound' &&
      (!conversation.lastInboundAt || sentAt > conversation.lastInboundAt)
        ? { lastInboundAt: sentAt }
        : {}),
      ...(newer
        ? {
            lastMessageAt: sentAt,
            lastMessagePreview: previewOf(n.content),
            lastMessageDir: f.direction,
            lastMessageKind: n.content.kind,
          }
        : {}),
      version: { increment: 1 },
    },
  });
  return true;
}

function contactFor(contacts: WaContact[], userId: string | undefined, waId: string | undefined) {
  return (
    contacts.find((c) => userId && c.user_id === userId) ??
    contacts.find((c) => waId && c.wa_id === waId) ??
    (contacts.length === 1 ? contacts[0] : undefined)
  );
}

// ───────────── smb_message_echoes ─────────────

export async function ingestEchoes(
  tx: Tx,
  account: BusinessAppAccount,
  value: z.infer<typeof waEchoesValueSchema>,
  result: BusinessAppResult,
): Promise<void> {
  if (!account.onBusinessApp) {
    result.skipped.push('message echoes for a number that is not on the phone app');
    return;
  }
  const contacts = value.contacts ?? [];
  for (const item of value.message_echoes ?? []) {
    const m = echoSchema.safeParse(item);
    if (!m.success) {
      result.skipped.push('unreadable message echo');
      continue;
    }
    const waId = digits(m.data.to);
    const profile = contactFor(contacts, m.data.to_user_id, waId);
    const contactId = await resolveContact(tx, account, {
      bsuid: m.data.to_user_id ?? profile?.user_id,
      parentBsuid: m.data.to_parent_user_id ?? profile?.parent_user_id,
      waId: waId ?? profile?.wa_id,
      username: profile?.username,
      // The profile here is the customer's; their name only comes on their own messages.
      profileName: undefined,
    });
    const filed = await fileMessage(tx, account, m.data, {
      direction: 'outbound',
      origin: 'business_app',
      status: 'sent',
      contactId,
    });
    if (filed) result.messages++;
    else result.duplicates++;
  }
}

// ───────────── history ─────────────

export async function ingestHistory(
  tx: Tx,
  account: BusinessAppAccount,
  value: z.infer<typeof waHistoryValueSchema>,
  result: BusinessAppResult,
): Promise<void> {
  if (!account.onBusinessApp) {
    result.skipped.push('history for a number that is not on the phone app');
    return;
  }
  const business = digits(value.metadata.display_phone_number);
  let progress: number | null = null;
  let declined: string | null = null;

  for (const raw of value.history ?? []) {
    const chunk = historyChunkSchema.safeParse(raw);
    if (!chunk.success) {
      result.skipped.push('unreadable history chunk');
      continue;
    }
    for (const e of chunk.data.errors ?? []) {
      declined =
        e.code === HISTORY_DECLINED
          ? 'The consultant turned off history sharing in the WhatsApp Business app, so past chats were not copied.'
          : `Meta could not copy the history: ${e.message ?? e.title ?? String(e.code ?? '')}`.trim();
    }
    const p = chunk.data.metadata?.progress;
    if (typeof p === 'number') progress = Math.max(progress ?? 0, Math.min(100, Math.round(p)));
    for (const thread of chunk.data.threads ?? []) {
      const ctx = thread.context;
      const contactId = await resolveContact(tx, account, {
        bsuid: ctx?.user_id,
        parentBsuid: ctx?.parent_user_id,
        waId: digits(ctx?.wa_id),
        username: ctx?.username,
        profileName: ctx?.name,
      });
      for (const item of thread.messages ?? []) {
        const m = historyMessageSchema.safeParse(item);
        if (!m.success) {
          result.skipped.push('unreadable history message');
          continue;
        }
        if (await fileHistoryMessage(tx, account, m.data, contactId, business)) result.messages++;
        else result.duplicates++;
      }
    }
  }

  // Media follow-up: the same message ids again, now with the media asset id.
  for (const item of value.messages ?? []) {
    const m = historyMessageSchema.safeParse(item);
    if (!m.success) {
      result.skipped.push('unreadable history media');
      continue;
    }
    const filled = await fillHistoryMedia(tx, account, m.data);
    if (filled === 'filled') result.messages++;
    else if (filled === 'duplicate') result.duplicates++;
    else {
      const waId = digits(m.data.from_user_id ? m.data.from : m.data.to);
      const contactId = await resolveContact(tx, account, {
        bsuid: m.data.from_user_id ?? m.data.to_user_id,
        parentBsuid: m.data.from_parent_user_id ?? m.data.to_parent_user_id,
        waId,
        username: undefined,
        profileName: undefined,
      });
      if (await fileHistoryMessage(tx, account, m.data, contactId, business)) result.messages++;
      else result.duplicates++;
    }
  }

  if (progress !== null || declined) {
    await tx.channelAccount.update({
      where: { id: account.id },
      data: {
        ...(progress !== null ? { historyProgress: progress } : {}),
        ...(declined ? { syncError: declined } : {}),
      },
    });
  }
}

async function fileHistoryMessage(
  tx: Tx,
  account: BusinessAppAccount,
  m: z.infer<typeof historyMessageSchema>,
  contactId: string,
  business: string | undefined,
): Promise<boolean> {
  // The customer's messages carry their user id; the consultant's carry a recipient.
  const inbound =
    Boolean(m.from_user_id) || (!m.to && !m.to_user_id && digits(m.from) !== business);
  const status = HISTORY_STATUS[m.history_context?.status ?? ''] ?? 'sent';
  return fileMessage(tx, account, m, {
    direction: inbound ? 'inbound' : 'outbound',
    origin: 'history',
    status: inbound ? 'received' : status,
    contactId,
  });
}

/**
 * A history message first comes as `media_placeholder`; for the last 14 days Meta sends it again
 * with the media id. The placeholder becomes the real photo or file, which the media sweep then
 * downloads like any other.
 */
async function fillHistoryMedia(
  tx: Tx,
  account: BusinessAppAccount,
  m: z.infer<typeof historyMessageSchema>,
): Promise<'filled' | 'duplicate' | 'new'> {
  const ref = await tx.messageRef.findUnique({
    where: { channelAccountId_externalId: { channelAccountId: account.id, externalId: m.id } },
  });
  if (!ref) return 'new';
  const key = { id_createdAt: { id: ref.messageId, createdAt: ref.messageCreatedAt } };
  const current = await tx.message.findUnique({ where: key });
  const n = normalizeWaMessage(m);
  if (!current || current.type !== 'media_placeholder' || !n.media) return 'duplicate';
  await tx.message.update({
    where: key,
    data: { type: m.type, content: n.content, raw: m as unknown as Prisma.InputJsonValue },
  });
  await tx.attachment.create({
    data: {
      organizationId: account.organizationId,
      messageId: ref.messageId,
      messageCreatedAt: ref.messageCreatedAt,
      conversationId: ref.conversationId,
      kind: n.media.kind,
      mimeType: n.media.mimeType ?? null,
      fileName: n.media.fileName ?? null,
      sha256: n.media.sha256 ?? null,
      externalMediaId: n.media.mediaId || null,
    },
  });
  return 'filled';
}

// ───────────── smb_app_state_sync ─────────────

/** The phone's contacts become CRM contacts (no chat is opened). Removals keep the contact. */
export async function ingestStateSync(
  tx: Tx,
  account: BusinessAppAccount,
  value: z.infer<typeof waStateSyncValueSchema>,
  result: BusinessAppResult,
): Promise<void> {
  if (!account.onBusinessApp) {
    result.skipped.push('contacts for a number that is not on the phone app');
    return;
  }
  for (const raw of value.state_sync ?? []) {
    const item = stateSyncItemSchema.safeParse(raw);
    if (!item.success || item.data.type !== 'contact' || !item.data.contact) {
      result.skipped.push('unreadable contact sync item');
      continue;
    }
    if (item.data.action === 'remove') continue;
    const c = item.data.contact;
    const waId = digits(c.phone_number);
    if (!c.user_id && !waId) continue;
    await resolveContact(tx, account, {
      bsuid: c.user_id,
      parentBsuid: c.parent_user_id,
      waId,
      username: c.username,
      profileName: c.full_name ?? c.first_name,
    });
    result.contacts++;
  }
}

// ───────────── account_update ─────────────

const DISCONNECTS = new Set(['PARTNER_REMOVED', 'ACCOUNT_OFFBOARDED']);

/**
 * Marks phone-app numbers as disconnected or reconnected. `PARTNER_REMOVED` names the WhatsApp
 * account in `waba_info`; `ACCOUNT_OFFBOARDED` and `ACCOUNT_RECONNECTED` name it as the entry id.
 * Other events (e.g. ad accounts, bans) are left to Meta Business Manager.
 */
export async function ingestAccountUpdate(
  tx: Tx,
  entryId: string,
  value: z.infer<typeof waAccountUpdateValueSchema>,
): Promise<number> {
  const wabaId = value.waba_info?.waba_id ?? entryId;
  const reconnect = value.event === 'ACCOUNT_RECONNECTED';
  if (!reconnect && !DISCONNECTS.has(value.event)) return 0;
  const accounts = await tx.channelAccount.findMany({
    where: { wabaId, onBusinessApp: true },
    select: { id: true, organizationId: true },
  });
  for (const a of accounts) {
    const reason = reconnect
      ? null
      : (value.disconnection_info?.reason ?? value.event).slice(0, 100);
    await tx.channelAccount.update({
      where: { id: a.id },
      data: reconnect
        ? { disconnectedAt: null, disconnectReason: null }
        : { disconnectedAt: new Date(), disconnectReason: reason },
    });
    await appendAudit(tx, {
      organizationId: a.organizationId,
      action: reconnect
        ? 'integration.business_app_reconnected'
        : 'integration.business_app_disconnected',
      actorType: 'system',
      entityType: 'channel_account',
      entityId: a.id,
      diff: {
        event: value.event,
        reason,
        initiatedBy: value.disconnection_info?.initiated_by ?? null,
      },
    });
  }
  return accounts.length;
}
