import { appendAudit, type PrismaClient } from '@flydesk/db';
import { optOutIntent } from '@flydesk/shared';
import { type BusinessAppResult, ingestEchoes } from './business-app.js';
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
