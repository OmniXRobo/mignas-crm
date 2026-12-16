import { Injectable } from '@nestjs/common';
import {
  type ConsultantReport,
  type consultantReportQuerySchema,
  type ConsultantRow,
  type DealSide,
  type LabelColor,
  type MoneyTotal,
  PIPELINE_STAGES,
  type PipelineStage,
  scopeFilter,
  toStage,
} from '@flydesk/shared';
import type { Prisma } from '@flydesk/db';
import type { z } from 'zod';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { validTimeZone } from '../common/zoned.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FOUNDER_LEVEL, visibleUsers } from '../users/founder-privacy.js';
import { InboxService } from './inbox.service.js';
import { reportRange } from './report-period.js';

type Query = z.output<typeof consultantReportQuerySchema>;

/** Most clients and leads one report reads; far above a brokerage's book. */
const READ_LIMIT = 50_000;
const RECENT_DEALS = 50;

/** One client reaching a stage for the first time, credited to the consultant then holding them. */
export interface StageCredit {
  contactId: string;
  stage: 'signed' | 'won' | 'lost';
  consultantId: string | null;
  at: Date;
}

/** Adds amounts per currency, keeping currencies apart. */
export class MoneyBag {
  private readonly by = new Map<string, number>();
  add(currency: string, minor: number | bigint | null | undefined): void {
    if (minor === null || minor === undefined) return;
    this.by.set(currency, (this.by.get(currency) ?? 0) + Number(minor));
  }
  merge(other: MoneyBag): void {
    for (const [c, m] of other.by) this.add(c, m);
  }
  list(): MoneyTotal[] {
    return [...this.by.entries()]
      .filter(([, m]) => m !== 0)
      .map(([currency, minor]) => ({ currency, minor }))
      .sort((a, b) => b.minor - a.minor);
  }
}

const emptyStages = (): Record<PipelineStage, number> => ({ open: 0, signed: 0, won: 0, lost: 0 });

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return Math.round(s.length % 2 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2);
}

/**
 * The consultant report (ADR 0064): per consultant, leads received and answered, clients held per
 * stage and status, clients signed, deals closed and lost in the period, sales and commission.
 * Consultants see only themselves; managers the people in their departments; Owners everyone.
 */
@Injectable()
export class ConsultantReportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inbox: InboxService,
  ) {}

  /**
   * Clients who first reached signed (signed or won), won or lost between `start` and `end`. A
   * client who reached a stage before `start` is not counted again, so moving between two signed
   * statuses never counts twice.
   */
  async credits(
    where: Prisma.ClientStatusChangeWhereInput,
    start: Date,
    end: Date,
  ): Promise<StageCredit[]> {
    const db = this.prisma.db;
    const rows = await db.clientStatusChange.findMany({
      where: {
        AND: [
          where,
          { changedAt: { gte: start, lt: end }, toStage: { in: ['signed', 'won', 'lost'] } },
        ],
      },
      orderBy: { changedAt: 'asc' },
      select: { contactId: true, toStage: true, consultantId: true, changedAt: true },
      take: READ_LIMIT,
    });
    if (!rows.length) return [];
    const contactIds = [...new Set(rows.map((r) => r.contactId))];
    const before = await db.clientStatusChange.findMany({
      where: {
        contactId: { in: contactIds },
        changedAt: { lt: start },
        toStage: { in: ['signed', 'won', 'lost'] },
      },
      select: { contactId: true, toStage: true },
    });
    const seen = new Set<string>();
    const mark = (contactId: string, stage: string | null) => {
      if (stage === 'signed' || stage === 'won') seen.add(`${contactId}:signed`);
      if (stage === 'won') seen.add(`${contactId}:won`);
      if (stage === 'lost') seen.add(`${contactId}:lost`);
    };
    for (const b of before) mark(b.contactId, b.toStage);
    const out: StageCredit[] = [];
    for (const r of rows) {
      const reached: ('signed' | 'won' | 'lost')[] =
        r.toStage === 'won' ? ['signed', 'won'] : r.toStage === 'signed' ? ['signed'] : ['lost'];
      for (const stage of reached) {
        const key = `${r.contactId}:${stage}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ contactId: r.contactId, stage, consultantId: r.consultantId, at: r.changedAt });
      }
    }
    return out;
  }

  /** Deal values of won credits whose client is still at a won status, per consultant. */
  async sales(
    organizationId: string,
    won: StageCredit[],
  ): Promise<{
    contacts: Map<
      string,
      {
        displayName: string;
        dealSide: string | null;
        dealValueMinor: bigint | null;
        dealCurrency: string | null;
        commissionMinor: bigint | null;
        stillWon: boolean;
      }
    >;
    base: string;
  }> {
    const [org, contacts] = await Promise.all([
      this.prisma.db.organization.findUnique({
        where: { id: organizationId },
        select: { baseCurrency: true },
      }),
      won.length
        ? this.prisma.db.contact.findMany({
            where: { id: { in: [...new Set(won.map((w) => w.contactId))] } },
            select: {
              id: true,
              displayName: true,
              dealSide: true,
              dealValueMinor: true,
              dealCurrency: true,
              commissionMinor: true,
              status: { select: { stage: true, deletedAt: true } },
            },
          })
        : [],
    ]);
    return {
      base: org?.baseCurrency ?? 'AED',
      contacts: new Map(
        contacts.map((c) => [
          c.id,
          {
            displayName: c.displayName,
            dealSide: c.dealSide,
            dealValueMinor: c.dealValueMinor,
            dealCurrency: c.dealCurrency,
            commissionMinor: c.commissionMinor,
            stillWon: Boolean(c.status && !c.status.deletedAt && c.status.stage === 'won'),
          },
        ]),
      ),
    };
  }

  private consultantsWhere(actor: StaffActor): { where: Prisma.UserWhereInput; ownOnly: boolean } {
    const f = scopeFilter(actor, 'conversation.read');
    if (!f) throw Problem.forbidden();
    const base: Prisma.UserWhereInput = {
      organizationId: actor.organizationId,
      deletedAt: null,
      ...visibleUsers(actor),
      // The Founder is never given chats or leads (ADR 0015).
      roles: {
        none: { role: { level: FOUNDER_LEVEL } },
        some: { role: { permissions: { some: { permissionKey: 'conversation.reply' } } } },
      },
    };
    switch (f.kind) {
      case 'own':
      case 'team':
        return { where: { ...base, id: actor.userId }, ownOnly: true };
      case 'department':
        return {
          where: { ...base, status: 'active', departmentId: { in: [...f.departmentIds] } },
          ownOnly: false,
        };
      case 'branch':
        return { where: { ...base, status: 'active', branchId: f.branchId }, ownOnly: false };
      case 'all':
        return { where: { ...base, status: 'active' }, ownOnly: false };
    }
  }

  async view(actor: StaffActor, q: Query): Promise<ConsultantReport> {
    const db = this.prisma.db;
    const tz = q.tz && validTimeZone(q.tz) ? q.tz : 'Asia/Dubai';
    const range = reportRange(tz, q.period, { from: q.from, to: q.to });
    const { where: userWhere, ownOnly } = this.consultantsWhere(actor);
    const users = await db.user.findMany({
      where: userWhere,
      select: { id: true, displayName: true, department: { select: { name: true } } },
      orderBy: { displayName: 'asc' },
      take: 500,
    });
    const ids = users.map((u) => u.id);
    const inRange = { gte: range.start, lt: range.end };

    const [statuses, leads, held, credits] = await Promise.all([
      db.clientStatus.findMany({
        where: { organizationId: actor.organizationId, deletedAt: null },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, name: true, color: true, stage: true },
      }),
      ids.length
        ? db.leadIntake.findMany({
            where: {
              organizationId: actor.organizationId,
              assigneeId: { in: ids },
              status: { not: 'duplicate' },
              OR: [{ assignedAt: inRange }, { assignedAt: null, createdAt: inRange }],
            },
            select: { assigneeId: true, assignedAt: true, createdAt: true, firstResponseAt: true },
            take: READ_LIMIT,
          })
        : [],
      // Every client the viewer can see, credited to whoever holds their latest chat.
      ids.length
        ? db.conversation.findMany({
            where: {
              AND: [
                this.inbox.where(actor, 'conversation.read'),
                { assigneeId: { in: ids } },
                { contact: { deletedAt: null, mergedIntoId: null } },
              ],
            },
            distinct: ['contactId'],
            orderBy: [{ contactId: 'asc' }, { lastMessageAt: { sort: 'desc', nulls: 'last' } }],
            select: {
              id: true,
              assigneeId: true,
              contact: {
                select: {
                  id: true,
                  statusId: true,
                  dealValueMinor: true,
                  dealCurrency: true,
                  status: { select: { stage: true, deletedAt: true } },
                },
              },
            },
            take: READ_LIMIT,
          })
        : [],
      ids.length
        ? this.credits(
            { organizationId: actor.organizationId, consultantId: { in: ids } },
            range.start,
            range.end,
          )
        : [],
    ]);
    const won = credits.filter((c) => c.stage === 'won');
    const { contacts: wonContacts, base } = await this.sales(actor.organizationId, won);
    const liveStatus = new Set(statuses.map((s) => s.id));

    interface Acc {
      leads: number;
      answered: number;
      replyMins: number[];
      clients: Record<PipelineStage, number>;
      byStatus: Record<string, number>;
      signed: number;
      won: number;
      lost: number;
      sales: MoneyBag;
      commission: MoneyBag;
      pipeline: MoneyBag;
    }
    const acc = new Map<string, Acc>(
      ids.map((id) => [
        id,
        {
          leads: 0,
          answered: 0,
          replyMins: [],
          clients: emptyStages(),
          byStatus: {},
          signed: 0,
          won: 0,
          lost: 0,
          sales: new MoneyBag(),
          commission: new MoneyBag(),
          pipeline: new MoneyBag(),
        },
      ]),
    );

    for (const l of leads) {
      const a = l.assigneeId ? acc.get(l.assigneeId) : undefined;
      if (!a) continue;
      a.leads += 1;
      if (l.firstResponseAt) {
        a.answered += 1;
        const from = (l.assignedAt ?? l.createdAt).getTime();
        a.replyMins.push(Math.max(0, (l.firstResponseAt.getTime() - from) / 60_000));
      }
    }
    const latestChat = new Map<string, string>();
    for (const h of held) {
      latestChat.set(h.contact.id, h.id);
      const a = h.assigneeId ? acc.get(h.assigneeId) : undefined;
      if (!a) continue;
      const st = h.contact.status && !h.contact.status.deletedAt ? h.contact.status : null;
      const stage = st ? toStage(st.stage) : 'open';
      a.clients[stage] += 1;
      const key =
        h.contact.statusId && liveStatus.has(h.contact.statusId) ? h.contact.statusId : 'none';
      a.byStatus[key] = (a.byStatus[key] ?? 0) + 1;
      if (stage === 'signed')
        a.pipeline.add(h.contact.dealCurrency ?? base, h.contact.dealValueMinor);
    }
    const recent: ConsultantReport['recentDeals'] = [];
    const nameOf = new Map(users.map((u) => [u.id, u.displayName]));
    for (const c of credits) {
      const a = c.consultantId ? acc.get(c.consultantId) : undefined;
      if (!a) continue;
      if (c.stage === 'signed') a.signed += 1;
      else if (c.stage === 'lost') a.lost += 1;
      else {
        const deal = wonContacts.get(c.contactId);
        if (!deal?.stillWon) continue;
        a.won += 1;
        const cur = deal.dealCurrency ?? base;
        a.sales.add(cur, deal.dealValueMinor);
        a.commission.add(cur, deal.commissionMinor);
        recent.push({
          contactId: c.contactId,
          conversationId: latestChat.get(c.contactId) ?? null,
          name: deal.displayName,
          side: (deal.dealSide as DealSide | null) ?? null,
          consultant: c.consultantId ? (nameOf.get(c.consultantId) ?? null) : null,
          closedAt: c.at.toISOString(),
          value:
            deal.dealValueMinor === null
              ? null
              : { currency: cur, minor: Number(deal.dealValueMinor) },
        });
      }
    }

    const rowOf = (a: Acc): Omit<ConsultantRow, 'id' | 'name' | 'department'> => ({
      leadsReceived: a.leads,
      leadsAnswered: a.answered,
      medianFirstReplyMin: median(a.replyMins),
      clients: a.clients,
      byStatus: a.byStatus,
      signedInPeriod: a.signed,
      wonInPeriod: a.won,
      lostInPeriod: a.lost,
      sales: a.sales.list(),
      commission: a.commission.list(),
      pipelineValue: a.pipeline.list(),
      conversionPct: a.leads ? Math.round((a.won / a.leads) * 1000) / 10 : null,
    });
    const total: Acc = {
      leads: 0,
      answered: 0,
      replyMins: [],
      clients: emptyStages(),
      byStatus: {},
      signed: 0,
      won: 0,
      lost: 0,
      sales: new MoneyBag(),
      commission: new MoneyBag(),
      pipeline: new MoneyBag(),
    };
    for (const a of acc.values()) {
      total.leads += a.leads;
      total.answered += a.answered;
      total.replyMins.push(...a.replyMins);
      for (const s of PIPELINE_STAGES) total.clients[s] += a.clients[s];
      for (const [k, v] of Object.entries(a.byStatus))
        total.byStatus[k] = (total.byStatus[k] ?? 0) + v;
      total.signed += a.signed;
      total.won += a.won;
      total.lost += a.lost;
      total.sales.merge(a.sales);
      total.commission.merge(a.commission);
      total.pipeline.merge(a.pipeline);
    }

    return {
      period: { key: q.period, from: range.from, to: range.to },
      statuses: statuses.map((s) => ({
        id: s.id,
        name: s.name,
        color: s.color as LabelColor,
        stage: toStage(s.stage),
      })),
      // Everyone with something to show; a consultant always sees their own row.
      consultants: users.flatMap((u) => {
        const a = acc.get(u.id);
        if (!a) return [];
        const any =
          a.leads > 0 ||
          a.signed > 0 ||
          a.won > 0 ||
          a.lost > 0 ||
          PIPELINE_STAGES.some((s) => a.clients[s] > 0);
        if (!any && !ownOnly) return [];
        return [
          { id: u.id, name: u.displayName, department: u.department?.name ?? null, ...rowOf(a) },
        ];
      }),
      totals: rowOf(total),
      recentDeals: recent
        .sort((x, y) => y.closedAt.localeCompare(x.closedAt))
        .slice(0, RECENT_DEALS),
      ownOnly,
    };
  }
}
