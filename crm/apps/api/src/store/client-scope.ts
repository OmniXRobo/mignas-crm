import { Injectable } from '@nestjs/common';
import type { Prisma } from '@flydesk/db';
import { type PermissionKey, scopeFilter } from '@flydesk/shared';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Which clients' orders, licences and MT5 accounts a staff member may see (ADR 0031). A client is
 * "theirs" through the WhatsApp chat: Staff see the clients whose chat they hold, Team Leaders the
 * clients whose chat came in on their department's numbers, Admins and above everyone. A portal
 * account belongs to a chat by its linked contact or by the same phone number.
 */
@Injectable()
export class ClientScope {
  constructor(private readonly prisma: PrismaService) {}

  async where(actor: StaffActor, key: PermissionKey): Promise<Prisma.PortalAccountWhereInput> {
    const f = scopeFilter(actor, key);
    if (!f) throw Problem.forbidden();
    const base = { organizationId: actor.organizationId };
    if (f.kind === 'all') return base;
    const conversations: Prisma.ConversationWhereInput =
      f.kind === 'branch'
        ? { organizationId: actor.organizationId, branchId: f.branchId }
        : f.kind === 'department'
          ? { organizationId: actor.organizationId, departmentId: { in: [...f.departmentIds] } }
          : { organizationId: actor.organizationId, assigneeId: actor.userId };
    const contacts = await this.prisma.db.conversation.findMany({
      where: conversations,
      select: { contactId: true },
      distinct: ['contactId'],
    });
    const contactIds = contacts.map((c) => c.contactId);
    if (!contactIds.length) return { ...base, id: { in: [] } };
    const phones = await this.prisma.db.contactIdentity.findMany({
      where: { contactId: { in: contactIds }, phoneE164: { not: null } },
      select: { phoneE164: true },
    });
    return {
      ...base,
      OR: [
        { contactId: { in: contactIds } },
        { phoneE164: { in: phones.map((p) => p.phoneE164).filter((p): p is string => !!p) } },
      ],
    };
  }

  /** Throws unless the client is in the actor's scope for `key`. */
  async assert(actor: StaffActor, key: PermissionKey, portalAccountId: string): Promise<void> {
    const where = await this.where(actor, key);
    const hit = await this.prisma.db.portalAccount.findFirst({
      where: { AND: [where, { id: portalAccountId }] },
      select: { id: true },
    });
    if (!hit) throw Problem.notFound();
  }
}
