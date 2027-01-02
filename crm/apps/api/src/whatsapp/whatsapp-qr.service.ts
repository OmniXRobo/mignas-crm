import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { ChannelAccount, Prisma, WhatsAppQrSession } from '@flydesk/db';
import {
  type MessageContent,
  plainWords,
  QR_LIMITED_PREFIX,
  QR_MAX_NUMBERS,
  QR_SAME_MESSAGE_LIMIT,
  type QrChannelView,
  qrCodeContext,
  type QrCodeView,
  type QrLinkInput,
  type QrLogPage,
  type QrLogRow,
  type QrNumberView,
  type QrSettingsInput,
  qrSettings,
  type QrSetupView,
  type QrStatus,
  type QrStoredSettings,
  scopeFilter,
  SERVICE_WINDOW_MS,
  WHATSAPP_QR_SETTINGS_KEY,
} from '@flydesk/shared';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { requestContext } from '../common/request-context.js';
import { LiveService } from '../live/live.service.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FOUNDER_LEVEL, visibleUsers } from '../users/founder-privacy.js';

type Tx = Prisma.TransactionClient;
type Row = WhatsAppQrSession & { channelAccount: ChannelAccount };

const LOG_PAGE = 50;
const DAY_MS = 86_400_000;
/** What this channel can carry; templates and products exist only on Meta's API. */
const KINDS = new Set<MessageContent['kind']>([
  'text',
  'image',
  'video',
  'audio',
  'document',
  'sticker',
  'location',
  'contacts',
]);

/** A message on its way into the queue. */
export interface QrPlace {
  account: ChannelAccount;
  messageId: string;
  messageCreatedAt: Date;
  conversationId: string;
  contactId: string;
  sentByUserId: string;
  /** Sent to several chats at once (forwarding). */
  bulk: boolean;
  lastInboundAt: Date | null;
  fingerprint: string;
}

/**
 * Consultants' WhatsApp numbers linked by QR code (ADR 0073): the administrator's settings, each
 * person's own number, and the limits every message on such a number passes. The connection itself
 * is the gateway's (apps/worker/src/qr); the two meet in the database, so this process never holds
 * a phone's keys.
 */
@Injectable()
export class WhatsAppQrService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly live: LiveService,
  ) {}

  // ───────────── Settings (administrator) ─────────────

  async settings(organizationId: string): Promise<QrStoredSettings> {
    const row = await this.prisma.db.appSetting.findUnique({
      where: { organizationId_key: { organizationId, key: WHATSAPP_QR_SETTINGS_KEY } },
    });
    return qrSettings(row?.value);
  }

  async setup(actor: StaffActor): Promise<QrSetupView> {
    const [view, staff] = await Promise.all([
      this.channel(actor, {}),
      this.prisma.db.user.findMany({
        where: {
          organizationId: actor.organizationId,
          status: 'active',
          deletedAt: null,
          // The Founder is never given chats or numbers (ADR 0015).
          roles: { none: { role: { level: FOUNDER_LEVEL } } },
        },
        select: { id: true, displayName: true },
        orderBy: { displayName: 'asc' },
        take: 500,
      }),
    ]);
    return { ...view, staff: staff.map((u) => ({ id: u.id, name: u.displayName })) };
  }

  async saveSettings(actor: StaffActor, input: QrSettingsInput): Promise<void> {
    const before = await this.settings(actor.organizationId);
    if (input.enabled && !before.enabled && !input.acceptRisk)
      throw Problem.validation([
        { path: 'acceptRisk', message: 'Confirm that you accept the risk to the numbers.' },
      ]);
    const value = {
      enabled: input.enabled,
      defaultDailyCap: input.defaultDailyCap,
      copyHistory: input.copyHistory ?? before.copyHistory,
    };
    await this.prisma.db.$transaction(async (tx) => {
      await tx.appSetting.upsert({
        where: {
          organizationId_key: {
            organizationId: actor.organizationId,
            key: WHATSAPP_QR_SETTINGS_KEY,
          },
        },
        create: {
          organizationId: actor.organizationId,
          key: WHATSAPP_QR_SETTINGS_KEY,
          value,
          updatedBy: actor.userId,
        },
        update: { value, updatedBy: actor.userId },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'integration.whatsapp_qr_settings_saved',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        diff: {
          enabled: { from: before.enabled, to: value.enabled },
          defaultDailyCap: { from: before.defaultDailyCap, to: value.defaultDailyCap },
          copyHistory: { from: before.copyHistory, to: value.copyHistory },
        },
        metadata: { riskAccepted: Boolean(input.acceptRisk) },
      });
    });
  }

  async setCap(actor: StaffActor, id: string, dailyCap: number | null): Promise<QrNumberView> {
    const row = await this.number(actor, id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.whatsAppQrSession.update({ where: { channelAccountId: id }, data: { dailyCap } });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'integration.whatsapp_qr_cap_changed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'channel_account',
        entityId: id,
        diff: { dailyCap: { from: row.dailyCap, to: dailyCap } },
      });
    });
    return this.view(actor, id);
  }

  // ───────────── Numbers ─────────────

  mine(actor: StaffActor): Promise<QrChannelView> {
    return this.channel(actor, { ownerUserId: actor.userId });
  }

  private async channel(
    actor: StaffActor,
    owner: Prisma.ChannelAccountWhereInput,
  ): Promise<QrChannelView> {
    const [settings, running, rows] = await Promise.all([
      this.settings(actor.organizationId),
      this.live.gatewayRunning(),
      this.prisma.db.whatsAppQrSession.findMany({
        where: { organizationId: actor.organizationId, channelAccount: owner },
        include: { channelAccount: true },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    return { ...settings, running, numbers: await this.views(actor, rows, settings) };
  }

  /** The number when the person may look after it: its owner, or an administrator. */
  private async number(actor: StaffActor, id: string): Promise<Row> {
    const row = await this.prisma.db.whatsAppQrSession.findFirst({
      where: { channelAccountId: id, organizationId: actor.organizationId },
      include: { channelAccount: true },
    });
    if (
      !row ||
      (row.channelAccount.ownerUserId !== actor.userId && !scopeFilter(actor, 'integration.manage'))
    )
      throw Problem.notFound();
    return row;
  }

  private async view(actor: StaffActor, id: string): Promise<QrNumberView> {
    const row = await this.number(actor, id);
    const [v] = await this.views(actor, [row], await this.settings(actor.organizationId));
    if (!v) throw Problem.notFound();
    return v;
  }

  private async views(
    actor: StaffActor,
    rows: Row[],
    settings: QrStoredSettings,
  ): Promise<QrNumberView[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.channelAccountId);
    const dayStart = await this.dayStart(this.prisma.db, actor.organizationId);
    const [chats, today, waiting, owners] = await Promise.all([
      this.prisma.db.conversation.groupBy({
        by: ['channelAccountId'],
        where: { channelAccountId: { in: ids } },
        _count: { _all: true },
      }),
      this.prisma.db.whatsAppQrSend.groupBy({
        by: ['channelAccountId'],
        where: { channelAccountId: { in: ids }, ...counted(dayStart) },
        _count: { _all: true },
      }),
      this.prisma.db.whatsAppQrSend.groupBy({
        by: ['channelAccountId'],
        where: { channelAccountId: { in: ids }, status: 'queued' },
        _count: { _all: true },
      }),
      this.prisma.db.user.findMany({
        where: {
          id: { in: rows.flatMap((r) => r.channelAccount.ownerUserId ?? []) },
          ...visibleUsers(actor),
        },
        select: { id: true, displayName: true },
      }),
    ]);
    const n = (list: { channelAccountId: string; _count: { _all: number } }[], id: string) =>
      list.find((x) => x.channelAccountId === id)?._count._all ?? 0;
    const names = new Map(owners.map((u) => [u.id, u.displayName]));
    return rows.map((r) => {
      const owner = r.channelAccount.ownerUserId;
      const name = owner ? names.get(owner) : undefined;
      return {
        id: r.channelAccountId,
        name: r.channelAccount.name,
        displayPhone: r.channelAccount.displayPhone,
        owner: owner && name ? { id: owner, name } : null,
        status: r.status as QrStatus,
        statusAt: r.statusAt.toISOString(),
        problem: r.problem,
        unlinking: r.wanted === 'unlink',
        lastConnectedAt: r.lastConnectedAt?.toISOString() ?? null,
        dailyCap: r.dailyCap ?? settings.defaultDailyCap,
        ownCap: r.dailyCap !== null,
        sentToday: n(today, r.channelAccountId),
        waiting: n(waiting, r.channelAccountId),
        chats: n(chats, r.channelAccountId),
      };
    });
  }

  /** Asks the gateway for a code to scan: for a new number, or one that has to be linked again. */
  async link(actor: StaffActor, input: QrLinkInput): Promise<QrNumberView> {
    if (!(await this.settings(actor.organizationId)).enabled)
      throw Problem.conflict('An administrator has to switch on WhatsApp by QR code first.');
    const id = input.accountId
      ? await this.relink(actor, input.accountId)
      : await this.add(actor, input.ownerUserId ?? actor.userId);
    return this.view(actor, id);
  }

  private async relink(actor: StaffActor, id: string): Promise<string> {
    const row = await this.number(actor, id);
    if (row.wanted === 'on') throw Problem.conflict('This number is already linked.');
    if (row.wanted === 'unlink') throw Problem.conflict('This number is still being unlinked.');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.whatsAppQrSession.update({
        where: { channelAccountId: id },
        data: {
          wanted: 'link',
          revision: { increment: 1 },
          status: 'connecting',
          statusAt: new Date(),
          problem: null,
          qrEnc: null,
          qrExpiresAt: null,
          // A blocked link is not used again: the new scan starts with new keys.
          credsEnc: null,
        },
      });
      await tx.whatsAppQrKey.deleteMany({ where: { channelAccountId: id } });
      await this.auditLink(tx, actor, id, row.channelAccount.ownerUserId, true);
    });
    return id;
  }

  private async add(actor: StaffActor, ownerUserId: string): Promise<string> {
    if (ownerUserId !== actor.userId && !scopeFilter(actor, 'integration.manage'))
      throw Problem.forbidden();
    const owner = await this.prisma.db.user.findFirst({
      where: {
        id: ownerUserId,
        organizationId: actor.organizationId,
        status: 'active',
        deletedAt: null,
        roles: { none: { role: { level: FOUNDER_LEVEL } } },
      },
      select: { id: true, displayName: true, branchId: true, departmentId: true },
    });
    if (!owner)
      throw Problem.validation([
        { path: 'ownerUserId', message: 'Choose the consultant whose phone this is.' },
      ]);
    return this.prisma.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`qr-owner:${owner.id}`}))::text AS locked`;
      const theirs = await tx.whatsAppQrSession.findMany({
        where: {
          organizationId: actor.organizationId,
          channelAccount: { ownerUserId: owner.id },
        },
        select: { channelAccountId: true, waId: true, wanted: true },
      });
      // Tried before but never scanned: used again, so failed tries leave no empty numbers.
      const unused = theirs.find((t) => !t.waId);
      if (!unused && theirs.length >= QR_MAX_NUMBERS)
        throw Problem.conflict(
          `A consultant can have ${String(QR_MAX_NUMBERS)} numbers. Link one of the earlier ones again.`,
        );
      const start = { wanted: 'link', status: 'connecting', statusAt: new Date(), problem: null };
      let id = unused?.channelAccountId;
      if (id)
        await tx.whatsAppQrSession.update({
          where: { channelAccountId: id },
          data: { ...start, revision: { increment: 1 }, qrEnc: null, qrExpiresAt: null },
        });
      else {
        const account = await tx.channelAccount.create({
          data: {
            organizationId: actor.organizationId,
            branchId: owner.branchId,
            departmentId: owner.departmentId,
            kind: 'wa_number',
            name: `${owner.displayName} (QR)`.slice(0, 80),
            linkMethod: 'qr',
            // Every chat on it belongs to its owner, as on a phone-app number (ADR 0034).
            onBusinessApp: true,
            ownerUserId: owner.id,
            createdBy: actor.userId,
          },
        });
        id = account.id;
        await tx.whatsAppQrSession.create({
          data: { ...start, channelAccountId: id, organizationId: actor.organizationId },
        });
      }
      await this.auditLink(tx, actor, id, owner.id, false);
      return id;
    });
  }

  private auditLink(tx: Tx, actor: StaffActor, id: string, owner: string | null, again: boolean) {
    return this.audit.recordIn(tx, {
      organizationId: actor.organizationId,
      action: 'integration.whatsapp_qr_link_requested',
      actorId: actor.userId,
      impersonatorId: actor.impersonatorId,
      entityType: 'channel_account',
      entityId: id,
      metadata: { ownerUserId: owner, again },
    });
  }

  /** The code to scan, with the number's state; the screen asks every few seconds. */
  async code(actor: StaffActor, id: string): Promise<QrCodeView> {
    const row = await this.number(actor, id);
    const shown =
      row.wanted === 'link' &&
      row.status === 'qr' &&
      row.qrEnc &&
      row.qrExpiresAt &&
      row.qrExpiresAt > new Date();
    return {
      number: await this.view(actor, id),
      code: shown && row.qrEnc ? this.crypto.decrypt(row.qrEnc, qrCodeContext(id)) : null,
      expiresAt: shown ? (row.qrExpiresAt?.toISOString() ?? null) : null,
    };
  }

  /** Drops the connection and makes it again, with the same link. */
  async reconnect(actor: StaffActor, id: string): Promise<QrNumberView> {
    const row = await this.number(actor, id);
    if (row.wanted !== 'on')
      throw Problem.conflict('This number is not linked. Show a new QR code and scan it.');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.whatsAppQrSession.update({
        where: { channelAccountId: id },
        data: { revision: { increment: 1 }, status: 'reconnecting', statusAt: new Date() },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'integration.whatsapp_qr_reconnect_requested',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'channel_account',
        entityId: id,
      });
    });
    return this.view(actor, id);
  }

  /** The gateway logs the CRM out of the phone and deletes the keys. Chats stay. */
  async unlink(actor: StaffActor, id: string): Promise<QrNumberView> {
    await this.number(actor, id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.whatsAppQrSession.update({
        where: { channelAccountId: id },
        data: { wanted: 'unlink', revision: { increment: 1 }, qrEnc: null, qrExpiresAt: null },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'integration.whatsapp_qr_unlink_requested',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'channel_account',
        entityId: id,
      });
    });
    return this.view(actor, id);
  }

  // ───────────── Sending log ─────────────

  /** Who sent what to whom, when, and whether it arrived. Consultants see their own numbers. */
  async log(
    actor: StaffActor,
    q: { accountId?: string | undefined; before?: string | undefined },
  ): Promise<QrLogPage> {
    const all = Boolean(scopeFilter(actor, 'integration.manage'));
    const rows = await this.prisma.db.whatsAppQrSend.findMany({
      where: {
        organizationId: actor.organizationId,
        ...(q.accountId ? { channelAccountId: q.accountId } : {}),
        ...(q.before ? { createdAt: { lt: new Date(q.before) } } : {}),
        ...(all ? {} : { session: { channelAccount: { ownerUserId: actor.userId } } }),
      },
      include: { session: { include: { channelAccount: { select: { name: true } } } } },
      orderBy: { createdAt: 'desc' },
      take: LOG_PAGE + 1,
    });
    const page = rows.slice(0, LOG_PAGE);
    const [messages, contacts, people, keys] = await Promise.all([
      this.prisma.db.message.findMany({
        where: {
          id: { in: page.map((r) => r.id) },
          createdAt: { in: page.map((r) => r.messageCreatedAt) },
        },
        select: { id: true, status: true, content: true },
      }),
      this.prisma.db.contact.findMany({
        where: { id: { in: page.map((r) => r.contactId) } },
        select: {
          id: true,
          displayName: true,
          identities: { where: { channel: 'whatsapp' }, select: { phoneE164: true } },
        },
      }),
      this.prisma.db.user.findMany({
        where: { id: { in: page.flatMap((r) => r.sentByUserId ?? []) }, ...visibleUsers(actor) },
        select: { id: true, displayName: true },
      }),
      this.prisma.db.apiKey.findMany({
        where: { id: { in: page.flatMap((r) => r.apiKeyId ?? []) } },
        select: { id: true, name: true },
      }),
    ]);
    const mm = new Map(messages.map((m) => [m.id, m]));
    const cm = new Map(contacts.map((c) => [c.id, c]));
    const pm = new Map(people.map((u) => [u.id, u.displayName]));
    const km = new Map(keys.map((k) => [k.id, k.name]));
    const last = page.at(-1);
    return {
      rows: page.map((r): QrLogRow => {
        const m = mm.get(r.id);
        const c = cm.get(r.contactId);
        return {
          id: r.id,
          at: (r.sentAt ?? r.createdAt).toISOString(),
          number: r.session.channelAccount.name,
          conversationId: r.conversationId,
          to: {
            name: c?.displayName ?? '',
            phone: c?.identities.find((i) => i.phoneE164)?.phoneE164 ?? null,
          },
          sentBy: r.sentByUserId ? (pm.get(r.sentByUserId) ?? null) : null,
          app: r.apiKeyId ? (km.get(r.apiKeyId) ?? null) : null,
          kind: (m?.content as MessageContent | undefined)?.kind ?? 'text',
          status: r.status === 'failed' ? 'failed' : logStatus(m?.status),
          error: r.error,
        };
      }),
      nextBefore: rows.length > LOG_PAGE && last ? last.createdAt.toISOString() : null,
    };
  }

  // ───────────── Used by the inbox ─────────────

  /** Linked numbers messages can be sent from. */
  async liveNumbers(organizationId: string): Promise<ChannelAccount[]> {
    if (!(await this.settings(organizationId)).enabled) return [];
    return this.prisma.db.channelAccount.findMany({
      where: { organizationId, linkMethod: 'qr', enabled: true, qrSession: { wanted: 'on' } },
      orderBy: { name: 'asc' },
    });
  }

  /** Linked and switched on. A short loss of connection only makes messages wait. */
  async isLive(account: ChannelAccount): Promise<boolean> {
    if (!account.enabled) return false;
    const [settings, session] = await Promise.all([
      this.settings(account.organizationId),
      this.prisma.db.whatsAppQrSession.findUnique({
        where: { channelAccountId: account.id },
        select: { wanted: true },
      }),
    ]);
    return settings.enabled && session?.wanted === 'on';
  }

  async optedOut(organizationId: string, contactId: string): Promise<boolean> {
    return Boolean(
      await this.prisma.db.whatsAppOptOut.findUnique({
        where: { organizationId_contactId: { organizationId, contactId } },
      }),
    );
  }

  async assertSendable(account: ChannelAccount, content: MessageContent): Promise<void> {
    if (!(await this.isLive(account)))
      throw Problem.conflict(
        'This WhatsApp number is not linked. Link it again with a QR code in My WhatsApp.',
      );
    if (!KINDS.has(content.kind))
      throw Problem.conflict(
        'Templates and products need the official WhatsApp API. This number is linked by QR code.',
      );
  }

  /** The same words or the same file always give the same value. */
  fingerprint(content: MessageContent, bytes: Uint8Array | null): string {
    const hash = createHash('sha256').update(content.kind);
    if (content.kind === 'text') hash.update(plainWords(content.body) || content.body);
    else if (bytes) hash.update(bytes);
    else hash.update(JSON.stringify(content));
    return hash.digest('hex');
  }

  /**
   * The limits, checked while no other message on the number can slip in between: the customer
   * did not opt out, the day's limit is not reached and it is not the same message to many people.
   */
  async checkLimits(tx: Tx, p: QrPlace): Promise<{ paced: boolean }> {
    const account = p.account;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`qr-send:${account.id}`}))::text AS locked`;
    const [optedOut, session, setting] = await Promise.all([
      tx.whatsAppOptOut.findUnique({
        where: {
          organizationId_contactId: {
            organizationId: account.organizationId,
            contactId: p.contactId,
          },
        },
      }),
      tx.whatsAppQrSession.findUniqueOrThrow({ where: { channelAccountId: account.id } }),
      tx.appSetting.findUnique({
        where: {
          organizationId_key: {
            organizationId: account.organizationId,
            key: WHATSAPP_QR_SETTINGS_KEY,
          },
        },
      }),
    ]);
    if (optedOut)
      throw Problem.conflict(
        'This customer wrote STOP, so nothing can be sent to them until they write START.',
      );
    const cap = session.dailyCap ?? qrSettings(setting?.value).defaultDailyCap;
    const today = await tx.whatsAppQrSend.count({
      where: {
        channelAccountId: account.id,
        ...counted(await this.dayStart(tx, account.organizationId)),
      },
    });
    if (today >= cap)
      throw Problem.rateLimited(
        `This number has reached its limit of ${String(cap)} messages today. It starts again at midnight; until then reply from the phone.`,
      );

    const now = Date.now();
    const answered = p.lastInboundAt && now - p.lastInboundAt.getTime() < SERVICE_WINDOW_MS;
    const paced = p.bulk || !answered;
    if (!paced) return { paced };
    const until = session.problem?.startsWith(QR_LIMITED_PREFIX)
      ? new Date(session.problem.slice(QR_LIMITED_PREFIX.length))
      : null;
    if (until && until.getTime() > now)
      throw Problem.conflict(
        'WhatsApp is not letting this number write to new people for now. Replies to customers who wrote in the last 24 hours still work.',
      );
    const same = await tx.whatsAppQrSend.findMany({
      where: {
        channelAccountId: account.id,
        paced: true,
        fingerprint: p.fingerprint,
        contactId: { not: p.contactId },
        createdAt: { gt: new Date(now - DAY_MS) },
        NOT: { status: 'failed', attemptedAt: null },
      },
      distinct: ['contactId'],
      select: { contactId: true },
    });
    if (same.length >= QR_SAME_MESSAGE_LIMIT)
      throw Problem.conflict(
        `The same message already went to ${String(QR_SAME_MESSAGE_LIMIT)} customers in the last 24 hours. Write this one personally: identical messages get numbers blocked.`,
      );
    return { paced };
  }

  async enqueue(tx: Tx, p: QrPlace): Promise<void> {
    const { paced } = await this.checkLimits(tx, p);
    await tx.whatsAppQrSend.create({
      data: {
        id: p.messageId,
        messageCreatedAt: p.messageCreatedAt,
        organizationId: p.account.organizationId,
        channelAccountId: p.account.id,
        conversationId: p.conversationId,
        contactId: p.contactId,
        sentByUserId: p.sentByUserId,
        apiKeyId: requestContext.get()?.apiKeyId ?? null,
        paced,
        fingerprint: p.fingerprint,
      },
    });
  }

  /** Midnight in the business's time zone. */
  private async dayStart(tx: Tx, organizationId: string): Promise<Date> {
    const rows = await tx.$queryRaw<{ start: Date }[]>`
      SELECT date_trunc('day', now() AT TIME ZONE timezone) AT TIME ZONE timezone AS start
      FROM organizations WHERE id = ${organizationId}::uuid`;
    const start = rows[0]?.start;
    if (!start) throw Problem.notFound();
    return start;
  }
}

/** What counts towards the day's limit: everything but messages that never got a turn. */
function counted(since: Date): Prisma.WhatsAppQrSendWhereInput {
  return { createdAt: { gte: since }, NOT: { status: 'failed', attemptedAt: null } };
}

function logStatus(s: string | undefined): QrLogRow['status'] {
  return s === 'sent' || s === 'delivered' || s === 'read' || s === 'played' || s === 'failed'
    ? s
    : 'queued';
}
