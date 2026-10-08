import { Injectable } from '@nestjs/common';
import { type LabelColor, type LabelInput, type LabelView, scopeFilter } from '@flydesk/shared';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { InboxService } from './inbox.service.js';

/**
 * Chat labels (ADR 0021): a shared list the managers keep tidy, put on chats by anyone who can
 * reply in them, and used to filter the chat list.
 */
@Injectable()
export class LabelsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly inbox: InboxService,
  ) {}

  async list(actor: StaffActor): Promise<LabelView[]> {
    const visible = this.inbox.where(actor, 'conversation.read');
    const rows = await this.prisma.db.label.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null },
      orderBy: { name: 'asc' },
      take: 200,
    });
    const counts = await this.prisma.db.conversationLabel.groupBy({
      by: ['labelId'],
      where: {
        labelId: { in: rows.map((r) => r.id) },
        conversation: { AND: [visible, { status: { in: ['open', 'snoozed'] } }] },
      },
      _count: { _all: true },
    });
    const open = new Map(counts.map((c) => [c.labelId, c._count._all]));
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      color: r.color as LabelColor,
      openChats: open.get(r.id) ?? 0,
    }));
  }

  private manage(actor: StaffActor): void {
    if (!scopeFilter(actor, 'conversation.assign'))
      throw Problem.forbidden('Only managers can change the list of labels.');
  }

  private async taken(actor: StaffActor, name: string, except?: string): Promise<void> {
    const clash = await this.prisma.db.label.count({
      where: {
        organizationId: actor.organizationId,
        name: { equals: name, mode: 'insensitive' },
        deletedAt: null,
        ...(except ? { id: { not: except } } : {}),
      },
    });
    if (clash)
      throw Problem.validation([{ path: 'name', message: 'A label with this name exists.' }]);
  }

  async create(actor: StaffActor, input: LabelInput): Promise<{ id: string }> {
    this.manage(actor);
    await this.taken(actor, input.name);
    return this.prisma.db.$transaction(async (tx) => {
      const row = await tx.label.create({
        data: {
          organizationId: actor.organizationId,
          name: input.name,
          color: input.color,
          createdBy: actor.userId,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'label.created',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'label',
        entityId: row.id,
        metadata: { name: input.name, color: input.color },
      });
      return { id: row.id };
    });
  }

  async update(actor: StaffActor, id: string, input: LabelInput): Promise<void> {
    this.manage(actor);
    const row = await this.find(actor, id);
    await this.taken(actor, input.name, id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.label.update({ where: { id }, data: { name: input.name, color: input.color } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'label.updated',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'label',
        entityId: id,
        diff: {
          name: { from: row.name, to: input.name },
          color: { from: row.color, to: input.color },
        },
      });
    });
  }

  /** Removes the label from every chat; the label row stays for the audit trail. */
  async remove(actor: StaffActor, id: string): Promise<void> {
    this.manage(actor);
    const row = await this.find(actor, id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.conversationLabel.deleteMany({ where: { labelId: id } });
      await tx.label.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'label.deleted',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'label',
        entityId: id,
        metadata: { name: row.name },
      });
    });
  }

  /** Sets a chat's labels to exactly this list. */
  async setForConversation(
    actor: StaffActor,
    conversationId: string,
    labelIds: readonly string[],
  ): Promise<void> {
    const conversation = await this.inbox.load(actor, conversationId);
    if (!this.inbox.allowed(actor, 'conversation.reply', conversation)) throw Problem.forbidden();
    const wanted = [...new Set(labelIds)];
    const labels = await this.prisma.db.label.findMany({
      where: { id: { in: wanted }, organizationId: actor.organizationId, deletedAt: null },
      select: { id: true },
    });
    if (labels.length !== wanted.length)
      throw Problem.validation([{ path: 'labelIds', message: 'Choose labels from the list.' }]);
    const current = conversation.labels.map((l) => l.labelId);
    const add = wanted.filter((x) => !current.includes(x));
    const drop = current.filter((x) => !wanted.includes(x));
    if (!add.length && !drop.length) return;
    await this.prisma.db.$transaction(async (tx) => {
      if (drop.length)
        await tx.conversationLabel.deleteMany({
          where: { conversationId: conversation.id, labelId: { in: drop } },
        });
      if (add.length)
        await tx.conversationLabel.createMany({
          data: add.map((labelId) => ({
            conversationId: conversation.id,
            labelId,
            createdBy: actor.userId,
          })),
          skipDuplicates: true,
        });
      await tx.conversation.update({
        where: { id: conversation.id },
        data: { version: { increment: 1 } },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'conversation.labels_changed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'conversation',
        entityId: conversation.id,
        diff: { labelIds: { from: current, to: wanted } },
      });
    });
  }

  private async find(actor: StaffActor, id: string) {
    const row = await this.prisma.db.label.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!row) throw Problem.notFound();
    return row;
  }
}
