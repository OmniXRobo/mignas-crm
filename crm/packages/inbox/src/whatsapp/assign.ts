import { appendAudit, recordAssignment } from '@flydesk/db';
import type { Account, Tx } from './contacts.js';

/** Roles at this level (the Founder) are never given chats automatically (ADR 0015). */
const FOUNDER_LEVEL = 0;

/**
 * Who should hold a chat the customer just wrote in (ADR 0027). A chat keeps its person while
 * they are active, so returning customers reach whoever helped them before. A chat with nobody,
 * or with someone who has left, goes to whichever chosen person has the fewest open chats; with
 * no one chosen it waits in the queue. Returns the new holder, or undefined for no change.
 */
export async function autoAssignee(
  tx: Tx,
  account: Account,
  current: string | null,
  /** People chosen for the ad the customer came from (ADR 0028); they come before the number's. */
  adPeople: readonly string[] = [],
): Promise<string | null | undefined> {
  if (current) {
    const holder = await tx.user.findUnique({
      where: { id: current },
      select: { status: true, deletedAt: true },
    });
    if (holder?.status === 'active' && !holder.deletedAt) return undefined;
  }
  const chosen = adPeople.length ? [...adPeople] : (account.autoAssignUserIds ?? []);
  const people = chosen.length
    ? await tx.user.findMany({
        where: {
          id: { in: chosen },
          organizationId: account.organizationId,
          status: 'active',
          deletedAt: null,
          roles: { none: { role: { level: FOUNDER_LEVEL } } },
        },
        select: { id: true },
      })
    : [];
  if (!people.length) return current ? null : undefined;
  const load = await tx.conversation.groupBy({
    by: ['assigneeId'],
    where: {
      organizationId: account.organizationId,
      status: { in: ['open', 'snoozed'] },
      assigneeId: { in: people.map((p) => p.id) },
    },
    _count: { _all: true },
  });
  const open = new Map(load.map((r) => [r.assigneeId, r._count._all]));
  // Fewest open chats first; ties follow the order the people were chosen in.
  const order = new Map(chosen.map((id, i) => [id, i]));
  const pick = [...people].sort(
    (a, b) =>
      (open.get(a.id) ?? 0) - (open.get(b.id) ?? 0) ||
      (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0),
  )[0];
  return pick?.id;
}

export async function recordAutoAssign(
  tx: Tx,
  account: Account,
  conversationId: string,
  from: string | null,
  to: string | null,
  /** The person came from the ad's own list rather than the number's (ADR 0028). */
  byAd = false,
): Promise<void> {
  await recordAssignment(tx, {
    organizationId: account.organizationId,
    conversationId,
    from,
    to,
    by: null,
    method: byAd ? 'auto_ad' : 'auto_number',
  });
  await appendAudit(tx, {
    organizationId: account.organizationId,
    action: 'conversation.auto_assigned',
    actorType: 'system',
    entityType: 'conversation',
    entityId: conversationId,
    diff: { assigneeId: { from, to } },
  });
}
