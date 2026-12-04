import { randomUUID } from 'node:crypto';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { type AppointmentKind, type TemplateComponent, templateForm } from '@flydesk/shared';
import { AuditService } from '../audit/audit.service.js';
import { SessionService } from '../auth/session.service.js';
import { InboxService } from '../inbox/inbox.service.js';
import { TemplatesService } from '../inbox/templates.service.js';
import { LiveService } from '../live/live.service.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { GraphClient } from '../whatsapp/graph.client.js';
import { ALERT_PHONE_CONTEXT, DEFAULT_LEAD_MINUTES } from './appointments.service.js';

const TOKEN_CONTEXT = 'channel_account.access_token';
const SERVICE_WINDOW_MS = 24 * 60 * 60_000;
const EVERY_MS = 30_000;
const BATCH = 50;

const KIND: Record<'en' | 'ar', Partial<Record<string, string>> & Record<AppointmentKind, string>> =
  {
    en: {
      phone: 'phone call',
      whatsapp_voice: 'WhatsApp call',
      whatsapp_video: 'WhatsApp video call',
      zoom: 'Zoom meeting',
      google_meet: 'Google Meet',
      in_person: 'meeting',
    },
    ar: {
      phone: 'مكالمة هاتفية',
      whatsapp_voice: 'مكالمة واتساب',
      whatsapp_video: 'مكالمة فيديو واتساب',
      zoom: 'اجتماع Zoom',
      google_meet: 'اجتماع Google Meet',
      in_person: 'اجتماع',
    },
  };

/** "Fri 5 Dec, 10:00 am (India Standard Time)" in the given zone and language. */
export function whenIn(at: Date, timeZone: string, lang: 'en' | 'ar'): string {
  const locale = lang === 'ar' ? 'ar' : 'en-GB';
  const day = new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  }).format(at);
  const zone =
    new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'long' })
      .formatToParts(at)
      .find((p) => p.type === 'timeZoneName')?.value ?? timeZone;
  return `${day} (${zone})`;
}

interface Due {
  id: string;
  organizationId: string;
  conversationId: string;
  ownerId: string;
  managerId: string | null;
  startsAt: Date;
  customerTimeZone: string;
  kind: string;
  joinUrl: string | null;
  place: string | null;
}

/**
 * Sends appointment reminders when they fall due (ADR 0045): the client's WhatsApp reminder in
 * their chat (free text inside the 24-hour window, the business's reminder template outside it)
 * and the manager's message on their own WhatsApp (a template). Each reminder is claimed in the
 * row first, so several API instances never send twice. Phone notifications to staff are sent by
 * the worker.
 */
@Injectable()
export class AppointmentRemindersService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('AppointmentReminders');
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly sessions: SessionService,
    private readonly inbox: InboxService,
    private readonly templates: TemplatesService,
    private readonly crypto: FieldCrypto,
    private readonly graph: GraphClient,
    private readonly live: LiveService,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      void this.runDue().catch((e: unknown) => {
        this.log.error(`reminder run failed: ${String(e)}`);
      });
    }, EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Sends every reminder now due; returns how many were attempted. */
  async runDue(now = new Date()): Promise<{ customers: number; managers: number }> {
    if (this.running) return { customers: 0, managers: 0 };
    this.running = true;
    try {
      const settings = new Map(
        (await this.prisma.db.appointmentSettings.findMany()).map((s) => [s.organizationId, s]),
      );
      // The longest lead time decides what to look at; each row is then checked against its own.
      const maxLead = Math.max(
        DEFAULT_LEAD_MINUTES,
        ...[...settings.values()].map((s) => s.leadMinutes),
      );
      const window = { gt: now, lte: new Date(now.getTime() + maxLead * 60_000) };
      const lead = (orgId: string) =>
        (settings.get(orgId)?.leadMinutes ?? DEFAULT_LEAD_MINUTES) * 60_000;
      const select = {
        id: true,
        organizationId: true,
        conversationId: true,
        ownerId: true,
        managerId: true,
        startsAt: true,
        customerTimeZone: true,
        kind: true,
        joinUrl: true,
        place: true,
      } as const;
      const customers = (
        await this.prisma.db.appointment.findMany({
          where: {
            status: 'scheduled',
            remindCustomer: true,
            customerReminderAt: null,
            startsAt: window,
          },
          select,
          orderBy: { startsAt: 'asc' },
          take: BATCH,
        })
      ).filter((a) => a.startsAt.getTime() - now.getTime() <= lead(a.organizationId));
      const managers = (
        await this.prisma.db.appointment.findMany({
          where: {
            status: 'scheduled',
            managerId: { not: null },
            managerMessageAt: null,
            startsAt: window,
          },
          select,
          orderBy: { startsAt: 'asc' },
          take: BATCH,
        })
      ).filter((a) => a.startsAt.getTime() - now.getTime() <= lead(a.organizationId));
      let c = 0;
      let m = 0;
      for (const a of customers) {
        const claimed = await this.prisma.db.appointment.updateMany({
          where: { id: a.id, customerReminderAt: null, status: 'scheduled' },
          data: { customerReminderAt: new Date() },
        });
        if (!claimed.count) continue;
        c++;
        const error = await this.remindCustomer(a, settings.get(a.organizationId) ?? null).catch(
          (e: unknown) => (e instanceof Error ? e.message : String(e)),
        );
        await this.finish(a, 'customer', error);
      }
      for (const a of managers) {
        const claimed = await this.prisma.db.appointment.updateMany({
          where: { id: a.id, managerMessageAt: null, status: 'scheduled' },
          data: { managerMessageAt: new Date() },
        });
        if (!claimed.count) continue;
        m++;
        const error = await this.messageManager(a, settings.get(a.organizationId) ?? null).catch(
          (e: unknown) => (e instanceof Error ? e.message : String(e)),
        );
        await this.finish(a, 'manager', error);
      }
      if (c || m) this.live.publish(['inbox']);
      return { customers: c, managers: m };
    } finally {
      this.running = false;
    }
  }

  private async finish(a: Due, who: 'customer' | 'manager', error: string | null): Promise<void> {
    const message = error?.slice(0, 500) ?? null;
    await this.prisma.db.$transaction(async (tx) => {
      await tx.appointment.update({
        where: { id: a.id },
        data:
          who === 'customer'
            ? { customerReminderError: message }
            : { managerMessageError: message },
      });
      await this.audit.recordIn(tx, {
        organizationId: a.organizationId,
        action: error ? `appointment.${who}_reminder_failed` : `appointment.${who}_reminded`,
        actorId: null,
        impersonatorId: null,
        entityType: 'appointment',
        entityId: a.id,
        metadata: { conversationId: a.conversationId, ...(message ? { error: message } : {}) },
      });
    });
  }

  /** Null when sent, else why not. */
  private async remindCustomer(
    a: Due,
    s: { customerTemplateName: string | null; customerTemplateLanguage: string | null } | null,
  ): Promise<string | null> {
    const actor = await this.sessions.actorForUser(a.ownerId);
    if (!actor) return 'The consultant’s account is not active.';
    const chat = await this.inbox.load(actor, a.conversationId).catch(() => null);
    if (!chat) return 'The consultant can no longer see this chat.';
    const lang = chat.contact.preferredLanguage === 'ar' ? 'ar' : 'en';
    const kind = KIND[lang][a.kind] ?? KIND[lang].phone;
    const when = whenIn(a.startsAt, a.customerTimeZone, lang);
    const where = a.joinUrl ?? a.place ?? null;
    const name = chat.contact.displayName;
    const windowOpen = Boolean(
      chat.lastInboundAt && Date.now() < chat.lastInboundAt.getTime() + SERVICE_WINDOW_MS,
    );
    if (windowOpen) {
      const text =
        lang === 'ar'
          ? `مرحباً ${name}، تذكير بموعد ${kind} معنا ${when}.${where ? `\n${a.joinUrl ? 'رابط الانضمام' : 'المكان'}: ${where}` : ''}`
          : `Hello ${name}, a reminder of your ${kind} with us on ${when}.${where ? `\n${a.joinUrl ? 'Join here' : 'Place'}: ${where}` : ''}`;
      const sent = await this.inbox.send(actor, chat.id, randomUUID(), undefined, {
        type: 'text',
        content: { kind: 'text', body: text },
        payload: () => ({ body: text, preview_url: Boolean(a.joinUrl) }),
      });
      return sent.status === 'failed'
        ? (sent.error ?? 'WhatsApp did not accept the message.')
        : null;
    }
    if (!s?.customerTemplateName || !s.customerTemplateLanguage)
      return 'More than 24 hours since the client last wrote, and no reminder template is set in Settings.';
    const t = await this.prisma.db.messageTemplate.findFirst({
      where: {
        organizationId: a.organizationId,
        wabaId: chat.channelAccount.wabaId ?? '',
        name: s.customerTemplateName,
        language: s.customerTemplateLanguage,
      },
    });
    if (!t) return `The template ${s.customerTemplateName} is not on this chat’s WhatsApp number.`;
    const params = templateForm(
      (Array.isArray(t.components) ? t.components : []) as unknown as TemplateComponent[],
    ).body.params;
    const values = [name, when, kind, where ?? (await this.ownerName(a.ownerId))];
    if (params.length > values.length)
      return `The template ${t.name} has more than ${String(values.length)} variables.`;
    const sent = await this.templates.send(
      actor,
      chat.id,
      {
        clientId: randomUUID(),
        templateId: t.id,
        header: {},
        body: Object.fromEntries(params.map((p, i) => [p, values[i] ?? ''])),
        buttons: {},
      },
      undefined,
    );
    return sent.status === 'failed'
      ? (sent.error ?? 'WhatsApp did not accept the template.')
      : null;
  }

  private async ownerName(id: string): Promise<string> {
    const u = await this.prisma.db.user.findUnique({
      where: { id },
      select: { displayName: true },
    });
    return u?.displayName ?? '';
  }

  /** The manager's own WhatsApp: a template from the business's chosen number. */
  private async messageManager(
    a: Due,
    s: {
      managerTemplateName: string | null;
      managerTemplateLanguage: string | null;
      managerChannelAccountId: string | null;
    } | null,
  ): Promise<string | null> {
    if (!a.managerId) return null;
    const manager = await this.prisma.db.user.findUnique({
      where: { id: a.managerId },
      select: { alertPhoneEnc: true, timezone: true },
    });
    if (!manager?.alertPhoneEnc)
      return 'The manager has not saved their WhatsApp number in Settings.';
    if (!s?.managerTemplateName || !s.managerTemplateLanguage || !s.managerChannelAccountId)
      return 'No template is set in Settings for messages to managers.';
    const account = await this.prisma.db.channelAccount.findFirst({
      where: { id: s.managerChannelAccountId, organizationId: a.organizationId },
    });
    if (!account?.enabled || !account.accessTokenEnc || !account.phoneNumberId)
      return 'The number chosen for manager messages is paused or not connected.';
    const t = await this.prisma.db.messageTemplate.findFirst({
      where: {
        organizationId: a.organizationId,
        wabaId: account.wabaId ?? '',
        name: s.managerTemplateName,
        language: s.managerTemplateLanguage,
      },
    });
    if (!t) return `The template ${s.managerTemplateName} is not on the chosen number.`;
    const chat = await this.prisma.db.conversation.findUnique({
      where: { id: a.conversationId },
      select: { contact: { select: { displayName: true } } },
    });
    const form = templateForm(
      (Array.isArray(t.components) ? t.components : []) as unknown as TemplateComponent[],
    );
    if (form.header && form.header.kind !== 'text')
      return `The template ${t.name} needs a file header.`;
    const values = [
      chat?.contact.displayName ?? '',
      whenIn(a.startsAt, manager.timezone, 'en'),
      KIND.en[a.kind] ?? KIND.en.phone,
      await this.ownerName(a.ownerId),
    ];
    if (form.body.params.length > values.length)
      return `The template ${t.name} has more than ${String(values.length)} variables.`;
    const named = t.parameterFormat === 'named';
    const parameters = form.body.params.map((p, i) => ({
      type: 'text',
      ...(named ? { parameter_name: p } : {}),
      text: values[i] ?? '',
    }));
    const phone = this.crypto
      .decrypt(manager.alertPhoneEnc, ALERT_PHONE_CONTEXT)
      .replace(/\D/g, '');
    const res = await this.graph.call<{ messages?: { id: string }[] }>(
      'POST',
      `${account.phoneNumberId}/messages`,
      this.crypto.decrypt(account.accessTokenEnc, TOKEN_CONTEXT),
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: phone,
        type: 'template',
        template: {
          name: t.name,
          language: { code: t.language },
          ...(parameters.length ? { components: [{ type: 'body', parameters }] } : {}),
        },
      },
    );
    return res.ok ? null : `Meta said: ${res.error.message}`;
  }
}
