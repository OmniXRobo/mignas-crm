import { Injectable } from '@nestjs/common';
import { type Prisma, recordAssignment } from '@flydesk/db';
import { LEAD_INTAKE_DETAILS_CONTEXT } from '@flydesk/inbox';
import {
  type ColleagueOption,
  type LeadTransferEventView,
  type MyLeadView,
  myLeadQuerySchema,
  type NoticeList,
  scopeFilter,
  type TaskCounts,
  taskInputSchema,
  taskQuerySchema,
  taskUpdateSchema,
  type TaskView,
  type TransferInput,
  type TransferResult,
  zonedParts,
  zonedTimeToUtc,
} from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { InboxService } from '../inbox/inbox.service.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FOUNDER_LEVEL } from '../users/founder-privacy.js';

type Tx = Prisma.TransactionClient;

const PAGE = 50;

/**
 * The consultant workspace (ADR 0062): handing a chat or lead to a colleague, My Leads,
 * follow-ups and tasks, and the bell. Every check is made here, whatever the screen shows.
 */
@Injectable()
export class WorkspaceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly inbox: InboxService,
  ) {}

  // ───────────── Colleagues ─────────────

  /**
   * Active colleagues who work chats (their role can read conversations). Never the hidden
   * Founder (ADR 0015) and never yourself.
   */
  async colleagues(actor: StaffActor): Promise<ColleagueOption[]> {
    if (!scopeFilter(actor, 'conversation.transfer')) throw Problem.forbidden();
    const users = await this.prisma.db.user.findMany({
      where: this.colleagueWhere(actor),
      select: { id: true, displayName: true, department: { select: { name: true } } },
      orderBy: { displayName: 'asc' },
      take: 500,
    });
    return users.map((u) => ({
      id: u.id,
      name: u.displayName,
      department: u.department?.name ?? null,
    }));
  }

  private colleagueWhere(actor: StaffActor): Prisma.UserWhereInput {
    return {
      organizationId: actor.organizationId,
      status: 'active',
      deletedAt: null,
      id: { not: actor.userId },
      roles: {
        none: { role: { level: FOUNDER_LEVEL } },
        some: { role: { permissions: { some: { permissionKey: 'conversation.read' } } } },
      },
    };
  }

  private async colleague(actor: StaffActor, id: string): Promise<{ id: string; name: string }> {
    const u = await this.prisma.db.user.findFirst({
      where: { AND: [{ id }, this.colleagueWhere(actor)] },
      select: { id: true, displayName: true },
    });
    if (!u)
      throw Problem.validation([{ path: 'toUserId', message: 'Choose an active colleague.' }]);
    return { id: u.id, name: u.displayName };
  }

  private actorName(actor: StaffActor): Promise<string> {
    return this.prisma.db.user
      .findUnique({ where: { id: actor.userId }, select: { displayName: true } })
      .then((u) => u?.displayName ?? 'A colleague');
  }

  // ───────────── Assign to Colleague: chats ─────────────

  /**
   * Hands a chat to a colleague. A consultant may hand only chats they hold; managers any chat
   * in their scope. A chat on a consultant's own WhatsApp Business number stays on that number
   * with its owner (ADR 0034): the colleague gets the same customer on the main business number.
   */
  async transferChat(actor: StaffActor, id: string, input: TransferInput): Promise<TransferResult> {
    const f = scopeFilter(actor, 'conversation.transfer');
    if (!f) throw Problem.forbidden();
    const row = await this.inbox.load(actor, id);
    if (
      f.kind === 'own'
        ? row.assigneeId !== actor.userId
        : !this.inbox.allowed(actor, 'conversation.transfer', row)
    )
      throw Problem.forbidden('Only chats you hold can be handed over.');
    const to = await this.colleague(actor, input.toUserId);
    const main = row.channelAccount.onBusinessApp ? await this.inbox.mainChannel(row) : null;
    if (row.channelAccount.onBusinessApp && !main)
      throw Problem.notConfigured(
        'No main WhatsApp number is connected, so this customer cannot be handed over.',
      );
    const fromName = await this.actorName(actor);
    const conversationId = await this.prisma.db.$transaction(async (tx) => {
      let target: { id: string; assigneeId: string | null; contactId: string } = row;
      if (main) {
        const existing = await tx.conversation.findUnique({
          where: {
            channelAccountId_contactId: { channelAccountId: main.id, contactId: row.contactId },
          },
          select: { id: true, assigneeId: true, contactId: true },
        });
        target =
          existing ??
          (await tx.conversation.create({
            data: {
              organizationId: row.organizationId,
              branchId: row.branchId,
              channelAccountId: main.id,
              contactId: row.contactId,
              departmentId: main.departmentId ?? row.departmentId,
            },
            select: { id: true, assigneeId: true, contactId: true },
          }));
      }
      if (target.assigneeId === to.id) throw Problem.conflict(`${to.name} already has this chat.`);
      await tx.conversation.update({
        where: { id: target.id },
        data: { assigneeId: to.id, status: 'open', version: { increment: 1 } },
      });
      await recordAssignment(tx, {
        organizationId: actor.organizationId,
        conversationId: target.id,
        from: target.assigneeId,
        to: to.id,
        by: actor.userId,
        method: 'transfer',
      });
      await tx.conversationNote.create({
        data: {
          organizationId: actor.organizationId,
          conversationId: target.id,
          authorId: actor.userId,
          body: input.note ? `Handed to ${to.name}: ${input.note}` : `Handed to ${to.name}.`,
        },
      });
      // The customer follows the chat unless it stays on a consultant's own number.
      if (!main)
        await tx.contact.updateMany({
          where: { id: row.contactId, OR: [{ ownerId: null }, { ownerId: target.assigneeId }] },
          data: { ownerId: to.id },
        });
      await tx.leadIntake.updateMany({
        where: { conversationId: target.id, assigneeId: target.assigneeId },
        data: { assigneeId: to.id, assignedAt: new Date(), method: 'transfer' },
      });
      await this.notify(tx, actor, {
        userId: to.id,
        kind: 'chat_transferred',
        title: `${fromName} handed you a chat`,
        body: input.note || `With ${row.contact.displayName}`,
        url: `/inbox?c=${target.id}`,
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'conversation.transferred',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'conversation',
        entityId: target.id,
        diff: { assigneeId: { from: target.assigneeId, to: to.id } },
        metadata: {
          fromConversationId: row.id,
          onConsultantNumber: Boolean(main),
          note: Boolean(input.note),
        },
      });
      return target.id;
    });
    return { conversationId, toUser: to };
  }

  // ───────────── My Leads ─────────────

  private leadScope(actor: StaffActor): Prisma.LeadIntakeWhereInput {
    const f = scopeFilter(actor, 'conversation.read');
    if (!f) throw Problem.forbidden();
    // My Leads is the person's own list, whatever else they may see on the lead dashboard.
    return { organizationId: actor.organizationId, assigneeId: actor.userId };
  }

  private details(enc: Uint8Array | null): Record<string, unknown> {
    if (!enc) return {};
    try {
      const v: unknown = JSON.parse(this.crypto.decrypt(enc, LEAD_INTAKE_DETAILS_CONTEXT));
      return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  async myLeads(
    actor: StaffActor,
    q: z.output<typeof myLeadQuerySchema>,
  ): Promise<{ rows: MyLeadView[]; more: boolean }> {
    const where: Prisma.LeadIntakeWhereInput = {
      ...this.leadScope(actor),
      status: { not: 'duplicate' },
      ...(q.filter === 'waiting' ? { firstResponseAt: null } : {}),
      ...(q.filter === 'answered' ? { firstResponseAt: { not: null } } : {}),
    };
    const rows = await this.prisma.db.leadIntake.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (q.page - 1) * PAGE,
      // Searching reads the encrypted details, so it looks through more rows.
      take: q.q ? 1000 : PAGE + 1,
    });
    const contactIds = [...new Set(rows.flatMap((r) => (r.contactId ? [r.contactId] : [])))];
    const [contacts, follow] = await Promise.all([
      contactIds.length
        ? this.prisma.db.contact.findMany({
            where: { id: { in: contactIds } },
            select: {
              id: true,
              displayName: true,
              status: { select: { id: true, name: true, color: true, closed: true } },
              identities: { select: { phoneE164: true, waId: true }, take: 3 },
            },
          })
        : [],
      contactIds.length
        ? this.prisma.db.staffTask.groupBy({
            by: ['contactId'],
            where: { contactId: { in: contactIds }, status: 'open', deletedAt: null },
            _count: { _all: true },
          })
        : [],
    ]);
    const cm = new Map(contacts.map((c) => [c.id, c]));
    const fm = new Map(follow.map((f) => [f.contactId, f._count._all]));
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    let views: MyLeadView[] = rows.map((r) => {
      const d = this.details(r.detailsEnc);
      const facts = (r.facts ?? {}) as Record<string, unknown>;
      const c = r.contactId ? cm.get(r.contactId) : undefined;
      const idPhone = c?.identities.find((i) => i.phoneE164 ?? i.waId);
      return {
        id: r.id,
        source: r.source,
        name: c?.displayName ?? str(d.name) ?? str(d.fullName) ?? str(d.full_name),
        phone:
          str(d.phone) ??
          str(d.phone_number) ??
          (idPhone ? (idPhone.phoneE164 ?? (idPhone.waId ? `+${idPhone.waId}` : null)) : null),
        email: str(d.email),
        message: str(d.message),
        campaignName: str(facts.campaignName) ?? str(facts.utmCampaign),
        adName: str(facts.adName) ?? str(facts.referralHeadline),
        priority: r.priority,
        receivedAt: r.createdAt.toISOString(),
        assignedAt: r.assignedAt?.toISOString() ?? null,
        firstResponseAt: r.firstResponseAt?.toISOString() ?? null,
        conversationId: r.conversationId,
        contactId: r.contactId,
        clientStatus: c?.status
          ? { id: c.status.id, name: c.status.name, color: c.status.color }
          : null,
        openFollowUps: r.contactId ? (fm.get(r.contactId) ?? 0) : 0,
      };
    });
    // "Open": not yet closed with a closing client status (won or lost).
    if (q.filter === 'open')
      views = views.filter((v) => {
        const c = v.contactId ? cm.get(v.contactId) : undefined;
        return !c?.status?.closed;
      });
    if (q.q) {
      const needle = q.q.toLowerCase();
      const digits = q.q.replace(/\D/g, '');
      views = views.filter(
        (v) =>
          [v.name, v.email, v.campaignName, v.adName, v.message].some((x) =>
            x?.toLowerCase().includes(needle),
          ) || Boolean(digits.length >= 4 && v.phone?.replace(/\D/g, '').includes(digits)),
      );
      return { rows: views.slice(0, PAGE), more: views.length > PAGE };
    }
    return { rows: views.slice(0, PAGE), more: rows.length > PAGE };
  }

  async leadHistory(actor: StaffActor, id: string): Promise<LeadTransferEventView[]> {
    const lead = await this.prisma.db.leadIntake.findFirst({
      where: { ...this.leadScope(actor), id },
      select: { id: true },
    });
    if (!lead) throw Problem.notFound();
    const events = await this.prisma.db.leadAssignmentEvent.findMany({
      where: { intakeId: lead.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const ids = [...new Set(events.flatMap((e) => [e.fromUserId, e.toUserId, e.byUserId]))].filter(
      (x): x is string => Boolean(x),
    );
    const users = ids.length
      ? await this.prisma.db.user.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            displayName: true,
            roles: { select: { role: { select: { level: true } } } },
          },
        })
      : [];
    // The Founder's name is never shown (ADR 0015).
    const names = new Map(
      users.map((u) => [
        u.id,
        u.roles.some((r) => r.role.level === FOUNDER_LEVEL) && actor.level !== FOUNDER_LEVEL
          ? 'Management'
          : u.displayName,
      ]),
    );
    const n = (x: string | null) => (x ? (names.get(x) ?? null) : null);
    return events.map((e) => ({
      id: e.id,
      from: n(e.fromUserId),
      to: n(e.toUserId),
      by: e.byUserId ? n(e.byUserId) : null,
      method: e.method,
      reason: e.reason,
      at: e.createdAt.toISOString(),
    }));
  }

  /** Hands a lead (and its chat, when the consultant holds it) to a colleague, with a note. */
  async transferLead(actor: StaffActor, id: string, input: TransferInput): Promise<TransferResult> {
    const f = scopeFilter(actor, 'conversation.transfer');
    if (!f) throw Problem.forbidden();
    const lead = await this.prisma.db.leadIntake.findFirst({
      where: {
        id,
        organizationId: actor.organizationId,
        ...(f.kind === 'own' ? { assigneeId: actor.userId } : {}),
        ...(f.kind === 'department' ? { departmentId: { in: [...f.departmentIds] } } : {}),
      },
    });
    if (!lead) throw Problem.notFound();
    const to = await this.colleague(actor, input.toUserId);
    if (lead.assigneeId === to.id) throw Problem.conflict(`${to.name} already has this lead.`);
    const fromName = await this.actorName(actor);
    const conversationId = await this.prisma.db.$transaction(async (tx) => {
      const now = new Date();
      await tx.leadIntake.update({
        where: { id: lead.id },
        data: {
          status: 'assigned',
          assigneeId: to.id,
          assignedAt: now,
          method: 'transfer',
          stage: 'manual',
          reason: input.note || null,
          pastAssigneeIds: [...new Set([...lead.pastAssigneeIds, to.id])],
        },
      });
      await tx.leadAssignmentEvent.create({
        data: {
          organizationId: actor.organizationId,
          intakeId: lead.id,
          conversationId: lead.conversationId,
          fromUserId: lead.assigneeId,
          toUserId: to.id,
          byUserId: actor.userId,
          method: 'transfer',
          reason: input.note || null,
        },
      });
      let chatId: string | null = null;
      if (lead.conversationId) {
        const conv = await tx.conversation.findUnique({
          where: { id: lead.conversationId },
          select: {
            id: true,
            assigneeId: true,
            channelAccount: { select: { onBusinessApp: true } },
          },
        });
        // The chat moves with the lead when it was the lead's holder's (never a phone-app chat).
        if (
          conv &&
          !conv.channelAccount.onBusinessApp &&
          (conv.assigneeId === lead.assigneeId || conv.assigneeId === null || f.kind !== 'own')
        ) {
          await tx.conversation.update({
            where: { id: conv.id },
            data: { assigneeId: to.id, version: { increment: 1 } },
          });
          await recordAssignment(tx, {
            organizationId: actor.organizationId,
            conversationId: conv.id,
            from: conv.assigneeId,
            to: to.id,
            by: actor.userId,
            method: 'transfer',
          });
          await tx.conversationNote.create({
            data: {
              organizationId: actor.organizationId,
              conversationId: conv.id,
              authorId: actor.userId,
              body: input.note ? `Handed to ${to.name}: ${input.note}` : `Handed to ${to.name}.`,
            },
          });
          chatId = conv.id;
        }
      }
      if (lead.contactId)
        await tx.contact.updateMany({
          where: { id: lead.contactId, OR: [{ ownerId: null }, { ownerId: lead.assigneeId }] },
          data: { ownerId: to.id },
        });
      await this.notify(tx, actor, {
        userId: to.id,
        kind: 'lead_transferred',
        title: `${fromName} handed you a lead`,
        body: input.note,
        url: chatId ? `/inbox?c=${chatId}` : '/leads',
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'lead.transferred',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'lead_intake',
        entityId: lead.id,
        diff: { assigneeId: { from: lead.assigneeId, to: to.id } },
        metadata: { conversationMoved: Boolean(chatId), note: Boolean(input.note) },
      });
      return chatId;
    });
    return { conversationId, toUser: to };
  }

  // ───────────── Follow-ups and tasks ─────────────

  private taskScope(
    actor: StaffActor,
    key: 'task.read' | 'task.manage',
  ): Prisma.StaffTaskWhereInput {
    const f = scopeFilter(actor, key);
    if (!f) throw Problem.forbidden();
    const base = { organizationId: actor.organizationId, deletedAt: null };
    if (f.kind === 'all') return base;
    if (f.kind === 'branch') return { ...base, branchId: f.branchId };
    if (f.kind === 'department')
      return {
        ...base,
        OR: [{ assigneeId: actor.userId }, { departmentId: { in: [...f.departmentIds] } }],
      };
    return { ...base, assigneeId: actor.userId };
  }

  /** Today in the business's time zone (Dubai), for Today and Overdue. */
  private dayBounds(now = new Date()): { start: Date; end: Date } {
    const zone = 'Asia/Dubai';
    const p = zonedParts(now, zone);
    const start = zonedTimeToUtc(p.year, p.month, p.day, 0, 0, zone);
    const next = new Date(Date.UTC(p.year, p.month - 1, p.day) + 86_400_000);
    const end = zonedTimeToUtc(
      next.getUTCFullYear(),
      next.getUTCMonth() + 1,
      next.getUTCDate(),
      0,
      0,
      zone,
    );
    return { start, end };
  }

  async tasks(
    actor: StaffActor,
    q: z.output<typeof taskQuerySchema>,
  ): Promise<{ rows: TaskView[]; more: boolean }> {
    const scope = this.taskScope(actor, 'task.read');
    const now = new Date();
    const day = this.dayBounds(now);
    const when: Prisma.StaffTaskWhereInput =
      q.view === 'done'
        ? { status: { in: ['done', 'cancelled'] } }
        : q.view === 'overdue'
          ? { status: 'open', dueAt: { lt: now } }
          : q.view === 'today'
            ? { status: 'open', dueAt: { gte: day.start, lt: day.end } }
            : q.view === 'upcoming'
              ? { status: 'open', dueAt: { gte: day.end } }
              : { status: 'open' };
    const rows = await this.prisma.db.staffTask.findMany({
      where: {
        AND: [
          scope,
          when,
          q.kind ? { kind: q.kind } : {},
          q.assigneeId ? { assigneeId: q.assigneeId } : {},
          q.conversationId ? { conversationId: q.conversationId } : {},
        ],
      },
      orderBy:
        q.view === 'done'
          ? [{ completedAt: 'desc' }, { updatedAt: 'desc' }]
          : [{ dueAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
      skip: (q.page - 1) * PAGE,
      take: PAGE + 1,
    });
    return { rows: await this.taskViews(actor, rows.slice(0, PAGE)), more: rows.length > PAGE };
  }

  async taskCounts(actor: StaffActor): Promise<TaskCounts> {
    const scope = { ...this.taskScope(actor, 'task.read'), assigneeId: actor.userId };
    const now = new Date();
    const day = this.dayBounds(now);
    const [overdue, today, open] = await Promise.all([
      this.prisma.db.staffTask.count({ where: { ...scope, status: 'open', dueAt: { lt: now } } }),
      this.prisma.db.staffTask.count({
        where: { ...scope, status: 'open', dueAt: { gte: now, lt: day.end } },
      }),
      this.prisma.db.staffTask.count({ where: { ...scope, status: 'open' } }),
    ]);
    return { overdue, today, open };
  }

  private async taskViews(
    actor: StaffActor,
    rows: Prisma.StaffTaskGetPayload<object>[],
  ): Promise<TaskView[]> {
    const userIds = [...new Set(rows.map((r) => r.assigneeId))];
    const contactIds = [...new Set(rows.flatMap((r) => (r.contactId ? [r.contactId] : [])))];
    const [users, contacts] = await Promise.all([
      userIds.length
        ? this.prisma.db.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, displayName: true },
          })
        : [],
      contactIds.length
        ? this.prisma.db.contact.findMany({
            where: { id: { in: contactIds } },
            select: { id: true, displayName: true },
          })
        : [],
    ]);
    const un = new Map(users.map((u) => [u.id, u.displayName]));
    const cn = new Map(contacts.map((c) => [c.id, c.displayName]));
    const manage = scopeFilter(actor, 'task.manage');
    const now = Date.now();
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as TaskView['kind'],
      title: r.title,
      notes: r.notes,
      dueAt: r.dueAt?.toISOString() ?? null,
      status: r.status as TaskView['status'],
      priority: r.priority as TaskView['priority'],
      overdue: r.status === 'open' && Boolean(r.dueAt && r.dueAt.getTime() < now),
      assignee: { id: r.assigneeId, name: un.get(r.assigneeId) ?? '' },
      contact: r.contactId ? { id: r.contactId, name: cn.get(r.contactId) ?? '' } : null,
      conversationId: r.conversationId,
      leadIntakeId: r.leadIntakeId,
      completedAt: r.completedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
      version: r.version,
      can: {
        edit: Boolean(manage && (manage.kind !== 'own' || r.assigneeId === actor.userId)),
      },
    }));
  }

  /** The person a task may be for: yourself, or (managers) a colleague in your scope. */
  private async taskAssignee(
    actor: StaffActor,
    assigneeId: string | null,
  ): Promise<{ id: string; departmentId: string | null }> {
    const id = assigneeId ?? actor.userId;
    const f = scopeFilter(actor, 'task.manage');
    if (!f) throw Problem.forbidden();
    if (id !== actor.userId && f.kind === 'own')
      throw Problem.forbidden('You can only add follow-ups and tasks for yourself.');
    const u = await this.prisma.db.user.findFirst({
      where:
        id === actor.userId
          ? { id, organizationId: actor.organizationId }
          : { AND: [{ id }, this.colleagueWhere(actor)] },
      select: { id: true, departmentId: true },
    });
    if (!u)
      throw Problem.validation([{ path: 'assigneeId', message: 'Choose an active colleague.' }]);
    if (
      id !== actor.userId &&
      f.kind === 'department' &&
      !(u.departmentId && f.departmentIds.includes(u.departmentId))
    )
      throw Problem.forbidden('Choose someone in your department.');
    return u;
  }

  async createTask(actor: StaffActor, input: z.output<typeof taskInputSchema>): Promise<TaskView> {
    const who = await this.taskAssignee(actor, input.assigneeId);
    let contactId: string | null = null;
    let conversationId: string | null = null;
    if (input.conversationId) {
      // Only a chat the person may see (the inbox's own rule).
      const row = await this.inbox.load(actor, input.conversationId);
      conversationId = row.id;
      contactId = row.contactId;
    }
    let leadIntakeId: string | null = null;
    if (input.leadIntakeId) {
      const f = scopeFilter(actor, 'lead.read');
      const lead = await this.prisma.db.leadIntake.findFirst({
        where: {
          id: input.leadIntakeId,
          organizationId: actor.organizationId,
          ...(f?.kind === 'all' ? {} : { assigneeId: actor.userId }),
        },
        select: { id: true, contactId: true, conversationId: true },
      });
      if (!lead) throw Problem.notFound();
      leadIntakeId = lead.id;
      contactId ??= lead.contactId;
      conversationId ??= lead.conversationId;
    }
    const row = await this.prisma.db.$transaction(async (tx) => {
      const t = await tx.staffTask.create({
        data: {
          organizationId: actor.organizationId,
          branchId: actor.branchId,
          kind: input.kind,
          title: input.title,
          notes: input.notes,
          dueAt: input.dueAt ? new Date(input.dueAt) : null,
          priority: input.priority,
          assigneeId: who.id,
          departmentId: who.departmentId,
          contactId,
          conversationId,
          leadIntakeId,
          createdBy: actor.userId,
        },
      });
      if (who.id !== actor.userId)
        await this.notify(tx, actor, {
          userId: who.id,
          kind: 'task_assigned',
          title: `${await this.actorName(actor)} gave you a ${input.kind === 'follow_up' ? 'follow-up' : 'task'}`,
          body: input.title,
          url: input.kind === 'follow_up' ? '/follow-ups' : '/tasks',
        });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'task.created',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'staff_task',
        entityId: t.id,
        metadata: { kind: input.kind, assigneeId: who.id, conversationId, leadIntakeId },
      });
      return t;
    });
    const [v] = await this.taskViews(actor, [row]);
    if (!v) throw Problem.notFound();
    return v;
  }

  async updateTask(
    actor: StaffActor,
    id: string,
    input: z.output<typeof taskUpdateSchema>,
  ): Promise<TaskView> {
    const t = await this.prisma.db.staffTask.findFirst({
      where: { AND: [{ id }, this.taskScope(actor, 'task.manage')] },
    });
    if (!t) throw Problem.notFound();
    if (t.version !== input.version)
      throw Problem.conflict('Someone changed this meanwhile. Open it again.');
    const who =
      input.assigneeId !== undefined && input.assigneeId !== t.assigneeId
        ? await this.taskAssignee(actor, input.assigneeId)
        : null;
    const closing = input.status && input.status !== 'open' && t.status === 'open';
    const row = await this.prisma.db.$transaction(async (tx) => {
      const updated = await tx.staffTask.updateMany({
        where: { id: t.id, version: t.version },
        data: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(input.dueAt !== undefined
            ? { dueAt: input.dueAt ? new Date(input.dueAt) : null, remindedAt: null }
            : {}),
          ...(who ? { assigneeId: who.id, departmentId: who.departmentId, remindedAt: null } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(closing ? { completedAt: new Date(), completedBy: actor.userId } : {}),
          ...(input.status === 'open' ? { completedAt: null, completedBy: null } : {}),
          version: { increment: 1 },
        },
      });
      if (!updated.count) throw Problem.conflict('Someone changed this meanwhile. Open it again.');
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: closing ? 'task.completed' : 'task.updated',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'staff_task',
        entityId: t.id,
        metadata: {
          fields: Object.keys(input).filter((k) => k !== 'version'),
          ...(input.status ? { status: { from: t.status, to: input.status } } : {}),
        },
      });
      return tx.staffTask.findUniqueOrThrow({ where: { id: t.id } });
    });
    const [v] = await this.taskViews(actor, [row]);
    if (!v) throw Problem.notFound();
    return v;
  }

  async deleteTask(actor: StaffActor, id: string): Promise<void> {
    const t = await this.prisma.db.staffTask.findFirst({
      where: { AND: [{ id }, this.taskScope(actor, 'task.manage')] },
      select: { id: true },
    });
    if (!t) throw Problem.notFound();
    await this.prisma.db.$transaction(async (tx) => {
      await tx.staffTask.update({ where: { id: t.id }, data: { deletedAt: new Date() } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'task.deleted',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'staff_task',
        entityId: t.id,
      });
    });
  }

  // ───────────── The bell ─────────────

  private async notify(
    tx: Tx,
    actor: StaffActor,
    n: { userId: string; kind: string; title: string; body: string; url: string },
  ): Promise<void> {
    await tx.staffNotice.create({
      data: {
        organizationId: actor.organizationId,
        userId: n.userId,
        kind: n.kind,
        title: n.title.slice(0, 200),
        body: n.body.slice(0, 500),
        url: n.url,
        fromUserId: actor.userId,
      },
    });
  }

  async notices(actor: StaffActor): Promise<NoticeList> {
    const where = { userId: actor.userId, organizationId: actor.organizationId };
    const [rows, unread] = await Promise.all([
      this.prisma.db.staffNotice.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: 30,
      }),
      this.prisma.db.staffNotice.count({ where: { ...where, readAt: null } }),
    ]);
    return {
      unread,
      notices: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        title: r.title,
        body: r.body,
        url: r.url,
        read: Boolean(r.readAt),
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }

  async readNotices(actor: StaffActor, id: string | null): Promise<void> {
    await this.prisma.db.staffNotice.updateMany({
      where: {
        userId: actor.userId,
        organizationId: actor.organizationId,
        readAt: null,
        ...(id ? { id } : {}),
      },
      data: { readAt: new Date() },
    });
  }
}
