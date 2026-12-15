import type { SocialReplyNote } from '@flydesk/shared';
import { adapterFor } from './adapters/index.js';
import { SocialApiError } from './http.js';
import { previewText } from './ingest.js';
import { accessToken } from './oauth.js';
import type { AccountRow, SocialDeps, ThreadRow } from './types.js';

const select = {
  id: true,
  organizationId: true,
  platform: true,
  externalId: true,
  name: true,
  handle: true,
  parentId: true,
  settings: true,
  pollState: true,
} as const;

/** Why a reply on this thread cannot go now, or null. */
export function replyBlocked(
  platform: AccountRow['platform'],
  thread: ThreadRow,
  now = new Date(),
): string | null {
  const adapter = adapterFor(platform);
  if (thread.kind === 'dm') {
    if (!adapter?.replyDm) return 'This platform does not allow answering messages from the CRM.';
    return adapter.dmBlocked?.(thread, now) ?? null;
  }
  if (!adapter?.replyComment)
    return 'This platform does not allow answering comments from the CRM.';
  return null;
}

/** What will happen to a reply on this thread now (shown above the reply box), or null. */
export function replyNote(
  platform: AccountRow['platform'],
  thread: ThreadRow,
  now = new Date(),
): SocialReplyNote | null {
  if (thread.kind !== 'dm') return null;
  return adapterFor(platform)?.dmNote?.(thread, now) ?? null;
}

/**
 * Sends a consultant's reply on the platform and files it in the thread. The message is saved
 * as `sending` first, so a failure stays visible with its reason.
 */
export async function sendReply(
  deps: SocialDeps,
  threadId: string,
  userId: string,
  authorName: string,
  text: string,
): Promise<{ messageId: string; ok: boolean; error: string | null }> {
  const fetcher = deps.fetch ?? fetch;
  const thread = await deps.prisma.socialThread.findUniqueOrThrow({
    where: { id: threadId },
    include: { account: { select } },
  });
  const blocked = replyBlocked(thread.account.platform, thread);
  if (blocked) throw new SocialApiError(blocked);
  const now = new Date();
  const msg = await deps.prisma.socialMessage.create({
    data: {
      organizationId: thread.organizationId,
      threadId,
      direction: 'outbound',
      authorName,
      text,
      sentByUserId: userId,
      status: 'sending',
      sentAt: now,
    },
  });
  try {
    const adapter = adapterFor(thread.account.platform);
    const parent = thread.account.parentId
      ? await deps.prisma.socialAccount.findUnique({
          where: { id: thread.account.parentId },
          select,
        })
      : null;
    const token = await accessToken(deps, thread.account.id);
    const ctx = { deps, fetch: fetcher, account: thread.account, parent, token };
    let externalId: string;
    if (thread.kind === 'dm') {
      if (!adapter?.replyDm) throw new SocialApiError('Messages cannot be answered here.');
      ({ externalId } = await adapter.replyDm(ctx, thread, text));
    } else {
      if (!adapter?.replyComment) throw new SocialApiError('Comments cannot be answered here.');
      const lastInbound = await deps.prisma.socialMessage.findFirst({
        where: { threadId, direction: 'inbound', externalId: { not: null } },
        orderBy: { sentAt: 'desc' },
        select: { externalId: true },
      });
      ({ externalId } = await adapter.replyComment(
        ctx,
        thread,
        lastInbound?.externalId ?? null,
        text,
      ));
    }
    // An echo of this message may already have been filed by a webhook; keep ours.
    await deps.prisma.socialMessage.deleteMany({ where: { threadId, externalId } });
    await deps.prisma.socialMessage.update({
      where: { id: msg.id },
      data: { status: 'sent', externalId },
    });
    await deps.prisma.socialThread.update({
      where: { id: threadId },
      data: {
        lastMessageAt: now,
        lastPreview: previewText({ text, media: [] }),
        lastDirection: 'outbound',
        unreadCount: 0,
      },
    });
    return { messageId: msg.id, ok: true, error: null };
  } catch (e) {
    const error = e instanceof SocialApiError ? e.message : String(e).slice(0, 300);
    await deps.prisma.socialMessage.update({
      where: { id: msg.id },
      data: { status: 'failed', error },
    });
    return { messageId: msg.id, ok: false, error };
  }
}
