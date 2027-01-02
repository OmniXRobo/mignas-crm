import { appendAudit, type PrismaClient } from '@flydesk/db';
import { optOutIntent } from '@flydesk/shared';
import { type BusinessAppResult, ingestEchoes, ingestHistory } from './business-app.js';
import type { Tx } from './contacts.js';
import { ingestMessage, ingestStatus, messageText } from './ingest.js';
import type { WaMessage } from './payload.js';

/**
 * Filing for consultants' numbers linked by QR code (ADR 0073). The gateway turns what WhatsApp
 * Web sends into the same message shape as Meta's webhooks, so a QR chat is an ordinary inbox
 * chat: same contacts, history, reports and ticks. Like a phone-app number (ADR 0034), every chat
 * belongs to the number's owner.
 */
export interface QrPeer {
  /** The customer's phone, digits only. */
  waId: string | undefined;
  /** WhatsApp's privacy id for people whose phone number it hides. */
  lid: string | undefined;
  name: string | undefined;
}

export interface QrIncoming {
  /** Without `from`/`to`: the peer says who. Media carry an empty id. */
  message: WaMessage;
  peer: QrPeer;
  /** Sent by the consultant from their own phone. */
  fromMe: boolean;
}

/** How a hidden number is kept in `contact_identities.bsuid`. */
export const lidIdentity = (lid: string): string => `lid:${lid}`;

/** One writer per number, shared with the API's own sends and new chats. */
export async function lockChannel(tx: Tx, channelAccountId: string): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${channelAccountId}))::text AS locked`;
}

export type QrFiled = 'filed' | 'duplicate' | 'skipped';

export async function ingestQrMessage(
  prisma: PrismaClient,
  channelAccountId: string,
  item: QrIncoming,
): Promise<QrFiled> {
  return prisma.$transaction(
    async (tx) => {
      const account = await tx.channelAccount.findUnique({ where: { id: channelAccountId } });
      if (!account?.enabled || account.linkMethod !== 'qr') return 'skipped';
      await lockChannel(tx, account.id);
      await tx.channelAccount.update({
        where: { id: account.id },
        data: { lastWebhookAt: new Date() },
      });
      const { waId, lid, name } = item.peer;
      if (!waId && !lid) return 'skipped';
      if (waId && lid) await revealPhone(tx, account.organizationId, lid, waId);
      // The privacy id is only kept while the phone is unknown: contacts are otherwise matched by
      // phone, so the same person is one contact here, on Meta's API and in the lead register.
      const bsuid = waId ? undefined : lid ? lidIdentity(lid) : undefined;

      if (item.fromMe) {
        const r: BusinessAppResult = { messages: 0, duplicates: 0, contacts: 0, skipped: [] };
        await ingestEchoes(
          tx,
          account,
          {
            metadata: { phone_number_id: account.id },
            message_echoes: [
              {
                ...item.message,
                ...(waId ? { to: waId } : {}),
                ...(bsuid ? { to_user_id: bsuid } : {}),
              },
            ],
          },
          r,
        );
        if (!r.messages) return r.duplicates ? 'duplicate' : 'skipped';
      } else {
        const filed = await ingestMessage(
          tx,
          account,
          {
            ...item.message,
            ...(waId ? { from: waId } : {}),
            ...(bsuid ? { from_user_id: bsuid } : {}),
          },
          [
            {
              ...(waId ? { wa_id: waId } : {}),
              ...(bsuid ? { user_id: bsuid } : {}),
              ...(name ? { profile: { name } } : {}),
            },
          ],
        );
        if (!filed) return 'duplicate';
      }

      const ref = await tx.messageRef.findUniqueOrThrow({
        where: {
          channelAccountId_externalId: {
            channelAccountId: account.id,
            externalId: item.message.id,
          },
        },
        select: { conversationId: true },
      });
      const conversation = await tx.conversation.findUniqueOrThrow({
        where: { id: ref.conversationId },
        select: { id: true, contactId: true },
      });
      await linkLeads(
        tx,
        account.organizationId,
        conversation.contactId,
        conversation.id,
        account.ownerUserId,
      );
      if (!item.fromMe)
        await recordOptOut(tx, account.organizationId, conversation, messageText(item.message));
      return 'filed';
    },
    { timeout: 30_000 },
  );
}

export type QrTick = 'sent' | 'delivered' | 'read' | 'played' | 'failed';

/** A message from before the phone was linked. */
export interface QrPast extends QrIncoming {
  /** How far the consultant's own message got. */
  status: QrTick | null;
}

/** Files of older messages are fetched only this far back; WhatsApp deletes older ones. */
const PAST_FILE_DAYS = 14;

/**
 * Files one customer's older messages, as Meta's history import does: in their own time, never
 * unread and without notifications. Returns how many were new.
 */
export async function ingestQrHistory(
  prisma: PrismaClient,
  channelAccountId: string,
  peer: QrPeer,
  items: QrPast[],
): Promise<number> {
  const { waId, lid, name } = peer;
  if (!items.length || (!waId && !lid)) return 0;
  return prisma.$transaction(
    async (tx) => {
      const account = await tx.channelAccount.findUnique({ where: { id: channelAccountId } });
      if (!account?.enabled || account.linkMethod !== 'qr') return 0;
      await lockChannel(tx, account.id);
      if (waId && lid) await revealPhone(tx, account.organizationId, lid, waId);
      const who = waId ?? lidIdentity(lid ?? '');
      const r: BusinessAppResult = { messages: 0, duplicates: 0, contacts: 0, skipped: [] };
      await ingestHistory(
        tx,
        account,
        {
          metadata: { phone_number_id: account.id },
          history: [
            {
              threads: [
                {
                  context: {
                    ...(waId ? { wa_id: waId } : { user_id: who }),
                    ...(name ? { name } : {}),
                  },
                  messages: items.map((i) => ({
                    ...i.message,
                    ...(i.fromMe
                      ? { to: who, history_context: { status: i.status ?? 'sent' } }
                      : { from_user_id: who }),
                  })),
                },
              ],
            },
          ],
        },
        r,
      );
      if (!r.messages) return 0;
      const ref = await tx.messageRef.findFirst({
        where: {
          channelAccountId: account.id,
          externalId: { in: items.map((i) => i.message.id) },
        },
        select: { conversationId: true },
      });
      if (!ref) return 0;
      const conversation = await tx.conversation.findUniqueOrThrow({
        where: { id: ref.conversationId },
        select: { id: true, contactId: true },
      });
      await linkLeads(
        tx,
        account.organizationId,
        conversation.contactId,
        conversation.id,
        account.ownerUserId,
      );
      await tx.attachment.updateMany({
        where: {
          conversationId: conversation.id,
          status: 'pending',
          externalMediaId: null,
          messageCreatedAt: { lt: new Date(Date.now() - PAST_FILE_DAYS * 86_400_000) },
        },
        data: { status: 'failed', error: 'This older file was not copied. Open it on the phone.' },
      });
      await pastOptOut(tx, account.organizationId, conversation, items);
      return r.messages;
    },
    { timeout: 60_000 },
  );
}

/** A STOP from before linking still counts, unless the customer wrote START after it. */
async function pastOptOut(
  tx: Tx,
  organizationId: string,
  conversation: { id: string; contactId: string },
  items: QrPast[],
): Promise<void> {
  if (!items.some((i) => !i.fromMe && optOutIntent(messageText(i.message)))) return;
  const said = await tx.message.findMany({
    where: { conversationId: conversation.id, direction: 'inbound', type: 'text' },
    select: { content: true },
    orderBy: { sentAt: 'desc' },
  });
  for (const m of said) {
    const body = (m.content as { body?: unknown } | null)?.body;
    const text = typeof body === 'string' ? body : null;
    if (!optOutIntent(text)) continue;
    await recordOptOut(tx, organizationId, conversation, text);
    return;
  }
}

/** Names saved on the phone, for contacts that so far only show their number. */
export async function nameQrContacts(
  prisma: PrismaClient,
  channelAccountId: string,
  names: { waId: string; name: string }[],
): Promise<void> {
  if (!names.length) return;
  const { organizationId } = await prisma.channelAccount.findUniqueOrThrow({
    where: { id: channelAccountId },
    select: { organizationId: true },
  });
  const byPhone = new Map(names.map((n) => [n.waId, n.name]));
  const phones = [...byPhone.keys()];
  for (let i = 0; i < phones.length; i += 500) {
    const known = await prisma.contactIdentity.findMany({
      where: {
        organizationId,
        channel: 'whatsapp',
        waId: { in: phones.slice(i, i + 500) },
        contact: { conversations: { some: { channelAccountId } } },
      },
      select: { waId: true, contactId: true },
    });
    for (const k of known) {
      const displayName = k.waId && byPhone.get(k.waId);
      if (displayName)
        await prisma.contact.updateMany({
          where: { id: k.contactId, displayName: `+${k.waId ?? ''}` },
          data: { displayName },
        });
    }
  }
}

/** Delivery ticks, filed like Meta's: only ever forward. */
export async function ingestQrStatus(
  prisma: PrismaClient,
  channelAccountId: string,
  s: { id: string; status: 'sent' | 'delivered' | 'read' | 'played' | 'failed'; error?: string },
): Promise<void> {
  await prisma.$transaction((tx) =>
    ingestStatus(tx, channelAccountId, {
      id: s.id,
      status: s.status,
      timestamp: String(Math.floor(Date.now() / 1000)),
      ...(s.error ? { errors: [{ message: s.error }] } : {}),
    }),
  );
}

/** A person known only by privacy id turns out to have this phone: keep their chat and contact. */
async function revealPhone(tx: Tx, organizationId: string, lid: string, waId: string) {
  const hidden = await tx.contactIdentity.findUnique({
    where: {
      organizationId_channel_bsuid: {
        organizationId,
        channel: 'whatsapp',
        bsuid: lidIdentity(lid),
      },
    },
  });
  if (!hidden) return;
  const known = await tx.contactIdentity.findFirst({
    where: { organizationId, channel: 'whatsapp', waId },
    select: { id: true },
  });
  // Already a contact by phone: new messages go there; the older chat stays as it is.
  if (known) return;
  await tx.contactIdentity.update({
    where: { id: hidden.id },
    data: { waId, phoneE164: `+${waId}`, bsuid: null },
  });
}

/**
 * Leads of this customer that have no chat yet (imported or typed in) get this one, when they are
 * the number owner's or nobody's. A colleague's lead and a lead with a chat on the main number are
 * left alone.
 */
export async function linkLeads(
  tx: Tx,
  organizationId: string,
  contactId: string,
  conversationId: string,
  ownerUserId: string | null,
): Promise<void> {
  await tx.leadIntake.updateMany({
    where: {
      organizationId,
      contactId,
      conversationId: null,
      OR: [{ assigneeId: null }, ...(ownerUserId ? [{ assigneeId: ownerUserId }] : [])],
    },
    data: { conversationId },
  });
}

/** STOP takes effect at once, on every QR number of the business; START undoes it. */
async function recordOptOut(
  tx: Tx,
  organizationId: string,
  conversation: { id: string; contactId: string },
  text: string | null,
): Promise<void> {
  const intent = optOutIntent(text);
  if (!intent) return;
  const key = { organizationId, contactId: conversation.contactId };
  const changed =
    intent === 'stop'
      ? (await tx.whatsAppOptOut.createMany({ data: [key], skipDuplicates: true })).count
      : (await tx.whatsAppOptOut.deleteMany({ where: key })).count;
  if (!changed) return;
  await appendAudit(tx, {
    organizationId,
    action: intent === 'stop' ? 'contact.whatsapp_opted_out' : 'contact.whatsapp_opted_in',
    actorType: 'system',
    entityType: 'contact',
    entityId: conversation.contactId,
    metadata: { conversationId: conversation.id, channel: 'qr' },
  });
}
