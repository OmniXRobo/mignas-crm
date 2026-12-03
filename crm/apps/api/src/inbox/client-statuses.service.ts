import { Injectable } from '@nestjs/common';
import {
  type ClientStatusView,
  type clientStatusInputSchema,
  type LabelColor,
  scopeFilter,
} from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { InboxService } from './inbox.service.js';

type Input = z.output<typeof clientStatusInputSchema>;
const MAX = 50;

/**
 * The business's own list of client statuses (ADR 0037): managers keep the list, anyone who can
 * reply in a client's chat sets the client's status (InboxService.updateContact), and the chat
 * list, Clients page and dashboard filter and count by it.
 */
@Injectable()
export class ClientStatusesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly inbox: InboxService,
  ) {}

  async list(actor: StaffActor): Promise<ClientStatusView[]> {
    const visible = this.inbox.where(actor, 'conversation.read');
    const rows = await this.prisma.db.clientStatus.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      take: MAX,
    });
    const counts = await this.prisma.db.contact.groupBy({
      by: ['statusId'],
      where: {
        organizationId: actor.organizationId,
        statusId: { in: rows.map((r) => r.id) },
        deletedAt: null,
        conversations: { some: visible },
      },
      _count: { _all: true },
    });
    const clients = new Map(counts.map((c) => [c.statusId, c._count._all]));
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      color: r.color as LabelColor,
      position: r.position,
      closed: r.closed,
      clients: clients.get(r.id) ?? 0,
    }));
  }

  private manage(actor: StaffActor): void {
    if (!scopeFilter(actor, 'conversation.assign'))
      throw Problem.forbidden('Only managers can change the list of statuses.');
  }

  private async taken(actor: StaffActor, name: string, except?: string): Promise<void> {
    const clash = await this.prisma.db.clientStatus.count({
      where: {
        organizationId: actor.organizationId,
        name: { equals: name, mode: 'insensitive' },
        deletedAt: null,
        ...(except ? { id: { not: except } } : {}),
      },
    });
    if (clash)
      throw Problem.validation([{ path: 'name', message: 'A status with this name exists.' }]);
  }

  async create(actor: StaffActor, input: Input): Promise<{ id: string }> {
    this.manage(actor);
    await this.taken(actor, input.name);
    const where = { organizationId: actor.organizationId, deletedAt: null };
    if ((await this.prisma.db.clientStatus.count({ where })) >= MAX)
      throw Problem.validation([{ path: 'name', message: `Keep the list to ${String(MAX)}.` }]);
    const last = await this.prisma.db.clientStatus.findFirst({
      where,
      orderBy: { position: 'desc' },
      select: { position: true },
    });
    return this.prisma.db.$transaction(async (tx) => {
      const row = await tx.clientStatus.create({
        data: {
          organizationId: actor.organizationId,
          name: input.name,
          color: input.color,
          closed: input.closed,
          position: (last?.position ?? -1) + 1,
          createdBy: actor.userId,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'client_status.created',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'client_status',
        entityId: row.id,
        metadata: { name: input.name, color: input.color, closed: input.closed },
      });
      return { id: row.id };
    });
  }

  async update(actor: StaffActor, id: string, input: Input): Promise<void> {
    this.manage(actor);
    const row = await this.find(actor, id);
    await this.taken(actor, input.name, id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.clientStatus.update({
        where: { id },
        data: { name: input.name, color: input.color, closed: input.closed },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'client_status.updated',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'client_status',
        entityId: id,
        diff: {
          name: { from: row.name, to: input.name },
          color: { from: row.color, to: input.color },
          closed: { from: row.closed, to: input.closed },
        },
      });
    });
  }

  async reorder(actor: StaffActor, ids: readonly string[]): Promise<void> {
    this.manage(actor);
    const rows = await this.prisma.db.clientStatus.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null },
      select: { id: true },
    });
    const all = new Set(rows.map((r) => r.id));
    if (
      ids.length !== all.size ||
      new Set(ids).size !== ids.length ||
      !ids.every((i) => all.has(i))
    )
      throw Problem.validation([{ path: 'ids', message: 'Send every status once.' }]);
    await this.prisma.db.$transaction(async (tx) => {
      for (const [position, id] of ids.entries())
        await tx.clientStatus.update({ where: { id }, data: { position } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'client_status.reordered',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'client_status',
        metadata: { ids },
      });
    });
  }

  /** Clients in this status are left without one; the row stays for the audit trail. */
  async remove(actor: StaffActor, id: string): Promise<void> {
    this.manage(actor);
    const row = await this.find(actor, id);
    await this.prisma.db.$transaction(async (tx) => {
      const cleared = await tx.contact.updateMany({
        where: { statusId: id },
        data: { statusId: null, statusChangedAt: new Date() },
      });
      await tx.clientStatus.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'client_status.deleted',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'client_status',
        entityId: id,
        metadata: { name: row.name, clientsCleared: cleared.count },
      });
    });
  }

  private async find(actor: StaffActor, id: string) {
    const row = await this.prisma.db.clientStatus.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!row) throw Problem.notFound();
    return row;
  }
}
