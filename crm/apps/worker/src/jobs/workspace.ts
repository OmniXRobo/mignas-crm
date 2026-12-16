import type { PrismaClient } from '@flydesk/db';
import type { PushSender } from '../fcm.js';

/** Follow-ups and tasks remind their person this long before they are due (ADR 0062). */
export const TASK_REMINDER_MS = 15 * 60_000;
/** Notices older than this are not sent to phones any more (a worker that was down catches up quietly). */
const PUSH_WINDOW_MS = 60 * 60_000;

/**
 * Due follow-ups and tasks (ADR 0062): a notice under the person's bell, once, 15 minutes before
 * it is due (or at once when it was made already due). The phone notification follows from the
 * notice (`sweepNoticePush`).
 */
export async function sweepTaskReminders(
  prisma: PrismaClient,
  now = new Date(),
): Promise<{ reminded: number }> {
  const due = await prisma.staffTask.findMany({
    where: {
      status: 'open',
      deletedAt: null,
      remindedAt: null,
      dueAt: { not: null, lte: new Date(now.getTime() + TASK_REMINDER_MS) },
    },
    select: {
      id: true,
      organizationId: true,
      kind: true,
      title: true,
      assigneeId: true,
      dueAt: true,
      conversationId: true,
    },
    orderBy: { dueAt: 'asc' },
    take: 200,
  });
  let reminded = 0;
  for (const t of due) {
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.staffTask.updateMany({
        where: { id: t.id, remindedAt: null },
        data: { remindedAt: now },
      });
      if (!claimed.count) return;
      const late = Boolean(t.dueAt && t.dueAt.getTime() < now.getTime());
      const what = t.kind === 'follow_up' ? 'Follow-up' : 'Task';
      await tx.staffNotice.create({
        data: {
          organizationId: t.organizationId,
          userId: t.assigneeId,
          kind: 'task_due',
          title: late ? `${what} overdue` : `${what} due soon`,
          body: t.title.slice(0, 500),
          url: t.conversationId
            ? `/inbox?c=${t.conversationId}`
            : t.kind === 'follow_up'
              ? '/follow-ups'
              : '/tasks',
        },
      });
      reminded++;
    });
  }
  return { reminded };
}

/** Sends each new notice to the person's phones once (Firebase), like chat notifications. */
export async function sweepNoticePush(
  prisma: PrismaClient,
  sender: PushSender,
  now = new Date(),
): Promise<{ notices: number; sent: number; invalid: number; failed: number }> {
  const result = { notices: 0, sent: 0, invalid: 0, failed: 0 };
  const rows = await prisma.staffNotice.findMany({
    where: {
      pushedAt: null,
      readAt: null,
      createdAt: { gte: new Date(now.getTime() - PUSH_WINDOW_MS) },
    },
    orderBy: { createdAt: 'asc' },
    take: 100,
  });
  for (const n of rows) {
    const claimed = await prisma.staffNotice.updateMany({
      where: { id: n.id, pushedAt: null },
      data: { pushedAt: now },
    });
    if (!claimed.count) continue;
    result.notices++;
    const devices = await prisma.pushDevice.findMany({
      where: {
        userId: n.userId,
        revokedAt: null,
        session: { revokedAt: null, stage: 'active', expiresAt: { gt: now } },
        user: { status: 'active', deletedAt: null },
      },
    });
    for (const d of devices) {
      try {
        const r = await sender.send({
          token: d.token,
          platform: d.platform === 'ios' ? 'ios' : 'android',
          title: n.title,
          body: (n.body || 'Open the CRM to see it.').slice(0, 180),
          tag: `notice-${n.id}`,
          data: { url: n.url },
        });
        if (r === 'sent') result.sent++;
        else if (r === 'invalid_token') {
          result.invalid++;
          await prisma.pushDevice.update({ where: { id: d.id }, data: { revokedAt: now } });
        }
      } catch {
        result.failed++;
      }
    }
  }
  return result;
}
