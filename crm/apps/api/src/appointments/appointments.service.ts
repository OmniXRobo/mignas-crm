import { Injectable } from '@nestjs/common';
import type { Prisma } from '@flydesk/db';
import {
  type AppointmentKind,
  type AppointmentPerson,
  type appointmentInputSchema,
  type appointmentListQuerySchema,
  type appointmentPatchSchema,
  type AppointmentSettingsInput,
  type AppointmentSettingsView,
  type AppointmentStatus,
  type AppointmentView,
  LINK_KINDS,
  type ReminderState,
  scopeFilter,
  templateForm,
  type TemplateComponent,
} from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { InboxService } from '../inbox/inbox.service.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { visibleUsers } from '../users/founder-privacy.js';

export const ALERT_PHONE_CONTEXT = 'user.alert_phone';
export const DEFAULT_LEAD_MINUTES = 30;
/** Roles at this level or above (lower number) can join as manager. */
const MANAGER_LEVEL = 2;
/** An alarm keeps ringing until this long after the start. */
const ALARM_AFTER_MS = 15 * 60_000;
const LIST_LIMIT = 200;

type Input = z.output<typeof appointmentInputSchema>;
type Patch = z.output<typeof appointmentPatchSchema>;
type ListQuery = z.output<typeof appointmentListQuerySchema>;
type Row = Prisma.AppointmentGetPayload<{
  include: {
    conversation: {
      select: {
        assigneeId: true;
        departmentId: true;
        branchId: true;
        channelAccount: { select: { onBusinessApp: true; ownerUserId: true } };
        contact: {
          select: {
            id: true;
            displayName: true;
            identities: { select: { channel: true; phoneE164: true } };
          };
        };
      };
    };
  };
}>;

const INCLUDE = {
  conversation: {
    select: {
      assigneeId: true,
      departmentId: true,
      branchId: true,
      channelAccount: { select: { onBusinessApp: true, ownerUserId: true } },
      contact: {
        select: {
          id: true,
          displayName: true,
          identities: { select: { channel: true, phoneE164: true } },
        },
      },
    },
  },
} as const;

function state(
  enabled: boolean,
  at: Date | null,
  error: string | null,
): { state: ReminderState; at: string | null; error: string | null } {
  if (!enabled) return { state: 'off', at: null, error: null };
  if (error) return { state: 'failed', at: at?.toISOString() ?? null, error };
  return at
    ? { state: 'sent', at: at.toISOString(), error: null }
    : { state: 'waiting', at: null, error: null };
}

/**
 * Appointments with clients (ADR 0045): a consultant books a call or meeting from a chat, in the
 * client's own time zone, optionally with a manager. Before it starts the consultant and the
 * manager are alerted, the client gets a WhatsApp reminder, and the manager a message on their own
 * WhatsApp (AppointmentRemindersService).
 */
@Injectable()
export class AppointmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly inbox: InboxService,
    private readonly crypto: FieldCrypto,
  ) {}

  async leadMinutes(organizationId: string): Promise<number> {
    const s = await this.prisma.db.appointmentSettings.findUnique({
      where: { organizationId },
      select: { leadMinutes: true },
    });
    return s?.leadMinutes ?? DEFAULT_LEAD_MINUTES;
  }

  private async views(actor: StaffActor, rows: Row[]): Promise<AppointmentView[]> {
    const names = await this.inbox.names(
      actor,
      rows.flatMap((r) => [r.ownerId, r.managerId]),
    );
    const lead = await this.leadMinutes(actor.organizationId);
    const person = (id: string | null) => {
      const name = id ? names.get(id) : undefined;
      return id && name !== undefined ? { id, name } : null;
    };
    return rows.map((r) => ({
      id: r.id,
      conversationId: r.conversationId,
      contact: {
        id: r.conversation.contact.id,
        name: r.conversation.contact.displayName,
        phone:
          r.conversation.contact.identities.find((i) => i.channel === 'whatsapp')?.phoneE164 ??
          null,
      },
      owner: person(r.ownerId),
      manager: person(r.managerId),
      startsAt: r.startsAt.toISOString(),
      durationMin: r.durationMin,
      customerTimeZone: r.customerTimeZone,
      kind: r.kind as AppointmentKind,
      joinUrl: r.joinUrl,
      place: r.place,
      note: r.note,
      status: r.status as AppointmentStatus,
      remindCustomer: r.remindCustomer,
      customerReminder: state(r.remindCustomer, r.customerReminderAt, r.customerReminderError),
      managerMessage: state(Boolean(r.managerId), r.managerMessageAt, r.managerMessageError),
      leadMinutes: lead,
      can: { edit: this.canEdit(actor, r) },
    }));
  }

  private canEdit(actor: StaffActor, r: Row): boolean {
    if (r.ownerId === actor.userId) return true;
    return this.inbox.allowed(actor, 'conversation.assign', r.conversation);
  }

  /** Appointments on chats the viewer can see, plus any they hold or join. */
  async list(actor: StaffActor, q: ListQuery): Promise<AppointmentView[]> {
    const visible = this.inbox.where(actor, 'conversation.read');
    const and: Prisma.AppointmentWhereInput[] = [
      { organizationId: actor.organizationId },
      {
        OR: [{ conversation: visible }, { ownerId: actor.userId }, { managerId: actor.userId }],
      },
    ];
    if (q.conversationId) and.push({ conversationId: q.conversationId });
    if (q.mine === 'true')
      and.push({ OR: [{ ownerId: actor.userId }, { managerId: actor.userId }] });
    const since = new Date(Date.now() - 60 * 60_000);
    if (q.when === 'upcoming') and.push({ startsAt: { gte: since }, status: 'scheduled' });
    if (q.when === 'past')
      and.push({ OR: [{ startsAt: { lt: since } }, { status: { not: 'scheduled' } }] });
    const rows = await this.prisma.db.appointment.findMany({
      where: { AND: and },
      include: INCLUDE,
      orderBy: { startsAt: q.when === 'past' ? 'desc' : 'asc' },
      take: LIST_LIMIT,
    });
    return this.views(actor, rows);
  }

  /** The viewer's appointments that are about to start or just started: the ringing alert. */
  async alarms(actor: StaffActor): Promise<AppointmentView[]> {
    const lead = await this.leadMinutes(actor.organizationId);
    const now = Date.now();
    const rows = await this.prisma.db.appointment.findMany({
      where: {
        organizationId: actor.organizationId,
        status: 'scheduled',
        OR: [{ ownerId: actor.userId }, { managerId: actor.userId }],
        startsAt: { gte: new Date(now - ALARM_AFTER_MS), lte: new Date(now + lead * 60_000) },
      },
      include: INCLUDE,
      orderBy: { startsAt: 'asc' },
      take: 20,
    });
    return this.views(actor, rows);
  }

  private async load(actor: StaffActor, id: string): Promise<Row> {
    const row = await this.prisma.db.appointment.findFirst({
      where: { id, organizationId: actor.organizationId },
      include: INCLUDE,
    });
    if (!row) throw Problem.notFound();
    const seen =
      row.ownerId === actor.userId ||
      row.managerId === actor.userId ||
      this.inbox.allowed(actor, 'conversation.read', row.conversation);
    if (!seen) throw Problem.notFound();
    return row;
  }

  async get(actor: StaffActor, id: string): Promise<AppointmentView> {
    const [v] = await this.views(actor, [await this.load(actor, id)]);
    if (!v) throw Problem.notFound();
    return v;
  }

  /** Staff who can join as manager: active, at manager level or above, visible to the viewer. */
  async people(actor: StaffActor): Promise<AppointmentPerson[]> {
    if (!scopeFilter(actor, 'conversation.reply')) throw Problem.forbidden();
    const users = await this.prisma.db.user.findMany({
      where: {
        organizationId: actor.organizationId,
        status: 'active',
        deletedAt: null,
        AND: [
          { roles: { some: { role: { level: { lte: MANAGER_LEVEL } } } } },
          visibleUsers(actor),
        ],
      },
      select: { id: true, displayName: true, alertPhoneEnc: true },
      orderBy: { displayName: 'asc' },
      take: 200,
    });
    return users.map((u) => ({
      id: u.id,
      name: u.displayName,
      hasWhatsApp: Boolean(u.alertPhoneEnc),
    }));
  }

  private async checkManager(actor: StaffActor, managerId: string | null | undefined) {
    if (!managerId) return;
    const ok = (await this.people(actor)).some((p) => p.id === managerId);
    if (!ok)
      throw Problem.validation([{ path: 'managerId', message: 'Choose a manager from the list.' }]);
  }

  private checkLink(kind: AppointmentKind, joinUrl: string | null | undefined) {
    if (joinUrl && !LINK_KINDS.includes(kind))
      throw Problem.validation([
        { path: 'joinUrl', message: 'Only Zoom and Google Meet take a link.' },
      ]);
  }

  async create(actor: StaffActor, input: Input): Promise<AppointmentView> {
    const chat = await this.inbox.load(actor, input.conversationId);
    if (!this.inbox.allowed(actor, 'conversation.reply', chat)) throw Problem.forbidden();
    const startsAt = new Date(input.startsAt);
    if (startsAt.getTime() < Date.now() - 5 * 60_000)
      throw Problem.validation([{ path: 'startsAt', message: 'Choose a time in the future.' }]);
    await this.checkManager(actor, input.managerId);
    this.checkLink(input.kind, input.joinUrl);
    const id = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.appointment.create({
        data: {
          organizationId: actor.organizationId,
          conversationId: chat.id,
          // The consultant holding the chat holds the appointment; otherwise whoever booked it.
          ownerId: chat.assigneeId ?? actor.userId,
          managerId: input.managerId ?? null,
          startsAt,
          durationMin: input.durationMin,
          customerTimeZone: input.customerTimeZone,
          kind: input.kind,
          joinUrl: input.joinUrl ?? null,
          place: input.place ?? null,
          note: input.note ?? null,
          remindCustomer: input.remindCustomer,
          createdBy: actor.userId,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'appointment.created',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'appointment',
        entityId: row.id,
        metadata: {
          conversationId: chat.id,
          startsAt: row.startsAt.toISOString(),
          kind: row.kind,
          managerId: row.managerId,
          remindCustomer: row.remindCustomer,
        },
      });
      return row.id;
    });
    return this.get(actor, id);
  }

  async update(actor: StaffActor, id: string, p: Patch): Promise<AppointmentView> {
    const row = await this.load(actor, id);
    if (!this.canEdit(actor, row)) throw Problem.forbidden();
    if (p.managerId !== undefined && p.managerId !== row.managerId)
      await this.checkManager(actor, p.managerId);
    const kind = p.kind ?? (row.kind as AppointmentKind);
    this.checkLink(kind, p.joinUrl === undefined ? row.joinUrl : p.joinUrl);
    const startsAt = p.startsAt ? new Date(p.startsAt) : row.startsAt;
    const moved = startsAt.getTime() !== row.startsAt.getTime();
    if (moved && startsAt.getTime() < Date.now() - 5 * 60_000)
      throw Problem.validation([{ path: 'startsAt', message: 'Choose a time in the future.' }]);
    const data: Prisma.AppointmentUpdateInput = {
      ...(p.startsAt ? { startsAt } : {}),
      ...(p.durationMin !== undefined ? { durationMin: p.durationMin } : {}),
      ...(p.customerTimeZone ? { customerTimeZone: p.customerTimeZone } : {}),
      ...(p.kind ? { kind: p.kind } : {}),
      ...(p.joinUrl !== undefined ? { joinUrl: p.joinUrl } : {}),
      ...(p.place !== undefined ? { place: p.place } : {}),
      ...(p.note !== undefined ? { note: p.note } : {}),
      ...(p.managerId !== undefined ? { managerId: p.managerId } : {}),
      ...(p.remindCustomer !== undefined ? { remindCustomer: p.remindCustomer } : {}),
      ...(p.status ? { status: p.status } : {}),
      // A new time means new reminders.
      ...(moved
        ? {
            customerReminderAt: null,
            customerReminderError: null,
            managerMessageAt: null,
            managerMessageError: null,
            staffAlertedAt: null,
          }
        : {}),
      ...(p.managerId !== undefined && p.managerId !== row.managerId
        ? { managerMessageAt: null, managerMessageError: null }
        : {}),
      version: { increment: 1 },
    };
    const diff: Record<string, { from: unknown; to: unknown }> = {};
    for (const k of [
      'startsAt',
      'durationMin',
      'customerTimeZone',
      'kind',
      'joinUrl',
      'place',
      'note',
      'managerId',
      'remindCustomer',
      'status',
    ] as const) {
      if (p[k] === undefined) continue;
      const from = k === 'startsAt' ? row.startsAt.toISOString() : row[k];
      const to = k === 'startsAt' ? startsAt.toISOString() : p[k];
      if (from !== to) diff[k] = { from, to };
    }
    if (!Object.keys(diff).length) return this.get(actor, id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.appointment.update({ where: { id }, data });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: p.status === 'cancelled' ? 'appointment.cancelled' : 'appointment.updated',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'appointment',
        entityId: id,
        diff: diff as Prisma.InputJsonValue,
      });
    });
    return this.get(actor, id);
  }

  // ───────────── Settings ─────────────

  async settings(actor: StaffActor): Promise<AppointmentSettingsView> {
    if (!scopeFilter(actor, 'conversation.reply')) throw Problem.forbidden();
    const s = await this.prisma.db.appointmentSettings.findUnique({
      where: { organizationId: actor.organizationId },
    });
    const numbers = await this.prisma.db.channelAccount.findMany({
      where: {
        organizationId: actor.organizationId,
        kind: 'wa_number',
        onBusinessApp: false,
        phoneNumberId: { not: null },
      },
      select: { id: true, name: true, displayPhone: true, wabaId: true },
      orderBy: { name: 'asc' },
    });
    const wabas = [...new Set(numbers.map((n) => n.wabaId).filter((w): w is string => Boolean(w)))];
    const templates = await this.prisma.db.messageTemplate.findMany({
      where: { organizationId: actor.organizationId, wabaId: { in: wabas }, status: 'APPROVED' },
      select: { name: true, language: true, components: true, category: true },
      orderBy: [{ name: 'asc' }, { language: 'asc' }],
      take: 1000,
    });
    const seen = new Set<string>();
    return {
      leadMinutes: s?.leadMinutes ?? DEFAULT_LEAD_MINUTES,
      customerTemplateName: s?.customerTemplateName ?? null,
      customerTemplateLanguage: s?.customerTemplateLanguage ?? null,
      managerTemplateName: s?.managerTemplateName ?? null,
      managerTemplateLanguage: s?.managerTemplateLanguage ?? null,
      managerChannelAccountId: s?.managerChannelAccountId ?? null,
      numbers: numbers.map((n) => ({ id: n.id, name: n.name, displayPhone: n.displayPhone })),
      templates: templates.flatMap((t) => {
        const key = `${t.name}|${t.language}`;
        if (t.category === 'AUTHENTICATION' || seen.has(key)) return [];
        seen.add(key);
        const form = templateForm(
          (Array.isArray(t.components) ? t.components : []) as unknown as TemplateComponent[],
        );
        return [{ name: t.name, language: t.language, bodyVariables: form.body.params.length }];
      }),
      can: { edit: Boolean(scopeFilter(actor, 'integration.manage')) },
    };
  }

  async saveSettings(
    actor: StaffActor,
    input: AppointmentSettingsInput,
  ): Promise<AppointmentSettingsView> {
    if (!scopeFilter(actor, 'integration.manage')) throw Problem.forbidden();
    if (Boolean(input.customerTemplateName) !== Boolean(input.customerTemplateLanguage))
      throw Problem.validation([
        { path: 'customerTemplateName', message: 'Choose the template and its language.' },
      ]);
    if (Boolean(input.managerTemplateName) !== Boolean(input.managerTemplateLanguage))
      throw Problem.validation([
        { path: 'managerTemplateName', message: 'Choose the template and its language.' },
      ]);
    if (input.managerTemplateName && !input.managerChannelAccountId)
      throw Problem.validation([
        { path: 'managerChannelAccountId', message: 'Choose the number that sends it.' },
      ]);
    if (input.managerChannelAccountId) {
      const n = await this.prisma.db.channelAccount.count({
        where: {
          id: input.managerChannelAccountId,
          organizationId: actor.organizationId,
          onBusinessApp: false,
        },
      });
      if (!n)
        throw Problem.validation([
          { path: 'managerChannelAccountId', message: 'Choose one of your numbers.' },
        ]);
    }
    const before = await this.prisma.db.appointmentSettings.findUnique({
      where: { organizationId: actor.organizationId },
    });
    await this.prisma.db.$transaction(async (tx) => {
      await tx.appointmentSettings.upsert({
        where: { organizationId: actor.organizationId },
        create: { organizationId: actor.organizationId, ...input, updatedBy: actor.userId },
        update: { ...input, updatedBy: actor.userId },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'appointment.settings_updated',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'appointment_settings',
        entityId: actor.organizationId,
        diff: {
          from: before
            ? {
                leadMinutes: before.leadMinutes,
                customerTemplateName: before.customerTemplateName,
                customerTemplateLanguage: before.customerTemplateLanguage,
                managerTemplateName: before.managerTemplateName,
                managerTemplateLanguage: before.managerTemplateLanguage,
                managerChannelAccountId: before.managerChannelAccountId,
              }
            : null,
          to: input,
        },
      });
    });
    return this.settings(actor);
  }

  // ───────────── The person's own WhatsApp number ─────────────

  async alertPhone(actor: StaffActor): Promise<{ phone: string | null }> {
    const u = await this.prisma.db.user.findUniqueOrThrow({
      where: { id: actor.userId },
      select: { alertPhoneEnc: true },
    });
    return {
      phone: u.alertPhoneEnc ? this.crypto.decrypt(u.alertPhoneEnc, ALERT_PHONE_CONTEXT) : null,
    };
  }

  async setAlertPhone(actor: StaffActor, phone: string | null): Promise<void> {
    if (actor.impersonatorId) throw Problem.forbidden('Only the person can set their own number.');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: actor.userId },
        data: { alertPhoneEnc: phone ? this.crypto.encrypt(phone, ALERT_PHONE_CONTEXT) : null },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: phone ? 'user.alert_phone_set' : 'user.alert_phone_removed',
        actorId: actor.userId,
        impersonatorId: null,
        entityType: 'user',
        entityId: actor.userId,
      });
    });
  }
}
