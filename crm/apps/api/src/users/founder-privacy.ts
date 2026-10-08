import type { Prisma } from '@flydesk/db';
import type { StaffActor } from '../auth/principal.js';
import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * The Founder is invisible to everyone else (Owners, Managers, Staff and Clients): never listed,
 * never manageable, and never shown in the audit log or the roles screen. See ADR 0015.
 */
export const FOUNDER_LEVEL = 0;

/** What everyone else sees where a Founder's name would appear. */
export const MANAGEMENT = 'Management';

export function seesFounders(actor: StaffActor): boolean {
  return actor.level === FOUNDER_LEVEL;
}

/** Extra user filter for the actor: excludes Founder accounts unless the actor is a Founder. */
export function visibleUsers(actor: StaffActor): Prisma.UserWhereInput {
  return seesFounders(actor) ? {} : { roles: { none: { role: { level: FOUNDER_LEVEL } } } };
}

/** Ids of Founder accounts to hide from the actor; empty for a Founder. */
export async function hiddenUserIds(prisma: PrismaService, actor: StaffActor): Promise<string[]> {
  if (seesFounders(actor)) return [];
  const rows = await prisma.db.userRole.findMany({
    where: { role: { organizationId: actor.organizationId, level: FOUNDER_LEVEL } },
    select: { userId: true },
  });
  return [...new Set(rows.map((r) => r.userId))];
}
