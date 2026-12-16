import { Injectable } from '@nestjs/common';
import { type DashboardView, type LabelColor, toStage } from '@flydesk/shared';
import type { Prisma } from '@flydesk/db';
import type { StaffActor } from '../auth/principal.js';
import { dayAndWeekStart, validTimeZone, zonedDay, zonedMidnight } from '../common/zoned.js';
import { ConsultantReportService, MoneyBag } from './consultant-report.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { InboxService } from './inbox.service.js';

const HOUR_MS = 3_600_000;
const LONGEST = 8;

/**
 * The chat dashboard (ADR 0038): counts over the chats the viewer may see, so a consultant sees
 * their own and their queue, a manager their department, Owners everything.
 */
@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inbox: InboxService,
    private readonly report: ConsultantReportService,
  ) {}

  async view(actor: StaffActor, tz: string): Promise<DashboardView> {
    const db = this.prisma.db;
    const visible = this.inbox.where(actor, 'conversation.read');
    const open: Prisma.ConversationWhereInput = {
      AND: [visible, { status: { in: ['open', 'snoozed'] } }],
    };
    const waitingWhere: Prisma.ConversationWhereInput = {
      AND: [open, { lastMessageDir: 'inbound' }],
    };
    const zone = validTimeZone(tz) ? tz : 'Asia/Dubai';
    const { day, week } = dayAndWeekStart(zone);
    const today = zonedDay(zone);
    const month = zonedMidnight(zone, today.y, today.m, 1);
    const monthEnd = zonedMidnight(zone, today.y, today.m + 1, 1);
    const hourAgo = new Date(Date.now() - HOUR_MS);
    // Clients the viewer can see: at least one visible chat.
    const clients: Prisma.ContactWhereInput = {
      organizationId: actor.organizationId,
      deletedAt: null,
      conversations: { some: visible },
    };

    const [
      openCount,
      unassigned,
      unread,
      waiting,
      waitingOverHour,
      newToday,
      newThisWeek,
      statuses,
      statusCounts,
      inProgress,
      statusChangesThisWeek,
      perPerson,
      perPersonUnread,
      perPersonWaiting,
      longest,
      credits,
      signedValue,
      base,
    ] = await Promise.all([
      db.conversation.count({ where: open }),
      db.conversation.count({ where: { AND: [open, { assigneeId: null }] } }),
      db.conversation.count({ where: { AND: [open, { unreadCount: { gt: 0 } }] } }),
      db.conversation.count({ where: waitingWhere }),
      db.conversation.count({ where: { AND: [waitingWhere, { lastMessageAt: { lt: hourAgo } }] } }),
      db.conversation.count({ where: { AND: [visible, { createdAt: { gte: day } }] } }),
      db.conversation.count({ where: { AND: [visible, { createdAt: { gte: week } }] } }),
      db.clientStatus.findMany({
        where: { organizationId: actor.organizationId, deletedAt: null },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      }),
      db.contact.groupBy({ by: ['statusId'], where: clients, _count: { _all: true } }),
      db.contact.count({
        where: { ...clients, status: { closed: false, deletedAt: null } },
      }),
      db.contact.count({ where: { ...clients, statusChangedAt: { gte: week } } }),
      db.conversation.groupBy({ by: ['assigneeId'], where: open, _count: { _all: true } }),
      db.conversation.groupBy({
        by: ['assigneeId'],
        where: { AND: [open, { unreadCount: { gt: 0 } }] },
        _count: { _all: true },
      }),
      db.conversation.groupBy({
        by: ['assigneeId'],
        where: waitingWhere,
        _count: { _all: true },
        _min: { lastMessageAt: true },
      }),
      db.conversation.findMany({
        where: waitingWhere,
        orderBy: { lastMessageAt: 'asc' },
        take: LONGEST,
        select: {
          id: true,
          assigneeId: true,
          lastMessageAt: true,
          contact: { select: { displayName: true, status: true } },
        },
      }),
      this.report.credits(
        { organizationId: actor.organizationId, contact: { conversations: { some: visible } } },
        month,
        monthEnd,
      ),
      db.contact.groupBy({
        by: ['dealCurrency'],
        where: { ...clients, status: { stage: 'signed', deletedAt: null } },
        _sum: { dealValueMinor: true },
      }),
      this.inbox.baseCurrency(actor),
    ]);
    const won = credits.filter((c) => c.stage === 'won');
    const { contacts: wonContacts } = await this.report.sales(actor.organizationId, won);
    const sales = new MoneyBag();
    let wonThisMonth = 0;
    for (const w of won) {
      const d = wonContacts.get(w.contactId);
      if (!d?.stillWon) continue;
      wonThisMonth += 1;
      sales.add(d.dealCurrency ?? base, d.dealValueMinor);
    }
    const pipelineValue = new MoneyBag();
    for (const g of signedValue) pipelineValue.add(g.dealCurrency ?? base, g._sum.dealValueMinor);

    const names = await this.inbox.names(actor, [
      ...perPerson.map((p) => p.assigneeId),
      ...longest.map((l) => l.assigneeId),
    ]);
    const byId = new Map(statusCounts.map((c) => [c.statusId, c._count._all]));
    const liveIds = new Set(statuses.map((s) => s.id));
    // Clients whose status was deleted count as "No status".
    const noStatus = statusCounts
      .filter((c) => c.statusId === null || !liveIds.has(c.statusId))
      .reduce((n, c) => n + c._count._all, 0);
    const stages = { open: noStatus, signed: 0, won: 0, lost: 0 };
    for (const st of statuses) stages[toStage(st.stage)] += byId.get(st.id) ?? 0;
    const unreadBy = new Map(perPersonUnread.map((p) => [p.assigneeId, p._count._all]));
    const waitingBy = new Map(perPersonWaiting.map((p) => [p.assigneeId, p]));
    const who = (id: string | null) => (id === null ? null : (names.get(id) ?? null));

    return {
      totals: {
        open: openCount,
        unassigned,
        unread,
        waiting,
        waitingOverHour,
        newToday,
        newThisWeek,
        inProgress,
        statusChangesThisWeek,
      },
      pipeline: {
        stages,
        signedThisMonth: credits.filter((c) => c.stage === 'signed').length,
        wonThisMonth,
        salesThisMonth: sales.list(),
        pipelineValue: pipelineValue.list(),
      },
      byStatus: [
        ...statuses.map((s) => ({
          id: s.id,
          name: s.name,
          color: s.color as LabelColor,
          closed: s.closed,
          clients: byId.get(s.id) ?? 0,
        })),
        ...(statuses.length || noStatus
          ? [{ id: null, name: '', color: 'gray' as const, closed: false, clients: noStatus }]
          : []),
      ],
      byConsultant: perPerson
        .map((p) => {
          const w = waitingBy.get(p.assigneeId);
          return {
            // Someone the viewer may not see (the hidden Founder) shows as Management.
            id: who(p.assigneeId) === null ? null : p.assigneeId,
            name: who(p.assigneeId),
            unassigned: p.assigneeId === null,
            open: p._count._all,
            unread: unreadBy.get(p.assigneeId) ?? 0,
            waiting: w?._count._all ?? 0,
            oldestWaitingAt: w?._min.lastMessageAt?.toISOString() ?? null,
          };
        })
        .filter((p) => !p.unassigned)
        .map(({ unassigned: _drop, ...rest }) => rest)
        .sort((a, b) => b.open - a.open),
      longestWaiting: longest.map((l) => ({
        conversationId: l.id,
        contactName: l.contact.displayName,
        status:
          l.contact.status && !l.contact.status.deletedAt
            ? { name: l.contact.status.name, color: l.contact.status.color as LabelColor }
            : null,
        assignee: who(l.assigneeId),
        since: (l.lastMessageAt ?? new Date()).toISOString(),
      })),
    };
  }
}
