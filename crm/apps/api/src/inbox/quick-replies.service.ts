import { Injectable } from '@nestjs/common';
import { type QuickReplyInput, type QuickReplyView, scopeFilter } from '@flydesk/shared';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { visibleUsers } from '../users/founder-privacy.js';

/**
 * Saved answers for chats. Everyone who can reply uses them; people who can assign chats
 * (managers, Owners, the Founder) keep the shared list tidy.
 */
@Injectable()
export class QuickRepliesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(actor: StaffActor): Promise<QuickReplyView[]> {
    if (!scopeFilter(actor, 'conversation.reply')) throw Problem.forbidden();
    const rows = await this.prisma.db.quickReply.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null },
      orderBy: { shortcut: 'asc' },
      take: 500,
    });
    const ids = [...new Set(rows.map((r) => r.createdBy).filter((x): x is string => Boolean(x)))];
    const users = ids.length
      ? await this.prisma.db.user.findMany({
          where: { id: { in: ids }, ...visibleUsers(actor) },
          select: { id: true, displayName: true },
        })
      : [];
    const names = new Map(users.map((u) => [u.id, u.displayName]));
    return rows.map((r) => {
      const name = r.createdBy ? names.get(r.createdBy) : undefined;
      return {
        id: r.id,
        shortcut: r.shortcut,
        body: r.body,
        updatedAt: r.updatedAt.toISOString(),
        createdBy: r.createdBy && name !== undefined ? { id: r.createdBy, name } : null,
      };
    });
  }

  private manage(actor: StaffActor): void {
    if (!scopeFilter(actor, 'conversation.assign'))
      throw Problem.forbidden('Only managers can change quick replies.');
  }

  private async taken(actor: StaffActor, shortcut: string, except?: string): Promise<void> {
    const clash = await this.prisma.db.quickReply.count({
      where: {
        organizationId: actor.organizationId,
        shortcut,
        deletedAt: null,
        ...(except ? { id: { not: except } } : {}),
      },
    });
    if (clash)
      throw Problem.validation([{ path: 'shortcut', message: 'This shortcut is already used.' }]);
  }

  async create(actor: StaffActor, input: QuickReplyInput): Promise<{ id: string }> {
    this.manage(actor);
    await this.taken(actor, input.shortcut);
    return this.prisma.db.$transaction(async (tx) => {
      const row = await tx.quickReply.create({
        data: {
          organizationId: actor.organizationId,
          shortcut: input.shortcut,
          body: input.body,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'quick_reply.created',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'quick_reply',
        entityId: row.id,
        metadata: { shortcut: input.shortcut },
      });
      return { id: row.id };
    });
  }

  async update(actor: StaffActor, id: string, input: QuickReplyInput): Promise<void> {
    this.manage(actor);
    const row = await this.prisma.db.quickReply.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!row) throw Problem.notFound();
    await this.taken(actor, input.shortcut, id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.quickReply.update({
        where: { id },
        data: { shortcut: input.shortcut, body: input.body, updatedBy: actor.userId },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'quick_reply.updated',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'quick_reply',
        entityId: id,
        diff: {
          ...(row.shortcut !== input.shortcut
            ? { shortcut: { from: row.shortcut, to: input.shortcut } }
            : {}),
          ...(row.body !== input.body ? { body: { from: row.body, to: input.body } } : {}),
        },
      });
    });
  }

  async remove(actor: StaffActor, id: string): Promise<void> {
    this.manage(actor);
    const row = await this.prisma.db.quickReply.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!row) throw Problem.notFound();
    await this.prisma.db.$transaction(async (tx) => {
      await tx.quickReply.update({
        where: { id },
        data: { deletedAt: new Date(), updatedBy: actor.userId },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'quick_reply.deleted',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'quick_reply',
        entityId: id,
        metadata: { shortcut: row.shortcut },
      });
    });
  }
}
