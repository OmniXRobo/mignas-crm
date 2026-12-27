import type { MessageStatus, Prisma, PrismaClient } from '@flydesk/db';
import { normalizeWaMessage, previewOf } from './normalize.js';
import {
  type WaContact,
  type WaMessage,
  waMessageSchema,
  type WaStatus,
  waStatusSchema,
  waCallsValueSchema,
  waTemplateStatusSchema,
  waValueSchema,
  waWebhookSchema,
} from './payload.js';
import { autoAssignee, recordAutoAssign } from './assign.js';
import { countryOfPhone, emptyFacts, type LeadFacts } from '@flydesk/shared';
import { guessLanguage, routeLead } from '../routing/engine.js';
import { ingestPageWebhook } from '../leads/leads.js';
import { ingestSocialWebhook } from '@flydesk/social';
import { ingestCallsValue } from './calls.js';
import { ingestTemplateStatus } from './templates.js';
import { resolveContact, type Tx, waTime } from './contacts.js';
import {
  type BusinessAppAccount,
  ingestAccountUpdate,
  ingestEchoes,
  ingestHistory,
  ingestStateSync,
  ownerAssignee,
  waAccountUpdateValueSchema,
  waEchoesValueSchema,
  waHistoryValueSchema,
  waStateSyncValueSchema,
} from './business-app.js';

type Account = BusinessAppAccount;

export interface IngestResult {
  messages: number;
  duplicates: number;
  statuses: number;
  /** Call events filed (new calls, answers, statuses, ends). */
  calls: number;
  /** Template status changes filed. */
  templates: number;
  /** Contacts copied from a consultant's WhatsApp Business app (ADR 0034). */
  contacts: number;
  /** Instant Form leads recorded from a Page webhook (ADR 0041). */
  leads: number;
  /** Facebook and Instagram DMs and comments filed in the social inbox (ADR 0047). */
  social: number;
  /** Changes we could not file, with the reason (unknown number, unreadable item…). */
  skipped: string[];
}

/**
 * Files one stored Meta webhook (a `webhook_inbox` row) into contacts, conversations, messages and
 * delivery statuses. Safe to run more than once: messages are deduplicated on the WhatsApp message
 * id per business number, and statuses only ever move a message forward (ADR 0016).
 */
export async function processWebhookInbox(
  prisma: PrismaClient,
  inboxId: string,
): Promise<IngestResult | null> {
  const row = await prisma.webhookInbox.findUnique({ where: { id: inboxId } });
  if (!row || row.processedAt) return null;
  const result: IngestResult = {
    messages: 0,
    duplicates: 0,
    statuses: 0,
    calls: 0,
    templates: 0,
    contacts: 0,
    leads: 0,
    social: 0,
    skipped: [],
  };
  try {
    const parsed = waWebhookSchema.safeParse(row.payload);
    // Page and Instagram webhooks may carry only `messaging` (no `changes`), so route on `object`.
    const object = (row.payload as { object?: unknown } | null)?.object;
    if (object === 'page') {
      // Facebook Page webhooks carry Instant Form leads (ADR 0041).
      const pageResult = await ingestPageWebhook(prisma, row.payload);
      result.leads += pageResult.leads;
      result.skipped.push(...pageResult.skipped);
      // …and Messenger messages and Page comments for the social inbox (ADR 0047).
      const social = await ingestSocialWebhook(prisma, row.payload);
      result.social += social.messages;
      result.skipped.push(...social.skipped);
    } else if (object === 'instagram') {
      const social = await ingestSocialWebhook(prisma, row.payload);
      result.social += social.messages;
      result.skipped.push(...social.skipped);
    } else if (!parsed.success || parsed.data.object !== 'whatsapp_business_account') {
      result.skipped.push('not a WhatsApp Business Account webhook');
    } else {
      for (const entry of parsed.data.entry) {
        for (const change of entry.changes) {
          if (change.field === 'calls') {
            const value = waCallsValueSchema.safeParse(change.value);
            if (!value.success) {
              result.skipped.push('unreadable calls value');
              continue;
            }
            await prisma.$transaction(
              async (tx) => {
                const account = await accountFor(
                  tx,
                  entry.id,
                  value.data.metadata.phone_number_id,
                  result,
                );
                if (account) await ingestCallsValue(tx, account, value.data, result);
              },
              { timeout: 30_000 },
            );
            continue;
          }
          if (change.field === 'message_template_status_update') {
            const value = waTemplateStatusSchema.safeParse(change.value);
            if (!value.success) {
              result.skipped.push('unreadable template status');
              continue;
            }
            await prisma.$transaction((tx) => ingestTemplateStatus(tx, entry.id, value.data));
            result.templates++;
            continue;
          }
          if (change.field === 'account_update') {
            const value = waAccountUpdateValueSchema.safeParse(change.value);
            if (!value.success) {
              result.skipped.push('unreadable account update');
              continue;
            }
            await prisma.$transaction((tx) => ingestAccountUpdate(tx, entry.id, value.data));
            continue;
          }
          if (BUSINESS_APP_FIELDS.has(change.field)) {
            await ingestBusinessApp(prisma, entry.id, change.field, change.value, result);
            continue;
          }
          if (change.field !== 'messages') {
            result.skipped.push(`field ${change.field} is not handled yet`);
            continue;
          }
          const value = waValueSchema.safeParse(change.value);
          if (!value.success) {
            result.skipped.push('unreadable change value');
            continue;
          }
          await prisma.$transaction((tx) => ingestValue(tx, entry.id, value.data, result), {
            timeout: 30_000,
          });
        }
      }
    }
    await prisma.webhookInbox.update({
      where: { id: inboxId },
      data: {
        processedAt: new Date(),
        attempts: { increment: 1 },
        lastError: result.skipped.length ? result.skipped.join('; ').slice(0, 1000) : null,
      },
    });
    return result;
  } catch (e) {
    await prisma.webhookInbox.update({
      where: { id: inboxId },
      data: {
        attempts: { increment: 1 },
        lastError: (e instanceof Error ? e.message : String(e)).slice(0, 1000),
      },
    });
    throw e;
  }
}

type WaValue = ReturnType<typeof waValueSchema.parse>;

const BUSINESS_APP_FIELDS = new Set(['smb_message_echoes', 'history', 'smb_app_state_sync']);

/** What happens on a consultant's WhatsApp Business phone app (ADR 0034). */
async function ingestBusinessApp(
  prisma: PrismaClient,
  wabaId: string,
  field: string,
  raw: unknown,
  result: IngestResult,
): Promise<void> {
  const schema =
    field === 'smb_message_echoes'
      ? waEchoesValueSchema
      : field === 'history'
        ? waHistoryValueSchema
        : waStateSyncValueSchema;
  const value = schema.safeParse(raw);
  if (!value.success) {
    result.skipped.push(`unreadable ${field} value`);
    return;
  }
  // A history chunk can hold many chats; give it longer than a normal batch.
  await prisma.$transaction(
    async (tx) => {
      const account = await accountFor(tx, wabaId, value.data.metadata.phone_number_id, result);
      if (!account) return;
      const r = { messages: 0, duplicates: 0, contacts: 0, skipped: result.skipped };
      if (field === 'smb_message_echoes')
        await ingestEchoes(tx, account, waEchoesValueSchema.parse(raw), r);
      else if (field === 'history')
        await ingestHistory(tx, account, waHistoryValueSchema.parse(raw), r);
      else await ingestStateSync(tx, account, waStateSyncValueSchema.parse(raw), r);
      result.messages += r.messages;
      result.duplicates += r.duplicates;
      result.contacts += r.contacts;
    },
    { timeout: 120_000 },
  );
}

/** The connected number a change is for, locked so one writer at a time files it. */
async function accountFor(tx: Tx, wabaId: string, phoneNumberId: string, result: IngestResult) {
  const account = await tx.channelAccount.findUnique({ where: { phoneNumberId } });
  if (!account?.enabled) {
    result.skipped.push(`number ${phoneNumberId} is not connected in FlyDesk`);
    return null;
  }
  if (account.wabaId && account.wabaId !== wabaId) {
    result.skipped.push(`number ${phoneNumberId} belongs to another WhatsApp account`);
    return null;
  }
  // One writer per business number at a time, so the same person never becomes two contacts.
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${phoneNumberId}))::text AS locked`;
  await tx.channelAccount.update({
    where: { id: account.id },
    data: { lastWebhookAt: new Date() },
  });
  return account;
}

async function ingestValue(
  tx: Tx,
  wabaId: string,
  value: WaValue,
  result: IngestResult,
): Promise<void> {
  const account = await accountFor(tx, wabaId, value.metadata.phone_number_id, result);
  if (!account) return;

  const contacts = value.contacts ?? [];
  for (const item of value.messages ?? []) {
    const m = waMessageSchema.safeParse(item);
    if (!m.success) {
      result.skipped.push('unreadable message');
      continue;
    }
    const filed = await ingestMessage(tx, account, m.data, contacts);
    if (filed) result.messages++;
    else result.duplicates++;
  }
  for (const item of value.statuses ?? []) {
    const s = waStatusSchema.safeParse(item);
    if (!s.success) {
      result.skipped.push('unreadable status');
      continue;
    }
    await ingestStatus(tx, account.id, s.data);
    result.statuses++;
  }
}

/** Returns false when the message was already filed (Meta retries and can send duplicates). */
export async function ingestMessage(
  tx: Tx,
  account: Account,
  m: WaMessage,
  contacts: WaContact[],
): Promise<boolean> {
  const seen = await tx.messageRef.findUnique({
    where: { channelAccountId_externalId: { channelAccountId: account.id, externalId: m.id } },
  });
  if (seen) return false;

  const profile =
    contacts.find((c) => m.from_user_id && c.user_id === m.from_user_id) ??
    contacts.find((c) => m.from && c.wa_id === m.from) ??
    (contacts.length === 1 ? contacts[0] : undefined);
  const contactId = await resolveContact(tx, account, {
    bsuid: m.from_user_id ?? profile?.user_id,
    parentBsuid: m.from_parent_user_id ?? profile?.parent_user_id,
    waId: m.from ?? profile?.wa_id,
    username: profile?.username,
    profileName: profile?.profile?.name,
  });

  // A changed phone number arrives as a system message; keep the identity current.
  if (m.type === 'system' && m.system?.type === 'user_changed_number' && m.system.wa_id) {
    await tx.contactIdentity.updateMany({
      where: { organizationId: account.organizationId, contactId, channel: 'whatsapp' },
      data: { waId: m.system.wa_id, phoneE164: `+${m.system.wa_id}` },
    });
  }

  const conversation = await tx.conversation.upsert({
    where: { channelAccountId_contactId: { channelAccountId: account.id, contactId } },
    create: {
      organizationId: account.organizationId,
      branchId: account.branchId,
      channelAccountId: account.id,
      contactId,
      departmentId: account.departmentId,
    },
    update: {},
  });

  const n = normalizeWaMessage(m);
  const sentAt = waTime(m.timestamp);
  const ad = await recordAd(tx, account, m, sentAt);
  const createdAt = new Date();
  const message = await tx.message.create({
    data: {
      createdAt,
      organizationId: account.organizationId,
      conversationId: conversation.id,
      direction: 'inbound',
      type: m.type,
      externalId: m.id,
      status: 'received',
      content: n.content,
      raw: m as unknown as Prisma.InputJsonValue,
      replyToExternalId: n.replyToExternalId,
      // Received on a consultant's phone: read there, so it never notifies anyone here.
      ...(account.onBusinessApp ? { origin: 'business_app' } : {}),
      sentAt,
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
        // Empty for numbers linked by QR code: their files do not come from Meta (ADR 0073).
        externalMediaId: n.media.mediaId || null,
      },
    });
  }

  // Messages can arrive out of order: only a newer one replaces the chat-list preview.
  const newer = !conversation.lastMessageAt || sentAt >= conversation.lastMessageAt;
  // Lead automation (ADR 0052) decides for new chats and chats still waiting for someone, when
  // the business has switched it on; otherwise the earlier sharing decides (ADR 0027/0028).
  const routed =
    !account.onBusinessApp &&
    m.type !== 'system' &&
    (!conversation.lastMessageAt || !conversation.assigneeId)
      ? await routeWhatsAppLead(tx, account, conversation, contactId, m)
      : null;
  const assignee = routed
    ? undefined
    : account.onBusinessApp
      ? await ownerAssignee(tx, account, conversation.assigneeId)
      : await autoAssignee(tx, account, conversation.assigneeId, ad?.assignUserIds);
  if (assignee !== undefined)
    await recordAutoAssign(
      tx,
      account,
      conversation.id,
      conversation.assigneeId,
      assignee,
      Boolean(ad?.assignUserIds.length),
    );
  await tx.conversation.update({
    where: { id: conversation.id },
    data: {
      ...(assignee !== undefined ? { assigneeId: assignee } : {}),
      ...(ad && (!conversation.adAt || sentAt >= conversation.adAt)
        ? { adSourceId: ad.id, adAt: sentAt }
        : {}),
      // Every chat counts as unread until it is opened, consultants' phone-app numbers too, now
      // that consultants work them in My WhatsApp (ADR 0062). Phones still get no push for them.
      unreadCount: { increment: 1 },
      status: 'open',
      ...(!conversation.lastInboundAt || sentAt > conversation.lastInboundAt
        ? { lastInboundAt: sentAt }
        : {}),
      ...(newer
        ? {
            lastMessageAt: sentAt,
            lastMessagePreview: previewOf(n.content),
            lastMessageDir: 'inbound',
            lastMessageKind: n.content.kind,
          }
        : {}),
      version: { increment: 1 },
    },
  });
  return true;
}

/**
 * The ad or post a message came from, kept once per number (ADR 0028). Meta repeats the ad's text
 * on each referral, so the newest wording is kept.
 */
async function recordAd(tx: Tx, account: Account, m: WaMessage, at: Date) {
  const r = m.referral;
  const sourceId = r?.source_id?.trim();
  if (!r || !sourceId) return null;
  const details = {
    sourceType: r.source_type ?? 'ad',
    headline: r.headline ?? null,
    body: r.body ?? null,
    sourceUrl: r.source_url ?? null,
    mediaType: r.media_type ?? null,
    thumbnailUrl: r.thumbnail_url ?? r.image_url ?? null,
  };
  const existing = await tx.adSource.findUnique({
    where: { channelAccountId_sourceId: { channelAccountId: account.id, sourceId } },
  });
  if (!existing)
    return tx.adSource.create({
      data: {
        organizationId: account.organizationId,
        channelAccountId: account.id,
        sourceId,
        ...details,
        firstSeenAt: at,
        lastSeenAt: at,
      },
    });
  return tx.adSource.update({
    where: { id: existing.id },
    data: at >= existing.lastSeenAt ? { ...details, lastSeenAt: at } : {},
  });
}

/** The customer's words in a first message: text, a button or list choice, or a caption. */
export function messageText(m: WaMessage): string | null {
  return (
    m.text?.body ??
    m.interactive?.button_reply?.title ??
    m.interactive?.list_reply?.title ??
    m.button?.text ??
    null
  );
}

/** The service a customer picked from buttons or a list, when they did. */
function chosenService(m: WaMessage): string | null {
  return (
    m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? m.button?.text ?? null
  );
}

async function routeWhatsAppLead(
  tx: Tx,
  account: Account,
  conversation: { id: string; assigneeId: string | null; lastMessageAt: Date | null },
  contactId: string,
  m: WaMessage,
): Promise<boolean> {
  const r = m.referral;
  const contact = await tx.contact.findUnique({
    where: { id: contactId },
    select: { ownerId: true, preferredLanguage: true, createdAt: true },
  });
  const text = messageText(m);
  const waId = m.from ?? null;
  const facts: LeadFacts = {
    ...emptyFacts(r?.source_id ? 'click_to_whatsapp' : 'whatsapp'),
    adId: r?.source_id && (r.source_type ?? 'ad') === 'ad' ? r.source_id : null,
    channelAccountId: account.id,
    referralHeadline: r?.headline ?? null,
    referralBody: r?.body ?? null,
    message: text,
    country: countryOfPhone(waId),
    language: guessLanguage(text, contact?.preferredLanguage ?? null),
    service: chosenService(m),
    // A contact that existed before this chat, or a chat that already had messages.
    existingCustomer:
      Boolean(conversation.lastMessageAt) ||
      Boolean(contact && contact.createdAt.getTime() < Date.now() - 60_000),
  };
  const routed = await routeLead(tx, {
    organizationId: account.organizationId,
    source: facts.source,
    sourceRef: `wa:${m.id}`,
    facts,
    contactId,
    conversationId: conversation.id,
    channelAccountId: account.id,
    currentOwnerId: conversation.assigneeId ?? contact?.ownerId ?? null,
    phoneDigits: waId,
  });
  return routed !== null;
}

const RANK: Record<MessageStatus, number> = {
  received: 0,
  queued: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  played: 4,
  failed: 1,
};
const WA_STATUSES = new Set<MessageStatus>(['sent', 'delivered', 'read', 'played', 'failed']);

export async function ingestStatus(tx: Tx, channelAccountId: string, s: WaStatus): Promise<void> {
  const status = s.status as MessageStatus;
  if (!WA_STATUSES.has(status)) return;
  const at = waTime(s.timestamp);
  await tx.messageStatusEvent.create({
    data: {
      channelAccountId,
      externalId: s.id,
      status,
      occurredAt: at,
      raw: s as unknown as Prisma.InputJsonValue,
    },
  });
  const ref = await tx.messageRef.findUnique({
    where: { channelAccountId_externalId: { channelAccountId, externalId: s.id } },
  });
  // Statuses for messages sent by another tool (e.g. Respond.io during shadow mode) have no
  // message here; the event above is kept for reconciliation.
  if (!ref) return;
  const key = { id_createdAt: { id: ref.messageId, createdAt: ref.messageCreatedAt } };
  const current = await tx.message.findUnique({ where: key });
  if (!current || current.direction !== 'outbound') return;
  // Only move forward. A failure counts only before the message reached the phone.
  const forward =
    status === 'failed'
      ? RANK[current.status] < RANK.delivered
      : RANK[status] > RANK[current.status] || current.status === 'failed';
  await tx.message.update({
    where: key,
    data: {
      ...(forward ? { status } : {}),
      ...(status === 'sent' && !current.sentAt ? { sentAt: at } : {}),
      ...((status === 'delivered' || RANK[status] > RANK.delivered) && !current.deliveredAt
        ? { deliveredAt: at }
        : {}),
      ...((status === 'read' || status === 'played') && !current.readAt ? { readAt: at } : {}),
      ...(status === 'failed' && forward
        ? { error: (s.errors ?? []) as unknown as Prisma.InputJsonValue }
        : {}),
    },
  });
}
