import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma } from '@flydesk/db';
import { LEAD_INTAKE_DETAILS_CONTEXT } from '@flydesk/inbox';
import {
  budgetMinor,
  type LabelColor,
  type PermissionKey,
  phoneKey,
  REGISTER_COLUMNS,
  REGISTER_HEADINGS,
  REGISTER_STATUSES,
  type RegisterActivityView,
  type RegisterColumn,
  type RegisterDetailColumn,
  type registerLeadInputSchema,
  type RegisterLeadPatch,
  type RegisterLeadQuery,
  type RegisterLeadView,
  registerStatusFor,
  type ClientCard,
  type clientBoardQuerySchema,
  type DealSide,
  toStage,
  scopeFilter,
  zonedParts,
  zonedTimeToUtc,
} from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  EMAIL_CONTEXT,
  emailHash,
  LeadRegisterService,
  type RowContext,
  sha256,
} from './lead-register.service.js';
import { fieldValues } from '../inbox/client-fields.js';
import { hiddenUserIds } from '../users/founder-privacy.js';
import type { ParsedRow } from './rows.js';
import type { WriteSheet } from './sheets.js';

const PAGE = 50;
const BOARD_LIMIT = 500;
const EXPORT_LIMIT = 20_000;
const ZONE = 'Asia/Dubai';

type IntakeRow = Prisma.LeadIntakeGetPayload<object>;

/**
 * Leads in the register's terms (ADR 0067): everyone's list in their scope with the register's
 * filters, one lead's details, changes and history, a lead typed in by hand, and the export in
 * the register's nine columns. Imported and other leads (Meta, WhatsApp, website) are one list.
 */
@Injectable()
export class LeadRecordsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly register: LeadRegisterService,
  ) {}

  // ───────────── Scope ─────────────

  /** Leads the actor may see (or change, or export) under a permission. */
  async scope(
    actor: StaffActor,
    key: Extract<PermissionKey, 'lead.read' | 'lead.update' | 'lead.export'>,
  ): Promise<Prisma.LeadIntakeWhereInput> {
    // Everyone who works chats sees their own leads (My Leads), with or without lead rights.
    const f =
      scopeFilter(actor, key) ??
      (key === 'lead.read'
        ? scopeFilter(actor, 'conversation.read') && { kind: 'own' as const }
        : null);
    if (!f) throw Problem.forbidden();
    const base: Prisma.LeadIntakeWhereInput = {
      organizationId: actor.organizationId,
      status: { not: 'duplicate' },
    };
    switch (f.kind) {
      case 'all':
        return base;
      case 'branch': {
        const users = await this.prisma.db.user.findMany({
          where: { organizationId: actor.organizationId, branchId: f.branchId },
          select: { id: true },
        });
        return { ...base, assigneeId: { in: users.map((u) => u.id) } };
      }
      case 'department': {
        const users = await this.prisma.db.user.findMany({
          where: {
            organizationId: actor.organizationId,
            departmentId: { in: [...f.departmentIds] },
          },
          select: { id: true },
        });
        return {
          ...base,
          OR: [
            { departmentId: { in: [...f.departmentIds] } },
            { assigneeId: { in: [...users.map((u) => u.id), actor.userId] } },
          ],
        };
      }
      case 'team':
      case 'own':
        return { ...base, assigneeId: actor.userId };
    }
  }

  private async may(
    actor: StaffActor,
    key: 'lead.update' | 'conversation.transfer',
    rows: IntakeRow[],
  ): Promise<Set<string>> {
    if (!scopeFilter(actor, key)) return new Set();
    if (key === 'conversation.transfer') {
      const f = scopeFilter(actor, key);
      if (f?.kind === 'own' || f?.kind === 'team')
        return new Set(rows.filter((r) => r.assigneeId === actor.userId).map((r) => r.id));
      if (f?.kind === 'all') return new Set(rows.map((r) => r.id));
    }
    const scope = key === 'lead.update' ? await this.scope(actor, 'lead.update') : {};
    const ok = await this.prisma.db.leadIntake.findMany({
      where: { AND: [scope, { id: { in: rows.map((r) => r.id) } }] },
      select: { id: true },
    });
    return new Set(ok.map((r) => r.id));
  }

  private dayStart(date: string): Date {
    const [y, m, d] = date.split('-').map(Number);
    return zonedTimeToUtc(y ?? 1970, m ?? 1, d ?? 1, 0, 0, ZONE);
  }
  private dayEnd(date: string): Date {
    return new Date(this.dayStart(date).getTime() + 86_400_000);
  }

  /** The filters as a lead condition (contact-side filters read the contacts first). */
  private async filters(
    actor: StaffActor,
    q: RegisterLeadQuery,
  ): Promise<Prisma.LeadIntakeWhereInput[]> {
    const and: Prisma.LeadIntakeWhereInput[] = [];
    const org = actor.organizationId;
    if (q.mine) and.push({ assigneeId: actor.userId });
    if (q.consultantId) and.push({ assigneeId: q.consultantId });
    if (q.source) and.push({ source: q.source });
    if (q.importId) and.push({ importId: q.importId });
    if (q.chat === 'none') and.push({ conversationId: null, contactId: { not: null } });
    if (q.filter === 'waiting') and.push({ firstResponseAt: null });
    if (q.filter === 'answered') and.push({ firstResponseAt: { not: null } });
    if (q.from || q.to) {
      const range = {
        ...(q.from ? { gte: this.dayStart(q.from) } : {}),
        ...(q.to ? { lt: this.dayEnd(q.to) } : {}),
      };
      const dateRange = {
        ...(q.from ? { gte: new Date(`${q.from}T00:00:00Z`) } : {}),
        ...(q.to ? { lte: new Date(`${q.to}T00:00:00Z`) } : {}),
      };
      and.push({ OR: [{ leadDate: dateRange }, { leadDate: null, createdAt: range }] });
    }
    const conds: Prisma.Sql[] = [];
    if (q.statusId === 'none') conds.push(Prisma.sql`c.status_id IS NULL`);
    else if (q.statusId) conds.push(Prisma.sql`c.status_id = ${q.statusId}::uuid`);
    if (q.filter === 'open')
      conds.push(
        Prisma.sql`NOT EXISTS (SELECT 1 FROM client_statuses s WHERE s.id = c.status_id AND s.closed)`,
      );
    const like = (v: string) => `%${v.replace(/[\\%_]/g, (x) => `\\${x}`)}%`;
    if (q.name) conds.push(Prisma.sql`c.display_name ILIKE ${like(q.name)}`);
    const ids = await this.register.detailIds(org);
    const fieldId = (col: RegisterDetailColumn) => ids.get(col) ?? null;
    for (const [val, col] of [
      [q.business, 'currentBusiness'],
      [q.interest, 'interest'],
    ] as const) {
      if (!val) continue;
      const id = fieldId(col);
      if (!id) {
        and.push({ id: { in: [] } });
        continue;
      }
      conds.push(Prisma.sql`c.fields ->> ${id} ILIKE ${like(val)}`);
    }
    if (q.budgetMin !== undefined)
      conds.push(Prisma.sql`c.deal_value_minor >= ${BigInt(budgetMinor(q.budgetMin) ?? 0)}`);
    if (q.budgetMax !== undefined)
      conds.push(Prisma.sql`c.deal_value_minor <= ${BigInt(budgetMinor(q.budgetMax) ?? 0)}`);
    if (q.mobile) {
      const digits = q.mobile.replace(/\D/g, '');
      if (digits.length < 4) and.push({ id: { in: [] } });
      else {
        const key = phoneKey(q.mobile, await this.register.countryCode(org));
        conds.push(
          Prisma.sql`EXISTS (SELECT 1 FROM contact_identities i WHERE i.contact_id = c.id AND i.wa_id LIKE ${like(key && key.length >= digits.length ? key : digits)})`,
        );
      }
    }
    if (conds.length) {
      const ids = await this.prisma.db.$queryRaw<{ id: string }[]>`
        SELECT c.id FROM contacts c
        WHERE c.organization_id = ${org}::uuid AND c.deleted_at IS NULL AND ${Prisma.join(conds, ' AND ')}
        LIMIT 50000`;
      and.push({ contactId: { in: ids.map((r) => r.id) } });
    }
    if (q.followUpFrom || q.followUpTo) {
      const tasks = await this.prisma.db.staffTask.findMany({
        where: {
          organizationId: org,
          kind: 'follow_up',
          status: 'open',
          deletedAt: null,
          dueAt: {
            ...(q.followUpFrom ? { gte: this.dayStart(q.followUpFrom) } : {}),
            ...(q.followUpTo ? { lt: this.dayEnd(q.followUpTo) } : {}),
          },
        },
        select: { contactId: true, leadIntakeId: true },
        take: 50_000,
      });
      and.push({
        OR: [
          { id: { in: tasks.flatMap((t) => (t.leadIntakeId ? [t.leadIntakeId] : [])) } },
          { contactId: { in: tasks.flatMap((t) => (t.contactId ? [t.contactId] : [])) } },
        ],
      });
    }
    return and;
  }

  // ───────────── Client board ─────────────

  /**
   * Leads with no WhatsApp chat yet (no number connected, or an email only), as client board
   * cards, so imported and hand-typed leads show on the board like every other client. Cards with
   * a chat come from the inbox's board; a customer with any chat is left to it.
   */
  async boardCards(
    actor: StaffActor,
    q: z.output<typeof clientBoardQuerySchema>,
  ): Promise<ClientCard[]> {
    const and: Prisma.LeadIntakeWhereInput[] = [
      await this.scope(actor, 'lead.read'),
      { conversationId: null, contactId: { not: null } },
    ];
    if (q.assigneeId === 'none') and.push({ assigneeId: null });
    else if (q.assigneeId) and.push({ assigneeId: q.assigneeId });
    const intakes = await this.prisma.db.leadIntake.findMany({
      where: { AND: and },
      distinct: ['contactId'],
      orderBy: [{ contactId: 'asc' }, { createdAt: 'desc' }],
      select: { id: true, contactId: true, assigneeId: true },
      take: BOARD_LIMIT,
    });
    const byContact = new Map(intakes.map((i) => [i.contactId ?? '', i]));
    const cAnd: Prisma.ContactWhereInput[] = [
      { id: { in: [...byContact.keys()] } },
      { deletedAt: null, mergedIntoId: null, conversations: { none: {} } },
    ];
    if (q.closed === 'false')
      cAnd.push({ OR: [{ statusId: null }, { status: { closed: false } }] });
    if (q.search) {
      const digits = q.search.replace(/[^\d]/g, '');
      cAnd.push({
        OR: [
          { displayName: { contains: q.search, mode: 'insensitive' } },
          ...(digits.length >= 4 ? [{ identities: { some: { waId: { contains: digits } } } }] : []),
        ],
      });
    }
    const [contacts, names, hidden, org] = await Promise.all([
      this.prisma.db.contact.findMany({
        where: { AND: cAnd },
        select: {
          id: true,
          displayName: true,
          fields: true,
          statusChangedAt: true,
          createdAt: true,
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
      }),
      this.register.names(
        actor,
        intakes.map((i) => i.assigneeId),
      ),
      hiddenUserIds(this.prisma, actor),
      this.prisma.db.organization.findUnique({
        where: { id: actor.organizationId },
        select: { baseCurrency: true },
      }),
    ]);
    const base = org?.baseCurrency ?? 'AED';
    return contacts.flatMap((c) => {
      const lead = byContact.get(c.id);
      if (!lead) return [];
      const st = c.status && !c.status.deletedAt ? c.status : null;
      const held = lead.assigneeId !== null && hidden.includes(lead.assigneeId);
      const name = lead.assigneeId ? names.get(lead.assigneeId) : undefined;
      const card: ClientCard = {
        conversationId: null,
        leadId: lead.id,
        contactId: c.id,
        name: c.displayName,
        phone: c.identities[0]?.phoneE164 ?? null,
        status: st
          ? {
              id: st.id,
              name: st.name,
              color: st.color as LabelColor,
              closed: st.closed,
              stage: toStage(st.stage),
            }
          : null,
        statusChangedAt: (c.statusChangedAt ?? c.createdAt).toISOString(),
        deal:
          c.dealSide !== null || c.dealValueMinor !== null || c.commissionMinor !== null
            ? {
                side: (c.dealSide as DealSide | null) ?? null,
                valueMinor: c.dealValueMinor === null ? null : Number(c.dealValueMinor),
                currency: c.dealCurrency ?? base,
                commissionMinor: c.commissionMinor === null ? null : Number(c.commissionMinor),
              }
            : null,
        consultant:
          lead.assigneeId && name !== undefined && !held ? { id: lead.assigneeId, name } : null,
        heldByManagement: held,
        fields: fieldValues(c.fields),
        lastMessageAt: null,
      };
      return [card];
    });
  }

  // ───────────── List ─────────────

  async list(
    actor: StaffActor,
    q: RegisterLeadQuery,
  ): Promise<{ rows: RegisterLeadView[]; more: boolean }> {
    const where = {
      AND: [await this.scope(actor, 'lead.read'), ...(await this.filters(actor, q))],
    };
    const rows = await this.prisma.db.leadIntake.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (q.page - 1) * PAGE,
      take: PAGE + 1,
    });
    return { rows: await this.views(actor, rows.slice(0, PAGE)), more: rows.length > PAGE };
  }

  private detailsOf(enc: Uint8Array | null): Record<string, unknown> {
    if (!enc) return {};
    try {
      const v: unknown = JSON.parse(this.crypto.decrypt(enc, LEAD_INTAKE_DETAILS_CONTEXT));
      return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  async views(actor: StaffActor, rows: IntakeRow[]): Promise<RegisterLeadView[]> {
    if (!rows.length) return [];
    const contactIds = [...new Set(rows.flatMap((r) => (r.contactId ? [r.contactId] : [])))];
    const [contacts, tasks, names, detailIds, canEdit, canTransfer] = await Promise.all([
      this.prisma.db.contact.findMany({
        where: { id: { in: contactIds } },
        select: {
          id: true,
          displayName: true,
          fields: true,
          dealValueMinor: true,
          dealCurrency: true,
          emailEnc: true,
          status: { select: { id: true, name: true, color: true, closed: true, deletedAt: true } },
          identities: { select: { phoneE164: true, waId: true }, take: 3 },
        },
      }),
      this.prisma.db.staffTask.findMany({
        where: {
          organizationId: actor.organizationId,
          kind: 'follow_up',
          status: 'open',
          deletedAt: null,
          OR: [{ contactId: { in: contactIds } }, { leadIntakeId: { in: rows.map((r) => r.id) } }],
        },
        select: { contactId: true, leadIntakeId: true, dueAt: true },
        orderBy: { dueAt: { sort: 'asc', nulls: 'last' } },
      }),
      this.register.names(
        actor,
        rows.map((r) => r.assigneeId),
      ),
      this.register.detailIds(actor.organizationId),
      this.may(actor, 'lead.update', rows),
      this.may(actor, 'conversation.transfer', rows),
    ]);
    const cm = new Map(contacts.map((c) => [c.id, c]));
    const field = (col: RegisterDetailColumn) => detailIds.get(col) ?? null;
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    return rows.map((r) => {
      const d = this.detailsOf(r.detailsEnc);
      const facts = (r.facts ?? {}) as Record<string, unknown>;
      const c = r.contactId ? cm.get(r.contactId) : undefined;
      const fields = (c?.fields ?? {}) as Record<string, unknown>;
      const fv = (col: RegisterDetailColumn) => {
        const id = field(col);
        return id ? str(fields[id]) : null;
      };
      const separate = d.separateOpportunity === true;
      const ident = c?.identities.find((i) => i.phoneE164 ?? i.waId);
      const mine = tasks.filter(
        (t) => t.leadIntakeId === r.id || (r.contactId && t.contactId === r.contactId),
      );
      let email: string | null = str(d.email);
      if (c?.emailEnc)
        try {
          email = this.crypto.decrypt(c.emailEnc, EMAIL_CONTEXT);
        } catch {
          // keep the lead's own
        }
      const budget =
        separate && typeof d.budget === 'number'
          ? d.budget
          : c?.dealValueMinor !== null &&
              c?.dealValueMinor !== undefined &&
              (c.dealCurrency ?? 'AED') === 'AED'
            ? Number(c.dealValueMinor) / 100
            : typeof d.budget === 'number' && !c
              ? d.budget
              : null;
      const status = c?.status && !c.status.deletedAt ? c.status : null;
      return {
        id: r.id,
        source: r.source,
        contactId: r.contactId,
        conversationId: r.conversationId,
        name: c?.displayName ?? str(d.name) ?? str(d.fullName) ?? str(d.full_name),
        mobile:
          str(d.phone) ??
          str(d.phone_number) ??
          (ident ? (ident.phoneE164 ?? (ident.waId ? `+${ident.waId}` : null)) : null),
        email,
        leadDate: r.leadDate ? r.leadDate.toISOString().slice(0, 10) : null,
        receivedAt: r.createdAt.toISOString(),
        firstResponseAt: r.firstResponseAt?.toISOString() ?? null,
        currentBusiness: fv('currentBusiness') ?? str(d.currentBusiness),
        experience: fv('experience') ?? str(d.experience),
        interest: separate
          ? (str(d.interest) ?? fv('interest'))
          : (fv('interest') ?? str(d.interest)),
        budget,
        status: status
          ? {
              id: status.id,
              name: status.name,
              color: status.color as LabelColor,
              closed: status.closed,
            }
          : null,
        consultant: r.assigneeId ? { id: r.assigneeId, name: names.get(r.assigneeId) ?? '' } : null,
        nextFollowUpAt: mine.find((t) => t.dueAt)?.dueAt?.toISOString() ?? null,
        openFollowUps: mine.length,
        campaignName: str(facts.campaignName) ?? str(facts.utmCampaign) ?? str(facts.fileName),
        repeat: Boolean(r.repeatOfId) || separate,
        can: { edit: canEdit.has(r.id) && Boolean(r.contactId), transfer: canTransfer.has(r.id) },
      };
    });
  }

  private async lead(actor: StaffActor, id: string, key: 'lead.read' | 'lead.update') {
    const row = await this.prisma.db.leadIntake.findFirst({
      where: { AND: [await this.scope(actor, key), { id }] },
    });
    if (!row) throw Problem.notFound();
    return row;
  }

  async detail(actor: StaffActor, id: string): Promise<RegisterLeadView> {
    const [v] = await this.views(actor, [await this.lead(actor, id, 'lead.read')]);
    if (!v) throw Problem.notFound();
    return v;
  }

  // ───────────── Change ─────────────

  async update(actor: StaffActor, id: string, p: RegisterLeadPatch): Promise<RegisterLeadView> {
    const lead = await this.lead(actor, id, 'lead.update');
    if (!lead.contactId) throw Problem.conflict('This lead has no client to change yet.');
    const c = await this.prisma.db.contact.findUniqueOrThrow({ where: { id: lead.contactId } });
    const setup =
      p.currentBusiness !== undefined || p.experience !== undefined || p.interest !== undefined
        ? await this.register.setupForLeads(actor)
        : null;
    const diff: Record<string, { from: string | null; to: string | null }> = {};
    const data: Prisma.ContactUncheckedUpdateInput = {};
    if (p.name !== undefined && p.name !== c.displayName) {
      diff.displayName = { from: c.displayName, to: p.name };
      data.displayName = p.name;
    }
    if (p.email !== undefined) {
      const h = p.email ? emailHash(p.email) : null;
      if (h !== c.emailHash) {
        diff.email = { from: c.emailHash ? 'set' : null, to: p.email ? 'set' : null };
        data.emailEnc = p.email ? this.crypto.encrypt(p.email.toLowerCase(), EMAIL_CONTEXT) : null;
        data.emailHash = h;
      }
    }
    const fields = { ...(c.fields as Record<string, string>) };
    let fieldsChanged = false;
    for (const col of ['currentBusiness', 'experience', 'interest'] as const) {
      const v = p[col];
      const fid = setup?.fieldIds.get(col);
      if (v === undefined || !fid) continue;
      const to = v?.trim() ? v.trim() : null;
      const from = fields[fid] ?? null;
      if (from === to) continue;
      diff[`field:${col}`] = { from, to };
      if (to) fields[fid] = to;
      else Reflect.deleteProperty(fields, fid);
      fieldsChanged = true;
    }
    if (fieldsChanged) data.fields = fields;
    if (p.budget !== undefined) {
      const minor = p.budget === null ? null : BigInt(budgetMinor(p.budget) ?? 0);
      if (minor !== c.dealValueMinor) {
        diff['deal.value'] = {
          from: c.dealValueMinor?.toString() ?? null,
          to: minor?.toString() ?? null,
        };
        data.dealValueMinor = minor;
        data.dealCurrency = 'AED';
      }
    }
    let toStage: string | null = null;
    if (p.statusId !== undefined && p.statusId !== c.statusId) {
      if (p.statusId) {
        const st = await this.prisma.db.clientStatus.findFirst({
          where: { id: p.statusId, organizationId: actor.organizationId, deletedAt: null },
          select: { stage: true },
        });
        if (!st)
          throw Problem.validation([
            { path: 'statusId', message: 'Choose a status from the list.' },
          ]);
        toStage = st.stage;
      }
      diff.statusId = { from: c.statusId, to: p.statusId };
      data.statusId = p.statusId;
      data.statusChangedAt = new Date();
    }
    const leadDate =
      p.leadDate !== undefined &&
      p.leadDate !== (lead.leadDate ? lead.leadDate.toISOString().slice(0, 10) : null);
    if (leadDate)
      diff.leadDate = {
        from: lead.leadDate?.toISOString().slice(0, 10) ?? null,
        to: p.leadDate ?? null,
      };
    if (Object.keys(diff).length)
      await this.prisma.db.$transaction(async (tx) => {
        if (Object.keys(data).length)
          await tx.contact.update({
            where: { id: c.id },
            data: { ...data, version: { increment: 1 } },
          });
        if (leadDate)
          await tx.leadIntake.update({
            where: { id: lead.id },
            data: { leadDate: p.leadDate ? new Date(`${p.leadDate}T00:00:00Z`) : null },
          });
        if (diff.statusId) {
          const conv = lead.conversationId
            ? await tx.conversation.findUnique({
                where: { id: lead.conversationId },
                select: { assigneeId: true },
              })
            : null;
          await tx.clientStatusChange.create({
            data: {
              organizationId: actor.organizationId,
              contactId: c.id,
              fromStatusId: c.statusId,
              toStatusId: p.statusId ?? null,
              toStage,
              consultantId: conv?.assigneeId ?? lead.assigneeId,
              changedBy: actor.userId,
            },
          });
        }
        await this.audit.recordIn(tx, {
          organizationId: actor.organizationId,
          action: 'contact.updated',
          actorId: actor.userId,
          impersonatorId: actor.impersonatorId,
          entityType: 'contact',
          entityId: c.id,
          diff,
          metadata: { leadIntakeId: lead.id },
        });
      });
    return this.detail(actor, id);
  }

  /** Who had the lead and every status change of its client, newest first. */
  async activity(actor: StaffActor, id: string): Promise<RegisterActivityView[]> {
    const lead = await this.lead(actor, id, 'lead.read');
    const [events, changes] = await Promise.all([
      this.prisma.db.leadAssignmentEvent.findMany({
        where: { intakeId: lead.id },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
      lead.contactId
        ? this.prisma.db.clientStatusChange.findMany({
            where: { contactId: lead.contactId },
            orderBy: { changedAt: 'desc' },
            take: 200,
          })
        : [],
    ]);
    const statusIds = [
      ...new Set(changes.flatMap((c) => [c.fromStatusId, c.toStatusId]).filter(Boolean)),
    ] as string[];
    const [names, statuses] = await Promise.all([
      this.register.names(actor, [
        ...events.flatMap((e) => [e.fromUserId, e.toUserId, e.byUserId]),
        ...changes.map((c) => c.changedBy),
      ]),
      this.prisma.db.clientStatus.findMany({
        where: { id: { in: statusIds } },
        select: { id: true, name: true },
      }),
    ]);
    const sn = new Map(statuses.map((s) => [s.id, s.name]));
    const n = (x: string | null) => (x ? (names.get(x) ?? null) : null);
    return [
      ...events.map((e): RegisterActivityView => ({
        id: e.id,
        at: e.createdAt.toISOString(),
        kind: 'assigned',
        from: n(e.fromUserId),
        to: n(e.toUserId),
        by: n(e.byUserId),
        method: e.method,
        reason: e.reason,
      })),
      ...changes.map((c): RegisterActivityView => ({
        id: c.id,
        at: c.changedAt.toISOString(),
        kind: 'status',
        from: c.fromStatusId ? (sn.get(c.fromStatusId) ?? null) : null,
        to: c.toStatusId ? (sn.get(c.toStatusId) ?? null) : null,
        by: n(c.changedBy),
        method: null,
        reason: null,
      })),
    ].sort((a, b) => b.at.localeCompare(a.at));
  }

  /** A lead typed in by hand, for yourself or (with import rights) for a consultant. */
  async create(
    actor: StaffActor,
    input: z.output<typeof registerLeadInputSchema>,
  ): Promise<RegisterLeadView> {
    if (!scopeFilter(actor, 'lead.update')) throw Problem.forbidden();
    const forOther = input.consultantId && input.consultantId !== actor.userId;
    let consultant: { id: string; branchId: string; departmentId: string | null };
    if (forOther) {
      const c = (await this.register.consultants(actor)).find((u) => u.id === input.consultantId);
      if (!c) throw Problem.validation([{ path: 'consultantId', message: 'Choose a consultant.' }]);
      consultant = c;
    } else {
      consultant = await this.prisma.db.user.findUniqueOrThrow({
        where: { id: actor.userId },
        select: { id: true, branchId: true, departmentId: true },
      });
    }
    const cc = input.countryCode ?? (await this.register.countryCode(actor.organizationId));
    const key = input.mobile ? phoneKey(input.mobile, cc) : null;
    if (input.mobile && !key)
      throw Problem.validation([
        { path: 'mobile', message: 'Type the number with its country code.' },
      ]);
    if (!key && !input.email)
      throw Problem.validation([{ path: 'mobile', message: 'Add a mobile number or an email.' }]);
    const org = actor.organizationId;
    const dupe =
      (key
        ? await this.prisma.db.contactIdentity.findFirst({
            where: { organizationId: org, channel: 'whatsapp', waId: key },
            select: { contactId: true },
          })
        : null) ??
      (input.email
        ? await this.prisma.db.contact
            .findFirst({
              where: { organizationId: org, emailHash: emailHash(input.email), deletedAt: null },
              select: { id: true },
            })
            .then((c) => (c ? { contactId: c.id } : null))
        : null) ??
      (key
        ? await this.prisma.db.leadIntake.findFirst({
            where: { organizationId: org, phoneHash: sha256(key), contactId: { not: null } },
            select: { contactId: true },
          })
        : null);
    if (dupe) throw Problem.conflict('This customer is already in the CRM.');
    const setup = await this.register.setupForLeads(actor);
    const account = await this.prisma.db.channelAccount.findFirst({
      where: {
        organizationId: org,
        kind: 'wa_number',
        onBusinessApp: false,
        enabled: true,
        phoneNumberId: { not: null },
      },
      orderBy: { createdAt: 'asc' },
    });
    const stages = new Map(
      (
        await this.prisma.db.clientStatus.findMany({
          where: { organizationId: org, deletedAt: null },
          select: { id: true, stage: true },
        })
      ).map((s) => [s.id, s.stage]),
    );
    if (input.statusId && !stages.has(input.statusId))
      throw Problem.validation([{ path: 'statusId', message: 'Choose a status from the list.' }]);
    const row: ParsedRow = {
      n: 0,
      name: input.name,
      mobile: input.mobile,
      mobileKey: key,
      email: input.email?.toLowerCase() ?? null,
      leadDate: input.leadDate,
      currentBusiness: input.currentBusiness,
      experience: input.experience,
      interest: input.interest,
      budget: input.budget,
      status: null,
      errors: [],
    };
    const ctx: RowContext = {
      actor,
      consultant: {
        id: consultant.id,
        name: '',
        branchId: consultant.branchId,
        departmentId: consultant.departmentId,
      },
      account,
      importId: '',
      fileName: '',
      fieldIds: setup.fieldIds,
      stages,
      replaceStatus: false,
    };
    const created = await this.prisma.db.$transaction(async (tx) => {
      const r = await this.register.createLead(
        tx,
        ctx,
        row,
        input.statusId,
        `manual:${randomUUID()}`,
        'manual',
      );
      await this.audit.recordIn(tx, {
        organizationId: org,
        action: 'lead.created',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'lead_intake',
        entityId: r.intakeId,
        metadata: { consultantId: consultant.id },
      });
      return r;
    });
    const [v] = await this.views(actor, [
      await this.prisma.db.leadIntake.findUniqueOrThrow({ where: { id: created.intakeId } }),
    ]);
    if (!v) throw Problem.notFound();
    return v;
  }

  // ───────────── Files ─────────────

  /** The register's nine columns, for the template and the export. */
  private columns(): WriteSheet['columns'] {
    const widths: Record<RegisterColumn, number> = {
      date: 12,
      name: 26,
      mobile: 18,
      email: 28,
      currentBusiness: 24,
      experience: 28,
      budget: 14,
      interest: 26,
      status: 18,
    };
    return REGISTER_COLUMNS.map((c) => ({
      heading: REGISTER_HEADINGS[c],
      width: widths[c],
      ...(c === 'mobile' ? { text: true } : {}),
      ...(c === 'date' ? { date: true } : {}),
      ...(c === 'status' ? { list: REGISTER_STATUSES.map((s) => s.name) } : {}),
    }));
  }

  template(): WriteSheet {
    return { name: 'Lead Register', columns: this.columns(), rows: [], listRows: 2000 };
  }

  async export(actor: StaffActor, q: RegisterLeadQuery): Promise<WriteSheet> {
    const f = scopeFilter(actor, 'lead.export');
    if (!f) throw Problem.forbidden();
    const where = {
      AND: [
        await this.scope(actor, 'lead.export'),
        await this.scope(actor, 'lead.read'),
        ...(await this.filters(actor, { ...q, page: 1 })),
      ],
    };
    const rows = await this.prisma.db.leadIntake.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: EXPORT_LIMIT,
    });
    const views: RegisterLeadView[] = [];
    for (let i = 0; i < rows.length; i += 500)
      views.push(...(await this.views(actor, rows.slice(i, i + 500))));
    const day = (iso: string) => {
      const p = zonedParts(new Date(iso), ZONE);
      return `${String(p.year)}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
    };
    await this.audit.record({
      organizationId: actor.organizationId,
      action: 'lead.exported',
      actorId: actor.userId,
      impersonatorId: actor.impersonatorId,
      entityType: 'organization',
      entityId: actor.organizationId,
      metadata: {
        rows: views.length,
        filters: { ...q },
      },
    });
    return {
      name: 'Lead Register',
      columns: this.columns(),
      listRows: views.length,
      rows: views.map((v) => [
        v.leadDate ?? day(v.receivedAt),
        v.name,
        v.mobile,
        v.email,
        v.currentBusiness,
        v.experience,
        v.budget,
        v.interest,
        v.status ? (registerStatusFor(v.status.name)?.name ?? v.status.name) : null,
      ]),
    };
  }
}
