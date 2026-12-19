import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { type Prisma, recordAssignment } from '@flydesk/db';
import { LEAD_INTAKE_DETAILS_CONTEXT, resolveContact } from '@flydesk/inbox';
import {
  budgetMinor,
  type ConsultantOption,
  emptyFacts,
  existingFieldFor,
  existingStatusFor,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ROWS,
  type ImportCommit,
  type ImportPreview,
  type ImportSettings,
  type ImportSummary,
  type LabelColor,
  matchColumns,
  normalizeKey,
  type PreviewRow,
  REGISTER_DETAILS,
  REGISTER_STATUSES,
  type RegisterDetailColumn,
  type RegisterOptions,
  type RegisterStatus,
  registerStatusFor,
  scopeFilter,
  type UploadedImport,
} from '@flydesk/shared';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FOUNDER_LEVEL, hiddenUserIds, MANAGEMENT } from '../users/founder-privacy.js';
import { cellText, dataRows, type ParsedRow, parseRow, type RawRow } from './rows.js';
import { readSheet, type Cell, SheetError, sheetKind } from './sheets.js';

export const ROWS_CONTEXT = 'lead_import.rows';
export const FAILED_CONTEXT = 'lead_import.failed';
export const EMAIL_CONTEXT = 'contact.email';

type Tx = Prisma.TransactionClient;

export const sha256 = (s: string | Uint8Array): string =>
  createHash('sha256').update(s).digest('hex');
export const emailHash = (email: string): string => sha256(email.trim().toLowerCase());

interface StoredRows {
  headings: string[];
  rows: RawRow[];
  date1904: boolean;
}

/** Where a status in the file lands: an existing status, or a register status to add. */
type StatusTarget = { id: string } | { add: RegisterStatus };

interface Match {
  contactId: string;
  contactName: string;
  holderId: string | null;
  conversationId: string | null;
  statusId: string | null;
  statusName: string | null;
  on: 'mobile' | 'email';
  inFile: number | null;
}

interface Analysed {
  row: ParsedRow;
  state: 'ready' | 'duplicate' | 'invalid';
  status: StatusTarget | null;
  /** The status as written is not one the CRM knows and none was chosen for it. */
  unknownStatus: boolean;
  match: Match | null;
}

interface Consultant {
  id: string;
  name: string;
  branchId: string;
  departmentId: string | null;
}

/**
 * The lead register (ADR 0067): importing a business's spreadsheet of existing leads for one
 * consultant, with a preview, duplicate checks and a summary; the import history; and the blank
 * template. The chosen consultant always gets the file's new leads: lead automation rules are
 * not applied, and existing customers never move to another consultant on their own.
 */
@Injectable()
export class LeadRegisterService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
  ) {}

  // ───────────── Who ─────────────

  private importScope(actor: StaffActor) {
    const f = scopeFilter(actor, 'lead.import');
    if (!f) throw Problem.forbidden();
    return f;
  }

  /** Active staff who work leads (their role reads chats), within what the actor may import for. */
  async consultants(actor: StaffActor): Promise<(ConsultantOption & Consultant)[]> {
    const f = this.importScope(actor);
    const users = await this.prisma.db.user.findMany({
      where: {
        organizationId: actor.organizationId,
        status: 'active',
        deletedAt: null,
        roles: {
          none: { role: { level: FOUNDER_LEVEL } },
          some: { role: { permissions: { some: { permissionKey: 'conversation.read' } } } },
        },
        ...(f.kind === 'department' ? { departmentId: { in: [...f.departmentIds] } } : {}),
        ...(f.kind === 'branch' ? { branchId: f.branchId } : {}),
        ...(f.kind === 'own' || f.kind === 'team' ? { id: actor.userId } : {}),
      },
      select: {
        id: true,
        displayName: true,
        branchId: true,
        departmentId: true,
        department: { select: { name: true } },
      },
      orderBy: { displayName: 'asc' },
      take: 1000,
    });
    return users.map((u) => ({
      id: u.id,
      name: u.displayName,
      department: u.department?.name ?? null,
      branchId: u.branchId,
      departmentId: u.departmentId,
    }));
  }

  private async consultant(actor: StaffActor, id: string): Promise<Consultant & ConsultantOption> {
    const c = (await this.consultants(actor)).find((u) => u.id === id);
    if (!c)
      throw Problem.validation([
        { path: 'consultantId', message: 'Choose one of the consultants you may import for.' },
      ]);
    return c;
  }

  async names(actor: StaffActor, ids: (string | null)[]): Promise<Map<string, string>> {
    const want = [...new Set(ids.filter((x): x is string => Boolean(x)))];
    if (!want.length) return new Map();
    const [users, hidden] = await Promise.all([
      this.prisma.db.user.findMany({
        where: { id: { in: want } },
        select: { id: true, displayName: true },
      }),
      hiddenUserIds(this.prisma, actor),
    ]);
    return new Map(users.map((u) => [u.id, hidden.includes(u.id) ? MANAGEMENT : u.displayName]));
  }

  // ───────────── Options ─────────────

  private statuses(organizationId: string) {
    return this.prisma.db.clientStatus.findMany({
      where: { organizationId, deletedAt: null },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, name: true, color: true, closed: true, stage: true },
    });
  }

  private fields(organizationId: string) {
    return this.prisma.db.clientField.findMany({
      where: { organizationId, deletedAt: null },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, label: true, kind: true },
    });
  }

  /** Digits of the main WhatsApp number's country code (971 for +971 …), for local numbers. */
  async countryCode(organizationId: string): Promise<string | null> {
    // The same number new chats are opened on (mainAccount), else any of the business's numbers.
    const rows = await this.prisma.db.channelAccount.findMany({
      where: { organizationId, kind: 'wa_number', onBusinessApp: false },
      orderBy: [{ enabled: 'desc' }, { createdAt: 'asc' }],
      select: { displayPhone: true, phoneNumberId: true },
    });
    rows.sort((a, b) => Number(b.phoneNumberId !== null) - Number(a.phoneNumberId !== null));
    for (const n of rows) {
      const d = (n.displayPhone ?? '').replace(/\D/g, '');
      for (const cc of KNOWN_CODES) if (d.startsWith(cc)) return cc;
    }
    return null;
  }

  async options(actor: StaffActor): Promise<RegisterOptions> {
    const canImport = scopeFilter(actor, 'lead.import') !== null;
    const exp = scopeFilter(actor, 'lead.export');
    if (!canImport && !scopeFilter(actor, 'conversation.read')) throw Problem.forbidden();
    const [consultants, statuses, fields, countryCode] = await Promise.all([
      canImport ? this.consultants(actor) : Promise.resolve([]),
      this.statuses(actor.organizationId),
      this.fields(actor.organizationId),
      this.countryCode(actor.organizationId),
    ]);
    return {
      consultants: consultants.map((c) => ({ id: c.id, name: c.name, department: c.department })),
      statuses: statuses.map((s) => ({
        id: s.id,
        name: s.name,
        color: s.color as LabelColor,
        closed: s.closed,
      })),
      missingStatuses: REGISTER_STATUSES.filter((r) => !existingStatusFor(r, statuses)).map(
        (r) => r.name,
      ),
      details: REGISTER_DETAILS.map((d) => {
        const f = existingFieldFor(d, fields);
        return { column: d.column, fieldId: f?.id ?? null, label: f?.label ?? d.label };
      }),
      countryCode,
      can: {
        import: canImport,
        export: exp !== null,
        exportAll: exp?.kind === 'all',
        history: canImport,
      },
    };
  }

  // ───────────── Upload ─────────────

  async upload(
    actor: StaffActor,
    file: { buffer: Buffer; originalname: string; size: number },
  ): Promise<UploadedImport> {
    this.importScope(actor);
    if (file.size > IMPORT_MAX_BYTES)
      throw Problem.validation([{ path: 'file', message: 'The file is larger than 10 MB.' }]);
    const data = new Uint8Array(file.buffer);
    const fileName = file.originalname.slice(0, 200) || 'leads';
    const kind = sheetKind(fileName, data.subarray(0, 8));
    if (!kind)
      throw Problem.validation([
        { path: 'file', message: 'Choose an Excel (.xlsx or .xls) or CSV file.' },
      ]);
    let parsed: { headings: string[]; rows: RawRow[] };
    let date1904: boolean;
    try {
      const sheet = readSheet(kind, data);
      date1904 = sheet.date1904;
      parsed = dataRows(sheet.rows);
    } catch (e) {
      throw Problem.validation([
        {
          path: 'file',
          message: e instanceof SheetError ? e.message : 'This file could not be read.',
        },
      ]);
    }
    if (!parsed.headings.length || !parsed.rows.length)
      throw Problem.validation([
        { path: 'file', message: 'The file has no leads: put the headings in the first row.' },
      ]);
    if (parsed.rows.length > IMPORT_MAX_ROWS)
      throw Problem.validation([
        {
          path: 'file',
          message: `The file has ${String(parsed.rows.length)} rows; import up to ${String(IMPORT_MAX_ROWS)} at a time.`,
        },
      ]);
    const fileHash = sha256(data);
    const stored: StoredRows = { headings: parsed.headings, rows: parsed.rows, date1904 };
    const org = actor.organizationId;
    const before = await this.prisma.db.leadImport.findFirst({
      where: { organizationId: org, fileHash, status: 'done' },
      orderBy: { createdAt: 'desc' },
    });
    // Drafts nobody finished are not kept: they hold the file's personal data.
    await this.prisma.db.leadImport.deleteMany({
      where: {
        organizationId: org,
        status: 'draft',
        createdAt: { lt: new Date(Date.now() - 24 * 3600_000) },
      },
    });
    const user = await this.prisma.db.user.findUniqueOrThrow({
      where: { id: actor.userId },
      select: { branchId: true },
    });
    const row = await this.prisma.db.leadImport.create({
      data: {
        organizationId: org,
        branchId: user.branchId,
        fileName,
        fileKind: kind,
        fileHash,
        uploadedBy: actor.userId,
        rowsEnc: this.crypto.encrypt(JSON.stringify(stored), ROWS_CONTEXT),
        total: parsed.rows.length,
      },
    });
    const names = before ? await this.names(actor, [before.uploadedBy, before.consultantId]) : null;
    return {
      id: row.id,
      fileName,
      headings: parsed.headings,
      mapping: matchColumns(parsed.headings),
      rows: parsed.rows.length,
      sample: parsed.rows
        .slice(0, 5)
        .map((r) => parsed.headings.map((_h, i) => cellText(r.cells[i]) ?? '')),
      importedBefore: before
        ? {
            at: (before.completedAt ?? before.createdAt).toISOString(),
            by: names?.get(before.uploadedBy) ?? null,
            consultant: before.consultantId ? (names?.get(before.consultantId) ?? null) : null,
          }
        : null,
    };
  }

  private async draft(actor: StaffActor, id: string) {
    this.importScope(actor);
    const row = await this.prisma.db.leadImport.findFirst({
      where: { id, organizationId: actor.organizationId, uploadedBy: actor.userId },
    });
    if (!row) throw Problem.notFound();
    if (row.status !== 'draft' || !row.rowsEnc)
      throw Problem.conflict('This file was already imported. Upload it again to import more.');
    const stored = JSON.parse(this.crypto.decrypt(row.rowsEnc, ROWS_CONTEXT)) as StoredRows;
    return { row, stored };
  }

  // ───────────── Preview ─────────────

  private async analyse(
    actor: StaffActor,
    stored: StoredRows,
    s: ImportSettings,
  ): Promise<{ rows: Analysed[]; unknown: string[] }> {
    const org = actor.organizationId;
    for (const [col, idx] of Object.entries(s.mapping))
      if (idx !== null && idx >= stored.headings.length)
        throw Problem.validation([
          { path: `mapping.${col}`, message: 'Choose a column of the file.' },
        ]);
    if (s.mapping.mobile === null && s.mapping.email === null)
      throw Problem.validation([
        { path: 'mapping.mobile', message: 'Choose the column with the mobile number or email.' },
      ]);
    const statuses = await this.statuses(org);
    const mapped = new Set(Object.values(s.statusMap));
    if ([...mapped].some((id) => !statuses.some((st) => st.id === id)))
      throw Problem.validation([{ path: 'statusMap', message: 'Choose a status from the list.' }]);
    const parsed = stored.rows.map((r) =>
      parseRow(r, s.mapping, { countryCode: s.countryCode, date1904: stored.date1904 }),
    );
    const unknown = new Map<string, string>();
    const statusOf = (raw: string | null): { target: StatusTarget; unknown: boolean } => {
      const fallback = REGISTER_STATUSES[0] as RegisterStatus;
      if (!raw) {
        const ex = existingStatusFor(fallback, statuses);
        return { target: ex ? { id: ex.id } : { add: fallback }, unknown: false };
      }
      const key = normalizeKey(raw);
      const own = statuses.find((st) => normalizeKey(st.name) === key);
      if (own) return { target: { id: own.id }, unknown: false };
      const chosen = s.statusMap[key];
      if (chosen) return { target: { id: chosen }, unknown: false };
      const reg = registerStatusFor(raw);
      if (reg) {
        const ex = existingStatusFor(reg, statuses);
        return { target: ex ? { id: ex.id } : { add: reg }, unknown: false };
      }
      if (!unknown.has(key)) unknown.set(key, raw);
      return { target: { add: fallback }, unknown: true };
    };
    const matches = await this.findExisting(
      org,
      parsed.filter((p) => !p.errors.length),
    );
    const seenPhone = new Map<string, number>();
    const seenEmail = new Map<string, number>();
    const out = parsed.map((row): Analysed => {
      const st = statusOf(row.status);
      if (row.errors.length)
        return { row, state: 'invalid', status: st.target, unknownStatus: st.unknown, match: null };
      const firstPhone = row.mobileKey ? seenPhone.get(row.mobileKey) : undefined;
      const firstEmail = row.email ? seenEmail.get(row.email) : undefined;
      if (row.mobileKey && firstPhone === undefined) seenPhone.set(row.mobileKey, row.n);
      if (row.email && firstEmail === undefined) seenEmail.set(row.email, row.n);
      const inCrm =
        (row.mobileKey ? matches.byPhone.get(row.mobileKey) : undefined) ??
        (row.email ? matches.byEmail.get(row.email) : undefined);
      if (inCrm)
        return {
          row,
          state: 'duplicate',
          status: st.target,
          unknownStatus: st.unknown,
          match: inCrm,
        };
      const earlier = firstPhone ?? firstEmail;
      if (earlier !== undefined)
        return {
          row,
          state: 'duplicate',
          status: st.target,
          unknownStatus: st.unknown,
          match: {
            contactId: '',
            contactName: parsed.find((p) => p.n === earlier)?.name ?? '',
            holderId: s.consultantId,
            conversationId: null,
            statusId: null,
            statusName: null,
            on: firstPhone !== undefined ? 'mobile' : 'email',
            inFile: earlier,
          },
        };
      return { row, state: 'ready', status: st.target, unknownStatus: st.unknown, match: null };
    });
    return { rows: out, unknown: [...unknown.values()] };
  }

  /** People already in the CRM with one of these mobile numbers or emails, and who holds them. */
  private async findExisting(
    organizationId: string,
    rows: ParsedRow[],
  ): Promise<{ byPhone: Map<string, Match>; byEmail: Map<string, Match> }> {
    const phones = [...new Set(rows.flatMap((r) => (r.mobileKey ? [r.mobileKey] : [])))];
    const emails = [...new Set(rows.flatMap((r) => (r.email ? [r.email] : [])))];
    const phoneHashes = new Map(phones.map((p) => [sha256(p), p]));
    const emailHashes = new Map(emails.map((e) => [emailHash(e), e]));
    const chunks = <T>(xs: T[]) => {
      const out: T[][] = [];
      for (let i = 0; i < xs.length; i += 1000) out.push(xs.slice(i, i + 1000));
      return out;
    };
    const contactOf = new Map<string, { contactId: string; on: 'mobile' | 'email' }>();
    for (const part of chunks(phones)) {
      const ids = await this.prisma.db.contactIdentity.findMany({
        where: { organizationId, channel: 'whatsapp', waId: { in: part } },
        select: { waId: true, contactId: true },
        orderBy: { createdAt: 'asc' },
      });
      for (const i of ids)
        if (i.waId && !contactOf.has(`p:${i.waId}`))
          contactOf.set(`p:${i.waId}`, { contactId: i.contactId, on: 'mobile' });
    }
    for (const part of chunks([...phoneHashes.keys()])) {
      const leads = await this.prisma.db.leadIntake.findMany({
        where: { organizationId, phoneHash: { in: part }, contactId: { not: null } },
        select: { phoneHash: true, contactId: true },
        orderBy: { createdAt: 'asc' },
      });
      for (const l of leads) {
        const p = l.phoneHash ? phoneHashes.get(l.phoneHash) : undefined;
        if (p && l.contactId && !contactOf.has(`p:${p}`))
          contactOf.set(`p:${p}`, { contactId: l.contactId, on: 'mobile' });
      }
    }
    for (const part of chunks([...emailHashes.keys()])) {
      const [contacts, leads] = await Promise.all([
        this.prisma.db.contact.findMany({
          where: { organizationId, emailHash: { in: part }, deletedAt: null },
          select: { emailHash: true, id: true },
        }),
        this.prisma.db.leadIntake.findMany({
          where: { organizationId, emailHash: { in: part }, contactId: { not: null } },
          select: { emailHash: true, contactId: true },
          orderBy: { createdAt: 'asc' },
        }),
      ]);
      for (const c of [
        ...contacts.map((c) => ({ h: c.emailHash, id: c.id })),
        ...leads.map((l) => ({ h: l.emailHash, id: l.contactId })),
      ]) {
        const e = c.h ? emailHashes.get(c.h) : undefined;
        if (e && c.id && !contactOf.has(`e:${e}`))
          contactOf.set(`e:${e}`, { contactId: c.id, on: 'email' });
      }
    }
    const contactIds = [...new Set([...contactOf.values()].map((v) => v.contactId))];
    const info = new Map<string, Omit<Match, 'on' | 'inFile'>>();
    for (const part of chunks(contactIds)) {
      const contacts = await this.prisma.db.contact.findMany({
        where: { id: { in: part }, organizationId },
        select: {
          id: true,
          displayName: true,
          ownerId: true,
          mergedIntoId: true,
          statusId: true,
          status: { select: { name: true, deletedAt: true } },
          conversations: {
            where: { channelAccount: { onBusinessApp: false } },
            select: { id: true, assigneeId: true },
            orderBy: { lastMessageAt: { sort: 'desc', nulls: 'last' } },
          },
        },
      });
      const leads = await this.prisma.db.leadIntake.findMany({
        where: { organizationId, contactId: { in: part }, assigneeId: { not: null } },
        select: { contactId: true, assigneeId: true },
        orderBy: { createdAt: 'desc' },
      });
      for (const c of contacts) {
        const conv = c.conversations.find((x) => x.assigneeId) ?? c.conversations[0];
        info.set(c.id, {
          contactId: c.id,
          contactName: c.displayName,
          holderId:
            conv?.assigneeId ??
            c.ownerId ??
            leads.find((l) => l.contactId === c.id)?.assigneeId ??
            null,
          conversationId: conv?.id ?? null,
          statusId: c.status && !c.status.deletedAt ? c.statusId : null,
          statusName: c.status && !c.status.deletedAt ? c.status.name : null,
        });
      }
    }
    const byPhone = new Map<string, Match>();
    const byEmail = new Map<string, Match>();
    for (const [k, v] of contactOf) {
      const i = info.get(v.contactId);
      if (!i) continue;
      const m: Match = { ...i, on: v.on, inFile: null };
      if (k.startsWith('p:')) byPhone.set(k.slice(2), m);
      else byEmail.set(k.slice(2), m);
    }
    return { byPhone, byEmail };
  }

  async preview(actor: StaffActor, id: string, s: ImportSettings): Promise<ImportPreview> {
    const { stored } = await this.draft(actor, id);
    const consultant = await this.consultant(actor, s.consultantId);
    const { rows, unknown } = await this.analyse(actor, stored, s);
    await this.prisma.db.leadImport.update({
      where: { id },
      data: { consultantId: consultant.id, settings: settingsJson(s) },
    });
    const statusNames = new Map(
      (await this.statuses(actor.organizationId)).map((st) => [st.id, st.name]),
    );
    const names = await this.names(
      actor,
      rows.map((r) => r.match?.holderId ?? null),
    );
    const view: PreviewRow[] = rows.map((a) => ({
      row: a.row.n,
      state: a.state,
      name: a.row.name,
      mobile: a.row.mobile,
      email: a.row.email,
      leadDate: a.row.leadDate,
      budget: a.row.budget,
      status: a.unknownStatus
        ? a.row.status
        : a.status && 'id' in a.status
          ? (statusNames.get(a.status.id) ?? null)
          : (a.status?.add.name ?? null),
      interest: a.row.interest,
      errors: a.row.errors,
      existing: a.match
        ? {
            contactName: a.match.contactName,
            consultant: a.match.holderId ? (names.get(a.match.holderId) ?? null) : null,
            status: a.match.statusName,
            on: a.match.on,
            inFile: a.match.inFile,
          }
        : null,
    }));
    const count = (st: string) => rows.filter((r) => r.state === st).length;
    return {
      rows: view,
      counts: {
        total: rows.length,
        ready: count('ready'),
        duplicate: count('duplicate'),
        invalid: count('invalid'),
      },
      unknownStatuses: unknown,
      consultant: { id: consultant.id, name: consultant.name, department: consultant.department },
    };
  }

  // ───────────── Import ─────────────

  /** Adds the register statuses and client details the CRM does not have yet (by name). */
  private async ensureSetup(
    actor: StaffActor,
    needed: RegisterStatus[],
  ): Promise<{ statusIds: Map<string, string>; fieldIds: Map<RegisterDetailColumn, string> }> {
    const org = actor.organizationId;
    return this.prisma.db.$transaction(async (tx) => {
      const statuses = await tx.clientStatus.findMany({
        where: { organizationId: org, deletedAt: null },
        select: { id: true, name: true, position: true },
      });
      const statusIds = new Map<string, string>();
      const added: string[] = [];
      let pos = Math.max(-1, ...statuses.map((st) => st.position)) + 1;
      for (const reg of needed) {
        if (statusIds.has(reg.name)) continue;
        const ex = existingStatusFor(reg, statuses);
        if (ex) {
          statusIds.set(reg.name, ex.id);
          continue;
        }
        const row = await tx.clientStatus.create({
          data: {
            organizationId: org,
            name: reg.name,
            color: reg.color,
            stage: reg.stage,
            closed: reg.stage === 'won' || reg.stage === 'lost',
            position: pos++,
            createdBy: actor.userId,
          },
        });
        statuses.push({ id: row.id, name: row.name, position: row.position });
        statusIds.set(reg.name, row.id);
        added.push(reg.name);
      }
      if (added.length)
        await this.audit.recordIn(tx, {
          organizationId: org,
          action: 'client_status.preset_added',
          actorId: actor.userId,
          impersonatorId: actor.impersonatorId,
          entityType: 'organization',
          entityId: org,
          metadata: { preset: 'lead_register', names: added },
        });
      const fields = await tx.clientField.findMany({
        where: { organizationId: org, deletedAt: null },
        select: { id: true, label: true, position: true },
      });
      const fieldIds = new Map<RegisterDetailColumn, string>();
      let fpos = Math.max(-1, ...fields.map((f) => f.position)) + 1;
      const addedFields: string[] = [];
      for (const d of REGISTER_DETAILS) {
        const ex = existingFieldFor(d, fields);
        if (ex) {
          fieldIds.set(d.column, ex.id);
          continue;
        }
        const f = await tx.clientField.create({
          data: {
            organizationId: org,
            label: d.label,
            kind: 'text',
            onCard: d.onCard,
            position: fpos++,
            createdBy: actor.userId,
          },
        });
        fieldIds.set(d.column, f.id);
        addedFields.push(d.label);
      }
      if (addedFields.length)
        await this.audit.recordIn(tx, {
          organizationId: org,
          action: 'client_field.preset_added',
          actorId: actor.userId,
          impersonatorId: actor.impersonatorId,
          entityType: 'organization',
          entityId: org,
          metadata: { preset: 'lead_register', labels: addedFields },
        });
      return { statusIds, fieldIds };
    });
  }

  /** Which client detail holds each register column (null: not in the CRM yet). */
  async detailIds(organizationId: string): Promise<Map<RegisterDetailColumn, string | null>> {
    const fields = await this.fields(organizationId);
    return new Map(
      REGISTER_DETAILS.map((d) => [d.column, existingFieldFor(d, fields)?.id ?? null]),
    );
  }

  /** The register's client details for the business's ids, also used by manual leads. */
  async setupForLeads(actor: StaffActor) {
    return this.ensureSetup(actor, []);
  }

  async commit(actor: StaffActor, id: string, body: ImportCommit): Promise<ImportSummary> {
    const { row: imp, stored } = await this.draft(actor, id);
    const consultant = await this.consultant(actor, body.consultantId);
    const { rows, unknown } = await this.analyse(actor, stored, body);
    if (unknown.length)
      throw Problem.validation([
        {
          path: 'statusMap',
          message: `Choose a status for ${unknown.map((u) => `“${u}”`).join(', ')}.`,
        },
      ]);
    // One import at a time: the draft is taken before anything is written.
    const taken = await this.prisma.db.leadImport.updateMany({
      where: { id, status: 'draft' },
      data: { status: 'running', consultantId: consultant.id, settings: settingsJson(body) },
    });
    if (!taken.count) throw Problem.conflict('This file is already being imported.');
    try {
      // The register's statuses all join the business's list (equivalent ones are reused).
      const setup = await this.ensureSetup(actor, [...REGISTER_STATUSES]);
      const statusId = (t: StatusTarget | null) =>
        !t ? null : 'id' in t ? t.id : (setup.statusIds.get(t.add.name) ?? null);
      const stages = new Map(
        (await this.statuses(actor.organizationId)).map((st) => [st.id, st.stage]),
      );
      const account = await this.mainAccount(actor.organizationId, consultant.departmentId);
      const counts = { imported: 0, updated: 0, separate: 0, duplicates: 0, skipped: 0, failed: 0 };
      const failed: { row: number; reason: string }[] = [];
      const ctx: RowContext = {
        actor,
        consultant,
        account,
        importId: id,
        fileName: imp.fileName,
        fieldIds: setup.fieldIds,
        stages,
        replaceStatus: body.replaceStatus,
      };
      const work: { a: Analysed; action: 'new' | 'update' | 'separate' }[] = [];
      for (const a of rows) {
        if (a.state === 'invalid') {
          counts.failed++;
          failed.push({ row: a.row.n, reason: a.row.errors.join(' ') });
        } else if (a.state === 'ready') work.push({ a, action: 'new' });
        else {
          // Duplicates found; the ones not updated or added as an opportunity are skipped.
          counts.duplicates++;
          const act = body.actions[String(a.row.n)] ?? 'skip';
          if (act === 'skip' || a.match?.inFile !== null) counts.skipped++;
          else work.push({ a, action: act });
        }
      }
      for (let i = 0; i < work.length; i += 50) {
        const chunk = work.slice(i, i + 50);
        const run = (items: typeof chunk) =>
          this.prisma.db.$transaction(
            async (tx) => {
              for (const w of items)
                await this.applyRow(tx, ctx, w.a, w.action, statusId(w.a.status));
            },
            { timeout: 60_000 },
          );
        try {
          await run(chunk);
          for (const w of chunk) countAction(counts, w.action);
        } catch {
          // Find the row at fault: the others still go in, one at a time.
          for (const w of chunk) {
            try {
              await run([w]);
              countAction(counts, w.action);
            } catch (e) {
              counts.failed++;
              failed.push({
                row: w.a.row.n,
                reason: e instanceof Problem && e.detail ? e.detail : 'Could not be saved.',
              });
            }
          }
        }
      }
      failed.sort((a, b) => a.row - b.row);
      const byRow = new Map(stored.rows.map((r) => [r.n, r]));
      const failedRows = failed.map((f) => ({
        row: f.row,
        cells: stored.headings.map((_h, ci) => cellText(byRow.get(f.row)?.cells[ci] as Cell) ?? ''),
        reason: f.reason,
      }));
      const done = await this.prisma.db.$transaction(async (tx) => {
        const r = await tx.leadImport.update({
          where: { id },
          data: {
            status: 'done',
            rowsEnc: null,
            total: rows.length,
            ...counts,
            failedEnc: failedRows.length
              ? this.crypto.encrypt(
                  JSON.stringify({ headings: stored.headings, rows: failedRows }),
                  FAILED_CONTEXT,
                )
              : null,
            completedAt: new Date(),
          },
        });
        await this.audit.recordIn(tx, {
          organizationId: actor.organizationId,
          action: 'lead.imported',
          actorId: actor.userId,
          impersonatorId: actor.impersonatorId,
          entityType: 'lead_import',
          entityId: id,
          metadata: {
            fileName: imp.fileName,
            consultantId: consultant.id,
            total: rows.length,
            ...counts,
          },
        });
        const given = counts.imported + counts.separate;
        if (given && consultant.id !== actor.userId)
          await tx.staffNotice.create({
            data: {
              organizationId: actor.organizationId,
              userId: consultant.id,
              kind: 'leads_imported',
              title: `${String(given)} ${given === 1 ? 'lead was' : 'leads were'} added for you`,
              body: `From ${imp.fileName}`.slice(0, 500),
              url: `/my-leads?import=${id}`,
              fromUserId: actor.userId,
            },
          });
        return r;
      });
      return (await this.summaries(actor, [done]))[0] as ImportSummary;
    } catch (e) {
      // Nothing half-finished stays "running": the rows already in are kept (each is complete)
      // and the file can be imported again, which finds them as duplicates.
      await this.prisma.db.leadImport.updateMany({
        where: { id, status: 'running' },
        data: { status: 'draft' },
      });
      throw e;
    }
  }

  /** The number new chats open on: the main number of the consultant's department, or the oldest. */
  /** The number new lead chats are opened on, by the consultant's department first. */
  async mainAccount(organizationId: string, departmentId: string | null) {
    const rows = await this.prisma.db.channelAccount.findMany({
      where: {
        organizationId,
        kind: 'wa_number',
        onBusinessApp: false,
        enabled: true,
        phoneNumberId: { not: null },
      },
      orderBy: { createdAt: 'asc' },
    });
    return rows.find((r) => departmentId && r.departmentId === departmentId) ?? rows[0] ?? null;
  }

  private details(row: ParsedRow, extra: Record<string, unknown> = {}): Uint8Array<ArrayBuffer> {
    return this.crypto.encrypt(
      JSON.stringify({
        name: row.name,
        phone: row.mobile,
        email: row.email,
        currentBusiness: row.currentBusiness,
        experience: row.experience,
        interest: row.interest,
        budget: row.budget,
        status: row.status,
        ...extra,
      }),
      LEAD_INTAKE_DETAILS_CONTEXT,
    );
  }

  private fieldsFor(
    ctx: { fieldIds: Map<RegisterDetailColumn, string> },
    row: Pick<ParsedRow, 'currentBusiness' | 'experience' | 'interest'>,
  ): Record<string, string> {
    const out: Record<string, string> = {};
    for (const col of ['currentBusiness', 'experience', 'interest'] as const) {
      const id = ctx.fieldIds.get(col);
      const v = row[col];
      if (id && v) out[id] = v;
    }
    return out;
  }

  private async applyRow(
    tx: Tx,
    ctx: RowContext,
    a: Analysed,
    action: 'new' | 'update' | 'separate',
    statusId: string | null,
  ): Promise<void> {
    if (action === 'new') {
      await this.createLead(tx, ctx, a.row, statusId, `import:${ctx.importId}:${String(a.row.n)}`);
      return;
    }
    const m = a.match;
    if (!m?.contactId) return;
    if (action === 'update') await this.updateExisting(tx, ctx, a.row, m, statusId);
    else await this.addOpportunity(tx, ctx, a.row, m, `import:${ctx.importId}:${String(a.row.n)}`);
  }

  /**
   * A brand-new lead: the client (with their WhatsApp identity, so their messages find them), a
   * chat on the main number held by the consultant, the status, details and budget, and the lead
   * with its history. Also used for a lead typed in by hand.
   */
  async createLead(
    tx: Tx,
    ctx: RowContext,
    row: ParsedRow,
    statusId: string | null,
    sourceRef: string,
    source: 'import' | 'manual' = 'import',
  ): Promise<{ intakeId: string; contactId: string; conversationId: string | null }> {
    const org = ctx.actor.organizationId;
    const who = ctx.consultant;
    const now = new Date();
    const display = row.name ?? (row.mobileKey ? `+${row.mobileKey}` : (row.email ?? 'Lead'));
    let contactId: string;
    let conversationId: string | null = null;
    let existingHolder: string | null = null;
    const account = ctx.account;
    if (row.mobileKey && account?.phoneNumberId) {
      // The same lock the webhook filing takes, so a message arriving now never makes a second contact.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${account.phoneNumberId}))::text AS locked`;
      contactId = await resolveContact(tx, account, {
        bsuid: undefined,
        parentBsuid: undefined,
        waId: row.mobileKey,
        username: undefined,
        profileName: undefined,
      });
      const found = await tx.conversation.findUnique({
        where: { channelAccountId_contactId: { channelAccountId: account.id, contactId } },
      });
      const conv =
        found ??
        (await tx.conversation.create({
          data: {
            organizationId: org,
            branchId: account.branchId,
            channelAccountId: account.id,
            contactId,
            departmentId: account.departmentId,
            assigneeId: who.id,
            lastMessagePreview: source === 'import' ? 'Imported lead' : 'New lead',
          },
        }));
      conversationId = conv.id;
      existingHolder = conv.assigneeId === who.id ? null : conv.assigneeId;
      if (found && !found.assigneeId)
        await tx.conversation.update({
          where: { id: conv.id },
          data: { assigneeId: who.id, version: { increment: 1 } },
        });
      if (!found || !found.assigneeId)
        await recordAssignment(tx, {
          organizationId: org,
          conversationId: conv.id,
          from: null,
          to: who.id,
          by: ctx.actor.userId,
          method: 'import',
        });
    } else {
      const c = await tx.contact.create({
        data: {
          organizationId: org,
          branchId: account?.branchId ?? who.branchId,
          displayName: display,
          ...(row.mobileKey
            ? {
                identities: {
                  create: {
                    organizationId: org,
                    channel: 'whatsapp',
                    waId: row.mobileKey,
                    phoneE164: `+${row.mobileKey}`,
                  },
                },
              }
            : {}),
        },
      });
      contactId = c.id;
    }
    // A customer someone else already holds stays theirs (found between the preview and now).
    const holder = existingHolder ?? who.id;
    const contact = await tx.contact.findUniqueOrThrow({ where: { id: contactId } });
    const fields = { ...(contact.fields as Record<string, string>), ...this.fieldsFor(ctx, row) };
    const statusChanges = statusId && contact.statusId !== statusId && !existingHolder;
    await tx.contact.update({
      where: { id: contactId },
      data: {
        displayName: existingHolder ? contact.displayName : display,
        ownerId: contact.ownerId ?? holder,
        fields,
        ...(row.budget !== null && !existingHolder
          ? { dealValueMinor: BigInt(budgetMinor(row.budget) ?? 0), dealCurrency: 'AED' }
          : {}),
        ...(row.email && !contact.emailEnc
          ? {
              emailEnc: this.crypto.encrypt(row.email, EMAIL_CONTEXT),
              emailHash: emailHash(row.email),
            }
          : {}),
        ...(statusChanges ? { statusId, statusChangedAt: now } : {}),
        version: { increment: 1 },
      },
    });
    if (statusChanges)
      await tx.clientStatusChange.create({
        data: {
          organizationId: org,
          contactId,
          fromStatusId: contact.statusId,
          toStatusId: statusId,
          toStage: ctx.stages.get(statusId) ?? null,
          consultantId: holder,
          changedBy: ctx.actor.userId,
        },
      });
    const intake = await tx.leadIntake.create({
      data: {
        organizationId: org,
        source,
        sourceRef,
        contactId,
        conversationId,
        channelAccountId: account?.id ?? null,
        facts: {
          ...emptyFacts(source),
          channelAccountId: account?.id ?? null,
          existingCustomer: Boolean(existingHolder),
          ...(source === 'import' ? { importId: ctx.importId, fileName: ctx.fileName } : {}),
        },
        detailsEnc: this.details(row),
        emailHash: row.email ? emailHash(row.email) : null,
        phoneHash: row.mobileKey ? sha256(row.mobileKey) : null,
        status: 'assigned',
        stage: 'manual',
        method: source,
        departmentId: who.departmentId,
        assigneeId: holder,
        assignedAt: now,
        pastAssigneeIds: [holder],
        reason: source === 'import' ? `Imported from ${ctx.fileName}` : 'Added by hand',
        leadDate: row.leadDate ? new Date(`${row.leadDate}T00:00:00Z`) : null,
        importId: source === 'import' ? ctx.importId : null,
        // One notice for the whole file instead of one per lead.
        notifiedAt: now,
      },
    });
    await tx.leadAssignmentEvent.create({
      data: {
        organizationId: org,
        intakeId: intake.id,
        conversationId,
        fromUserId: null,
        toUserId: holder,
        byUserId: ctx.actor.userId,
        method: source,
        reason: source === 'import' ? `Imported from ${ctx.fileName}` : null,
      },
    });
    return { intakeId: intake.id, contactId, conversationId };
  }

  /**
   * "Update": the file's details, budget and email replace what the CRM has, blanks in the file
   * never erase anything, the status changes only when asked, and the customer stays with whoever
   * holds them. Notes and messages are never touched.
   */
  private async updateExisting(
    tx: Tx,
    ctx: RowContext,
    row: ParsedRow,
    m: Match,
    statusId: string | null,
  ): Promise<void> {
    const org = ctx.actor.organizationId;
    const c = await tx.contact.findUniqueOrThrow({ where: { id: m.contactId } });
    const diff: Record<string, { from: string | null; to: string | null }> = {};
    const fields = { ...(c.fields as Record<string, string>) };
    for (const [fid, v] of Object.entries(this.fieldsFor(ctx, row))) {
      if (fields[fid] !== v) diff[`field:${fid}`] = { from: fields[fid] ?? null, to: v };
      fields[fid] = v;
    }
    const data: Prisma.ContactUncheckedUpdateInput = {};
    if (row.name && row.name !== c.displayName) {
      diff.displayName = { from: c.displayName, to: row.name };
      data.displayName = row.name;
    }
    if (row.budget !== null) {
      const minor = BigInt(budgetMinor(row.budget) ?? 0);
      if (c.dealValueMinor !== minor || c.dealCurrency !== 'AED') {
        diff['deal.value'] = { from: c.dealValueMinor?.toString() ?? null, to: minor.toString() };
        data.dealValueMinor = minor;
        data.dealCurrency = 'AED';
      }
    }
    if (row.email && c.emailHash !== emailHash(row.email)) {
      diff.email = { from: c.emailHash ? 'set' : null, to: 'set' };
      data.emailEnc = this.crypto.encrypt(row.email, EMAIL_CONTEXT);
      data.emailHash = emailHash(row.email);
    }
    const holder = m.holderId ?? ctx.consultant.id;
    const statusChanges = ctx.replaceStatus && statusId && statusId !== c.statusId;
    if (statusChanges) {
      diff.statusId = { from: c.statusId, to: statusId };
      data.statusId = statusId;
      data.statusChangedAt = new Date();
    }
    if (!c.ownerId && !m.holderId) data.ownerId = ctx.consultant.id;
    await tx.contact.update({
      where: { id: c.id },
      data: { ...data, fields, version: { increment: 1 } },
    });
    if (statusChanges)
      await tx.clientStatusChange.create({
        data: {
          organizationId: org,
          contactId: c.id,
          fromStatusId: c.statusId,
          toStatusId: statusId,
          toStage: ctx.stages.get(statusId) ?? null,
          consultantId: holder,
          changedBy: ctx.actor.userId,
        },
      });
    if (row.leadDate) {
      const latest = await tx.leadIntake.findFirst({
        where: { organizationId: org, contactId: c.id, leadDate: null },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      if (latest)
        await tx.leadIntake.update({
          where: { id: latest.id },
          data: { leadDate: new Date(`${row.leadDate}T00:00:00Z`) },
        });
    }
    await this.claimIfUnheld(tx, ctx, m);
    await this.audit.recordIn(tx, {
      organizationId: org,
      action: 'contact.updated',
      actorId: ctx.actor.userId,
      impersonatorId: ctx.actor.impersonatorId,
      entityType: 'contact',
      entityId: c.id,
      diff,
      metadata: { importId: ctx.importId, row: row.n },
    });
  }

  /** A customer nobody holds goes to the chosen consultant (that is not taking them from anyone). */
  private async claimIfUnheld(tx: Tx, ctx: RowContext, m: Match): Promise<void> {
    if (m.holderId || !m.conversationId) return;
    const conv = await tx.conversation.findUnique({ where: { id: m.conversationId } });
    if (!conv || conv.assigneeId) return;
    await tx.conversation.update({
      where: { id: conv.id },
      data: { assigneeId: ctx.consultant.id, version: { increment: 1 } },
    });
    await recordAssignment(tx, {
      organizationId: ctx.actor.organizationId,
      conversationId: conv.id,
      from: null,
      to: ctx.consultant.id,
      by: ctx.actor.userId,
      method: 'import',
    });
  }

  /**
   * "Separate opportunity": another lead for the same customer with this row's interest and
   * budget, kept by whoever already holds the customer (never moved to another consultant).
   */
  private async addOpportunity(
    tx: Tx,
    ctx: RowContext,
    row: ParsedRow,
    m: Match,
    sourceRef: string,
  ): Promise<void> {
    const org = ctx.actor.organizationId;
    const holder = m.holderId ?? ctx.consultant.id;
    const repeatOf = await tx.leadIntake.findFirst({
      where: { organizationId: org, contactId: m.contactId },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    const holderUser = await tx.user.findUnique({
      where: { id: holder },
      select: { departmentId: true },
    });
    const now = new Date();
    const intake = await tx.leadIntake.create({
      data: {
        organizationId: org,
        source: 'import',
        sourceRef,
        contactId: m.contactId,
        conversationId: m.conversationId,
        channelAccountId: null,
        facts: {
          ...emptyFacts('import'),
          existingCustomer: true,
          importId: ctx.importId,
          fileName: ctx.fileName,
        },
        detailsEnc: this.details(row, { separateOpportunity: true }),
        emailHash: row.email ? emailHash(row.email) : null,
        phoneHash: row.mobileKey ? sha256(row.mobileKey) : null,
        status: 'assigned',
        repeatOfId: repeatOf?.id ?? null,
        stage: 'manual',
        method: 'import',
        departmentId: holderUser?.departmentId ?? null,
        assigneeId: holder,
        assignedAt: now,
        pastAssigneeIds: [holder],
        reason: `Separate opportunity, imported from ${ctx.fileName}`,
        leadDate: row.leadDate ? new Date(`${row.leadDate}T00:00:00Z`) : null,
        importId: ctx.importId,
        notifiedAt: now,
      },
    });
    await tx.leadAssignmentEvent.create({
      data: {
        organizationId: org,
        intakeId: intake.id,
        conversationId: m.conversationId,
        fromUserId: null,
        toUserId: holder,
        byUserId: ctx.actor.userId,
        method: 'import',
        reason: 'Separate opportunity for an existing customer',
      },
    });
    await this.claimIfUnheld(tx, ctx, m);
  }

  // ───────────── History ─────────────

  private async summaries(
    actor: StaffActor,
    rows: Prisma.LeadImportGetPayload<object>[],
  ): Promise<ImportSummary[]> {
    const names = await this.names(
      actor,
      rows.flatMap((r) => [r.uploadedBy, r.consultantId]),
    );
    return rows.map((r) => ({
      id: r.id,
      fileName: r.fileName,
      uploadedBy: names.get(r.uploadedBy) ?? null,
      consultant: r.consultantId ? (names.get(r.consultantId) ?? null) : null,
      at: (r.completedAt ?? r.createdAt).toISOString(),
      total: r.total,
      imported: r.imported,
      updated: r.updated,
      separate: r.separate,
      duplicates: r.duplicates,
      skipped: r.skipped,
      failed: r.failed,
    }));
  }

  private historyScope(actor: StaffActor): Prisma.LeadImportWhereInput {
    const f = this.importScope(actor);
    const base = { organizationId: actor.organizationId, status: 'done' };
    if (f.kind === 'all') return base;
    if (f.kind === 'branch') return { ...base, branchId: f.branchId };
    return { ...base, uploadedBy: actor.userId };
  }

  async history(
    actor: StaffActor,
    page: number,
  ): Promise<{ rows: ImportSummary[]; more: boolean }> {
    const take = 30;
    const rows = await this.prisma.db.leadImport.findMany({
      where: this.historyScope(actor),
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * take,
      take: take + 1,
    });
    return { rows: await this.summaries(actor, rows.slice(0, take)), more: rows.length > take };
  }

  async failedRows(
    actor: StaffActor,
    id: string,
  ): Promise<{
    fileName: string;
    headings: string[];
    rows: { row: number; cells: string[]; reason: string }[];
  }> {
    const r = await this.prisma.db.leadImport.findFirst({
      where: { ...this.historyScope(actor), id },
    });
    if (!r) throw Problem.notFound();
    const data = r.failedEnc
      ? (JSON.parse(this.crypto.decrypt(r.failedEnc, FAILED_CONTEXT)) as {
          headings: string[];
          rows: { row: number; cells: string[]; reason: string }[];
        })
      : { headings: [], rows: [] };
    await this.audit.record({
      organizationId: actor.organizationId,
      action: 'lead.import_failed_downloaded',
      actorId: actor.userId,
      impersonatorId: actor.impersonatorId,
      entityType: 'lead_import',
      entityId: r.id,
      metadata: { rows: data.rows.length },
    });
    return { fileName: r.fileName, ...data };
  }
}

export interface RowContext {
  actor: StaffActor;
  consultant: Consultant;
  account: Prisma.ChannelAccountGetPayload<object> | null;
  importId: string;
  fileName: string;
  fieldIds: Map<RegisterDetailColumn, string>;
  stages: Map<string, string>;
  replaceStatus: boolean;
}

function countAction(
  counts: { imported: number; updated: number; separate: number },
  action: 'new' | 'update' | 'separate',
): void {
  if (action === 'new') counts.imported++;
  else if (action === 'update') counts.updated++;
  else counts.separate++;
}

function settingsJson(s: ImportSettings): Prisma.InputJsonObject {
  return {
    mapping: s.mapping,
    countryCode: s.countryCode,
    statusMap: s.statusMap,
  };
}

/** Country calling codes, longest first, for reading the main number's country. */
const KNOWN_CODES = [
  '971',
  '966',
  '974',
  '973',
  '968',
  '965',
  '962',
  '961',
  '964',
  '963',
  '967',
  '970',
  '972',
  '880',
  '977',
  '994',
  '995',
  '998',
  '996',
  '992',
  '993',
  '960',
  '234',
  '254',
  '255',
  '256',
  '251',
  '212',
  '213',
  '216',
  '218',
  '249',
  '20',
  '27',
  '44',
  '49',
  '33',
  '39',
  '34',
  '31',
  '41',
  '43',
  '46',
  '47',
  '45',
  '48',
  '90',
  '91',
  '92',
  '93',
  '94',
  '95',
  '98',
  '60',
  '61',
  '62',
  '63',
  '64',
  '65',
  '66',
  '81',
  '82',
  '84',
  '86',
  '1',
  '7',
];
