import type { Prisma, PrismaClient } from '@flydesk/db';
import type { InboundEvent } from './types.js';

type Db = PrismaClient | Prisma.TransactionClient;

const PREVIEW = 140;

export function previewText(e: Pick<InboundEvent, 'text' | 'media'>): string {
  const t = e.text.trim();
  if (t) return t.slice(0, PREVIEW);
  const kind = e.media[0]?.type;
  return kind ? `[${kind}]` : '';
}

/**
 * Files one DM or comment into its thread: the thread is made on first sight, the message is kept
 * once per platform id (webhooks and polls repeat), and an inbound message reopens a resolved
 * thread. Returns true when the message is new.
 */
export async function fileEvent(
  db: Db,
  account: { id: string; organizationId: string },
  e: InboundEvent,
): Promise<boolean> {
  const thread = await db.socialThread.upsert({
    where: {
      accountId_kind_externalId: {
        accountId: account.id,
        kind: e.kind,
        externalId: e.threadExternalId,
      },
    },
    create: {
      organizationId: account.organizationId,
      accountId: account.id,
      kind: e.kind,
      externalId: e.threadExternalId,
      postExternalId: e.postExternalId ?? null,
      postUrl: e.postUrl ?? null,
      postPreview: e.postPreview ?? null,
      participantId: e.participantId ?? null,
      participantName: e.participantName ?? null,
      participantHandle: e.participantHandle ?? null,
    },
    update: {},
  });
  const inserted = await db.socialMessage.createMany({
    data: [
      {
        organizationId: account.organizationId,
        threadId: thread.id,
        direction: e.direction,
        externalId: e.externalId,
        authorName: e.authorName ?? null,
        text: e.text,
        media: e.media,
        status: e.direction === 'inbound' ? 'received' : 'sent',
        sentAt: e.at,
      },
    ],
    skipDuplicates: true,
  });
  if (!inserted.count) return false;

  const newer = !thread.lastMessageAt || e.at >= thread.lastMessageAt;
  const inbound = e.direction === 'inbound';
  await db.socialThread.update({
    where: { id: thread.id },
    data: {
      ...(newer
        ? {
            lastMessageAt: e.at,
            lastPreview: previewText(e),
            lastDirection: e.direction,
          }
        : {}),
      ...(inbound
        ? {
            unreadCount: { increment: 1 },
            status: 'open',
            ...(!thread.lastInboundAt || e.at > thread.lastInboundAt
              ? { lastInboundAt: e.at }
              : {}),
          }
        : {}),
      // Fill in what an earlier event did not know.
      ...(!thread.participantName && e.participantName
        ? { participantName: e.participantName }
        : {}),
      ...(!thread.participantHandle && e.participantHandle
        ? { participantHandle: e.participantHandle }
        : {}),
      ...(!thread.postUrl && e.postUrl ? { postUrl: e.postUrl } : {}),
      ...(!thread.postPreview && e.postPreview ? { postPreview: e.postPreview } : {}),
    },
  });
  return true;
}
