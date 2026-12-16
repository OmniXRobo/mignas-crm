import { Injectable } from '@nestjs/common';
import {
  type ClientBoard,
  type clientBoardQuerySchema,
  type ClientCard,
  type ClientFieldView,
  type clientFieldInputSchema,
  type DealSide,
  type LabelColor,
  scopeFilter,
  toStage,
} from '@flydesk/shared';
import type { Prisma } from '@flydesk/db';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ClientStatusesService } from './client-statuses.service.js';
import { fieldValues, toFieldView } from './client-fields.js';
import { InboxService } from './inbox.service.js';

type Input = z.output<typeof clientFieldInputSchema>;
type BoardQuery = z.output<typeof clientBoardQuerySchema>;
const MAX = 30;
/** The board shows at most this many clients; a search narrows it. */
const BOARD_LIMIT = 500;

/**
 * The business's own client details (ADR 0044): managers keep the list of fields, anyone who can
 * reply in a client's chat fills them in (InboxService.updateContact), and the client board shows
 * every client the viewer may see as a card coloured by status.
 */
@Injectable()
export class ClientFieldsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly inbox: InboxService,
    private readonly statuses: ClientStatusesService,
  ) {}

  async list(actor: StaffActor): Promise<ClientFieldView[]> {
    if (!scopeFilter(actor, 'conversation.read')) throw Problem.forbidden();
    const rows = await this.prisma.db.clientField.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      take: MAX,
    });
    return rows.map(toFieldView);
  }

  private manage(actor: StaffActor): void {
    if (!scopeFilter(actor, 'conversation.assign'))
      throw Problem.forbidden('Only managers can change the client details list.');
  }

  private async taken(actor: StaffActor, label: string, except?: string): Promise<void> {
    const clash = await this.prisma.db.clientField.count({
      where: {
        organizationId: actor.organizationId,
        label: { equals: label, mode: 'insensitive' },
        deletedAt: null,
        ...(except ? { id: { not: except } } : {}),
      },
    });
    if (clash)
      throw Problem.validation([{ path: 'label', message: 'A detail with this name exists.' }]);
  }

  async create(actor: StaffActor, input: Input): Promise<{ id: string }> {
    this.manage(actor);
    await this.taken(actor, input.label);
    const where = { organizationId: actor.organizationId, deletedAt: null };
    if ((await this.prisma.db.clientField.count({ where })) >= MAX)
      throw Problem.validation([{ path: 'label', message: `Keep the list to ${String(MAX)}.` }]);
    const last = await this.prisma.db.clientField.findFirst({
      where,
      orderBy: { position: 'desc' },
      select: { position: true },
    });
    const options = input.kind === 'choice' ? input.options : [];
    return this.prisma.db.$transaction(async (tx) => {
      const row = await tx.clientField.create({
        data: {
          organizationId: actor.organizationId,
          label: input.label,
          kind: input.kind,
          options,
          onCard: input.onCard,
          position: (last?.position ?? -1) + 1,
          createdBy: actor.userId,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'client_field.created',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'client_field',
        entityId: row.id,
        metadata: { label: input.label, kind: input.kind, options, onCard: input.onCard },
      });
      return { id: row.id };
    });
  }

  /** Changing the kind or the choices keeps what clients already have; only new entries check. */
  async update(actor: StaffActor, id: string, input: Input): Promise<void> {
    this.manage(actor);
    const row = await this.find(actor, id);
    await this.taken(actor, input.label, id);
    const options = input.kind === 'choice' ? input.options : [];
    await this.prisma.db.$transaction(async (tx) => {
      await tx.clientField.update({
        where: { id },
        data: { label: input.label, kind: input.kind, options, onCard: input.onCard },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'client_field.updated',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'client_field',
        entityId: id,
        diff: {
          label: { from: row.label, to: input.label },
          kind: { from: row.kind, to: input.kind },
          options: { from: row.options, to: options },
          onCard: { from: row.onCard, to: input.onCard },
        },
      });
    });
  }

  async reorder(actor: StaffActor, ids: readonly string[]): Promise<void> {
    this.manage(actor);
    const rows = await this.prisma.db.clientField.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null },
      select: { id: true },
    });
    const all = new Set(rows.map((r) => r.id));
    if (
      ids.length !== all.size ||
      new Set(ids).size !== ids.length ||
      !ids.every((i) => all.has(i))
    )
      throw Problem.validation([{ path: 'ids', message: 'Send every detail once.' }]);
    await this.prisma.db.$transaction(async (tx) => {
      for (const [position, id] of ids.entries())
        await tx.clientField.update({ where: { id }, data: { position } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'client_field.reordered',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'client_field',
        metadata: { ids },
      });
    });
  }

  /** Hidden from now on; clients' values stay in their record and the audit trail. */
  async remove(actor: StaffActor, id: string): Promise<void> {
    this.manage(actor);
    const row = await this.find(actor, id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.clientField.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'client_field.deleted',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'client_field',
        entityId: id,
        metadata: { label: row.label },
      });
    });
  }

  private async find(actor: StaffActor, id: string) {
    const row = await this.prisma.db.clientField.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!row) throw Problem.notFound();
    return row;
  }

  // ───────────── Board ─────────────

  /** One card per client, from their latest chat the viewer may see. */
  async board(actor: StaffActor, q: BoardQuery): Promise<ClientBoard> {
    const and: Prisma.ConversationWhereInput[] = [this.inbox.where(actor, 'conversation.read')];
    if (q.assigneeId === 'none') and.push({ assigneeId: null });
    else if (q.assigneeId) and.push({ assigneeId: q.assigneeId });
    if (q.closed === 'false')
      and.push({ contact: { OR: [{ statusId: null }, { status: { closed: false } }] } });
    if (q.search) {
      const digits = q.search.replace(/[^\d]/g, '');
      and.push({
        contact: {
          OR: [
            { displayName: { contains: q.search, mode: 'insensitive' } },
            ...(digits.length >= 4
              ? [{ identities: { some: { phoneE164: { contains: digits } } } }]
              : []),
          ],
        },
      });
    }
    const [statuses, fields, rows] = await Promise.all([
      this.statuses.list(actor),
      this.list(actor),
      this.prisma.db.conversation.findMany({
        where: { AND: and, contact: { deletedAt: null, mergedIntoId: null } },
        distinct: ['contactId'],
        orderBy: [{ contactId: 'asc' }, { lastMessageAt: { sort: 'desc', nulls: 'last' } }],
        take: BOARD_LIMIT + 1,
        select: {
          id: true,
          assigneeId: true,
          lastMessageAt: true,
          contact: {
            select: {
              id: true,
              displayName: true,
              fields: true,
              statusChangedAt: true,
              dealSide: true,
              dealValueMinor: true,
              dealCurrency: true,
              commissionMinor: true,
              status: {
                select: {
                  id: true,
                  name: true,
                  color: true,
                  closed: true,
                  stage: true,
                  deletedAt: true,
                },
              },
              identities: { where: { channel: 'whatsapp' }, select: { phoneE164: true }, take: 1 },
            },
          },
        },
      }),
    ]);
    const [names, base] = await Promise.all([
      this.inbox.names(
        actor,
        rows.map((r) => r.assigneeId),
      ),
      this.inbox.baseCurrency(actor),
    ]);
    const cards: ClientCard[] = rows.slice(0, BOARD_LIMIT).map((r) => {
      const st = r.contact.status && !r.contact.status.deletedAt ? r.contact.status : null;
      const name = r.assigneeId ? names.get(r.assigneeId) : undefined;
      return {
        conversationId: r.id,
        contactId: r.contact.id,
        name: r.contact.displayName,
        phone: r.contact.identities[0]?.phoneE164 ?? null,
        status: st
          ? {
              id: st.id,
              name: st.name,
              color: st.color as LabelColor,
              closed: st.closed,
              stage: toStage(st.stage),
            }
          : null,
        statusChangedAt: r.contact.statusChangedAt?.toISOString() ?? null,
        deal:
          r.contact.dealSide !== null ||
          r.contact.dealValueMinor !== null ||
          r.contact.commissionMinor !== null
            ? {
                side: (r.contact.dealSide as DealSide | null) ?? null,
                valueMinor:
                  r.contact.dealValueMinor === null ? null : Number(r.contact.dealValueMinor),
                currency: r.contact.dealCurrency ?? base,
                commissionMinor:
                  r.contact.commissionMinor === null ? null : Number(r.contact.commissionMinor),
              }
            : null,
        consultant: r.assigneeId && name !== undefined ? { id: r.assigneeId, name } : null,
        heldByManagement: r.assigneeId !== null && name === undefined,
        fields: fieldValues(r.contact.fields),
        lastMessageAt: r.lastMessageAt?.toISOString() ?? null,
      };
    });
    cards.sort(
      (a, b) =>
        (b.statusChangedAt ?? b.lastMessageAt ?? '').localeCompare(
          a.statusChangedAt ?? a.lastMessageAt ?? '',
        ) || a.name.localeCompare(b.name),
    );
    return { statuses, fields, cards, truncated: rows.length > BOARD_LIMIT };
  }
}
