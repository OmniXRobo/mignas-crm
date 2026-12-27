import { appendAudit, type WhatsAppQrSend } from '@flydesk/db';
import type { MessageContent } from '@flydesk/shared';
import { type OutgoingFile, toOutgoing } from './convert.js';
import { type Connection, pacedGapMs, type QrGateway } from './gateway.js';
import type { QuotedMessage } from './socket.js';

/** Something about the message itself, so trying again cannot help. */
class NotSendable extends Error {}

/** Long enough for a large video; shorter than the gateway's limit for a stuck send. */
const SEND_TIMEOUT_MS = 4 * 60_000;

function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('WhatsApp did not answer. Check on the phone whether the customer got it.'));
    }, ms);
  });
  return Promise.race([work, late]).finally(() => {
    clearTimeout(timer);
  });
}

/**
 * Sends the next message that is due on a number (ADR 0073). Replies to customers who wrote in the
 * last 24 hours go out at once; cold and bulk messages wait a random 30 to 90 seconds after the
 * one before, whatever way they were sent. A message is given its WhatsApp id before it leaves and
 * is never tried twice, so a crash can lose one but never repeat one.
 */
export async function sendNext(g: QrGateway, c: Connection, random: () => number): Promise<void> {
  const { prisma, live, log } = g.deps;
  const session = await prisma.whatsAppQrSession.findUnique({
    where: { channelAccountId: c.account },
    select: { wanted: true, nextPacedAt: true },
  });
  if (session?.wanted !== 'on') return;
  const coldDue = !session.nextPacedAt || session.nextPacedAt.getTime() <= Date.now();
  const next = await prisma.whatsAppQrSend.findFirst({
    where: {
      channelAccountId: c.account,
      status: 'queued',
      ...(coldDue ? {} : { paced: false }),
    },
    orderBy: [{ paced: 'asc' }, { createdAt: 'asc' }],
  });
  if (!next) return;
  const claimed = await prisma.$transaction(async (tx) => {
    const r = await tx.whatsAppQrSend.updateMany({
      where: { id: next.id, status: 'queued' },
      data: { status: 'sending', attemptedAt: new Date() },
    });
    if (r.count && next.paced)
      await tx.whatsAppQrSession.update({
        where: { channelAccountId: c.account },
        data: { nextPacedAt: new Date(Date.now() + pacedGapMs(random)) },
      });
    return r.count > 0;
  });
  if (!claimed) return;

  const sent = { handedOver: false };
  try {
    await deliver(g, c, next, () => {
      sent.handedOver = true;
    });
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    // The connection went before anything was sent: it keeps its place in the queue.
    if (!sent.handedOver && !(e instanceof NotSendable) && !c.open) {
      await prisma.whatsAppQrSend.update({
        where: { id: next.id },
        data: { status: 'queued', attemptedAt: null },
      });
      return;
    }
    log.warn('message not sent', { account: c.account, message: next.id, error: reason });
    await g.failSends(
      { id: next.id },
      sent.handedOver && !c.open
        ? 'The connection was lost while sending. Check on the phone whether the customer got it.'
        : reason,
    );
    await audit(g, c, next, 'failed', reason);
  }
  live(['inbox']);
}

async function deliver(
  g: QrGateway,
  c: Connection,
  item: WhatsAppQrSend,
  handOver: () => void,
): Promise<void> {
  const { prisma, media } = g.deps;
  const socket = c.socket;
  if (!socket) throw new Error('The number is not connected.');
  const key = { id_createdAt: { id: item.id, createdAt: item.messageCreatedAt } };
  const [message, identity, optedOut, files] = await Promise.all([
    prisma.message.findUniqueOrThrow({ where: key }),
    prisma.contactIdentity.findFirst({
      where: { contactId: item.contactId, channel: 'whatsapp' },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.whatsAppOptOut.findUnique({
      where: {
        organizationId_contactId: {
          organizationId: item.organizationId,
          contactId: item.contactId,
        },
      },
    }),
    prisma.attachment.findMany({ where: { messageId: item.id }, take: 1 }),
  ]);
  // Checked again here: STOP may have come while the message waited.
  if (optedOut) throw new NotSendable('The customer wrote STOP, so this was not sent.');
  const to = {
    waId: identity?.waId ?? null,
    lid: identity?.bsuid?.startsWith('lid:') ? identity.bsuid.slice(4) : null,
  };
  if (!to.waId && !to.lid) throw new NotSendable('This contact has no WhatsApp number.');
  if (item.paced && to.waId && !(await socket.exists(to.waId)))
    throw new NotSendable('This phone number is not on WhatsApp.');

  let file: OutgoingFile | null = null;
  const att = files[0];
  if (att?.storageKey) {
    if (!media) throw new NotSendable('File storage is not set up.');
    file = {
      bytes: await media.store.bytes(att.storageKey),
      mimeType: att.mimeType ?? 'application/octet-stream',
      fileName: att.fileName,
    };
  }
  const content = toOutgoing(message.content as MessageContent, file);
  if (!content) throw new NotSendable('This kind of message cannot be sent on a QR-linked number.');
  const quoted = message.replyToExternalId
    ? await quotedMessage(g, c.account, message.replyToExternalId)
    : null;

  const externalId = socket.newMessageId();
  await prisma.$transaction(async (tx) => {
    await tx.message.update({ where: key, data: { externalId } });
    await tx.messageRef.create({
      data: {
        channelAccountId: c.account,
        externalId,
        messageId: item.id,
        messageCreatedAt: item.messageCreatedAt,
        conversationId: item.conversationId,
      },
    });
  });
  handOver();
  await within(SEND_TIMEOUT_MS, socket.send(to, content, { id: externalId, quoted }));
  const now = new Date();
  await prisma.$transaction([
    prisma.whatsAppQrSend.update({ where: { id: item.id }, data: { status: 'sent', sentAt: now } }),
    // Not when a tick was already quicker.
    prisma.message.updateMany({
      where: { id: item.id, createdAt: item.messageCreatedAt, status: 'queued' },
      data: { status: 'sent', sentAt: now },
    }),
  ]);
  await audit(g, c, item, 'sent', null);
}

async function quotedMessage(
  g: QrGateway,
  account: string,
  externalId: string,
): Promise<QuotedMessage | null> {
  const { prisma } = g.deps;
  const ref = await prisma.messageRef.findUnique({
    where: { channelAccountId_externalId: { channelAccountId: account, externalId } },
  });
  const m = ref
    ? await prisma.message.findUnique({
        where: { id_createdAt: { id: ref.messageId, createdAt: ref.messageCreatedAt } },
        select: { direction: true, content: true, raw: true },
      })
    : null;
  if (!m) return null;
  const c = m.content as MessageContent;
  const web = (m.raw as { wa_web?: unknown } | null)?.wa_web;
  return {
    id: externalId,
    fromMe: m.direction === 'outbound',
    web: typeof web === 'string' ? web : null,
    text: c.kind === 'text' ? c.body : 'caption' in c ? (c.caption ?? '') : '',
  };
}

/** The tamper-evident record of each send; who asked for it is in `conversation.message_sent`. */
async function audit(
  g: QrGateway,
  c: Connection,
  item: WhatsAppQrSend,
  outcome: 'sent' | 'failed',
  reason: string | null,
): Promise<void> {
  await g.deps.prisma.$transaction((tx) =>
    appendAudit(tx, {
      organizationId: item.organizationId,
      action: outcome === 'sent' ? 'whatsapp_qr.message_sent' : 'whatsapp_qr.message_failed',
      actorType: 'system',
      entityType: 'conversation',
      entityId: item.conversationId,
      outcome: outcome === 'sent' ? 'success' : 'failure',
      metadata: {
        messageId: item.id,
        channelAccountId: c.account,
        contactId: item.contactId,
        sentByUserId: item.sentByUserId,
        ...(item.apiKeyId ? { apiKeyId: item.apiKeyId } : {}),
        ...(reason ? { reason } : {}),
      },
    }),
  );
}
