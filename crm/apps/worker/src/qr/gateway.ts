import {
  appendAudit,
  encryptField,
  type Keyring,
  type Prisma,
  type PrismaClient,
} from '@flydesk/db';
import {
  ingestQrHistory,
  ingestQrMessage,
  ingestQrStatus,
  type MediaDeps,
  nameQrContacts,
  type QrIncoming,
  type QrPast,
  storeMedia,
} from '@flydesk/inbox';
import {
  type LiveTopic,
  MAX_MEDIA_BYTES,
  QR_LIMITED_PREFIX,
  QR_UNREACHABLE,
  QR_MAX_DELAY_SEC,
  QR_MIN_DELAY_SEC,
  qrCodeContext,
  qrSettings,
  type QrStatus,
  WHATSAPP_QR_SETTINGS_KEY,
} from '@flydesk/shared';
import type { Log } from '../log.js';
import { QrAuthStore } from './auth-store.js';
import { sendNext } from './sender.js';
import type { CloseReason, LinkedSocket, SocketEvents, SocketFactory } from './socket.js';

export interface GatewayDeps {
  prisma: PrismaClient;
  keyring: Keyring;
  connect: SocketFactory;
  /** Chat files; null keeps them "not saved yet". */
  media: Pick<MediaDeps, 'store' | 'clamav'> | null;
  live: (topics: LiveTopic[]) => void;
  log: Log;
  /** 0 to 1; tests fix it. */
  random?: () => number;
}

/** Tries to reach WhatsApp for a first code before the consultant is told. */
const CODE_TRIES = 3;

/** One number the gateway is looking after. */
export interface Connection {
  readonly account: string;
  readonly org: string;
  revision: number;
  store: QrAuthStore;
  socket: LinkedSocket | null;
  open: boolean;
  /** Messages older than this are from before the number was linked and stay on the phone. */
  since: number;
  attempts: number;
  /** WhatsApp has given a code to scan, so it can be reached. */
  coded: boolean;
  retryAt: number;
  sending: boolean;
  /** Received messages and ticks, filed one after another. */
  inbox: Promise<void>;
  /** Older chats are wanted for this business. */
  history: boolean;
}

/** Older chats of one number being filed, beside new messages so that those never wait. */
interface Copy {
  stop: boolean;
  done: Promise<void>;
}

/** How long a shown code lives if WhatsApp does not replace it first. */
const CODE_MS = 65_000;
/** A message nobody could send for this long is given up, not sent out of the blue. */
export const QUEUE_HOURS = 3;
/** A send that was cut off is never repeated: the customer might get it twice. */
const STUCK_MS = 6 * 60_000;
/** Older messages saved in one step. */
const PAST_STEP = 50;
const MEDIA_ATTEMPTS = 8;
const MEDIA_DAYS = 14;

/** 5 s, 10 s, 20 s … up to 5 minutes, spread out so numbers do not reconnect together. */
export function backoffMs(attempt: number, random: () => number): number {
  return Math.min(5_000 * 2 ** Math.min(attempt, 6), 300_000) * (0.75 + random() * 0.5);
}

/** The random gap between two cold or bulk messages on a number (30 to 90 seconds). */
export function pacedGapMs(random: () => number): number {
  return Math.round((QR_MIN_DELAY_SEC + random() * (QR_MAX_DELAY_SEC - QR_MIN_DELAY_SEC)) * 1000);
}

/**
 * Holds the consultants' linked devices (ADR 0073). Staff actions are rows in
 * `whatsapp_qr_sessions` (`wanted`, `revision`) and messages to send are rows in
 * `whatsapp_qr_sends`; every second the gateway makes the connections match and sends what is due.
 * It runs as its own process: a restart of the ordinary worker never drops a phone.
 */
export class QrGateway {
  readonly connections = new Map<string, Connection>();
  /** Survives a reconnect: WhatsApp does not offer older chats twice. */
  readonly copies = new Map<string, Copy>();
  private readonly random: () => number;
  private running: Promise<void> | null = null;
  private stopped = false;
  private slowAt = 0;

  constructor(readonly deps: GatewayDeps) {
    this.random = deps.random ?? Math.random;
  }

  /** One round. Rounds never overlap. */
  async tick(): Promise<void> {
    if (this.running || this.stopped) return this.running ?? undefined;
    this.running = this.round().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async round(): Promise<void> {
    await this.reconcile();
    if (Date.now() >= this.slowAt) {
      this.slowAt = Date.now() + 10_000;
      await this.giveUpOldSends();
      await this.sweepMedia();
    }
    for (const c of this.connections.values()) {
      if (!c.open || c.sending) continue;
      c.sending = true;
      sendNext(this, c, this.random)
        .catch((e: unknown) => {
          this.deps.log.error('linked device send failed', {
            account: c.account,
            error: String(e),
          });
        })
        .finally(() => {
          c.sending = false;
        });
    }
  }

  /** Lets go of every phone without unlinking it (shutdown, or another gateway took over). */
  async release(): Promise<void> {
    const copying = [...this.copies.keys()].map((account) => this.stopCopy(account));
    for (const c of [...this.connections.values()]) await this.drop(c);
    await Promise.all(copying);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.running?.catch(() => undefined);
    await this.release();
  }

  // ───────────── Connections ─────────────

  private async reconcile(): Promise<void> {
    const { prisma } = this.deps;
    const rows = await prisma.whatsAppQrSession.findMany({
      where: { wanted: { in: ['link', 'on', 'unlink'] } },
      include: {
        channelAccount: { select: { enabled: true, ownerUserId: true, linkedAt: true } },
      },
    });
    const orgs = [...new Set(rows.map((r) => r.organizationId))];
    const owners = rows.flatMap((r) =>
      r.channelAccount.ownerUserId ? [r.channelAccount.ownerUserId] : [],
    );
    const [settings, active] = await Promise.all([
      prisma.appSetting.findMany({
        where: { organizationId: { in: orgs }, key: WHATSAPP_QR_SETTINGS_KEY },
      }),
      prisma.user.findMany({
        where: { id: { in: owners }, status: 'active', deletedAt: null },
        select: { id: true },
      }),
    ]);
    const on = new Set(
      settings.filter((s) => qrSettings(s.value).enabled).map((s) => s.organizationId),
    );
    const copies = new Set(
      settings.filter((s) => qrSettings(s.value).copyHistory).map((s) => s.organizationId),
    );
    const people = new Set(active.map((u) => u.id));

    const wanted = new Set<string>();
    for (const r of rows) {
      const owner = r.channelAccount.ownerUserId;
      // Someone who left must not keep a CRM reading their phone.
      if (r.wanted === 'unlink' || !owner || !people.has(owner)) {
        await this.unlink(r.channelAccountId, r.organizationId);
        continue;
      }
      if (!on.has(r.organizationId) || !r.channelAccount.enabled) continue;
      wanted.add(r.channelAccountId);
      let c = this.connections.get(r.channelAccountId);
      if (c && c.revision !== r.revision) {
        await this.drop(c);
        c = undefined;
      }
      if (!c) {
        c = {
          account: r.channelAccountId,
          org: r.organizationId,
          revision: r.revision,
          store: new QrAuthStore(prisma, this.deps.keyring, r.channelAccountId),
          socket: null,
          open: false,
          since: r.channelAccount.linkedAt?.getTime() ?? Date.now(),
          attempts: 0,
          coded: false,
          retryAt: 0,
          sending: false,
          inbox: Promise.resolve(),
          history: false,
        };
        this.connections.set(c.account, c);
      }
      c.history = copies.has(r.organizationId);
      if (!c.socket && Date.now() >= c.retryAt) await this.start(c, r.wanted === 'link');
    }
    for (const c of [...this.connections.values()])
      if (!wanted.has(c.account)) {
        await this.stopCopy(c.account);
        await this.drop(c);
      }
  }

  private async start(c: Connection, linking: boolean): Promise<void> {
    c.retryAt = Number.POSITIVE_INFINITY;
    try {
      const paired = await c.store.load();
      if (!paired && !linking) {
        await this.end(c, 'logged_out', null);
        return;
      }
      await c.store.prune();
      await this.status(c, c.attempts || !linking ? 'reconnecting' : 'connecting', null);
      const events: SocketEvents = {
        qr: (code) => {
          this.run(c, () => this.showCode(c, code));
        },
        open: ({ waId }) => {
          this.run(c, () => this.opened(c, waId));
        },
        close: (reason, detail) => {
          c.open = false;
          this.run(c, () => this.closed(c, reason, detail));
        },
        message: (item) => {
          this.receive(c, item);
        },
        tick: (id, status) => {
          c.inbox = c.inbox.then(() => this.ticked(c, id, status));
        },
        limited: (until, active) => {
          this.run(c, () => this.limited(c, until, active));
        },
        history: (past, names) => {
          this.receivePast(c, past, names);
        },
      };
      c.socket = await this.deps.connect(c.store, events, { history: c.history });
      // Dropped while connecting (unlinked, paused or shut down meanwhile).
      if (this.connections.get(c.account) !== c) c.socket.close();
    } catch (e) {
      await this.closed(c, 'lost', String(e));
    }
  }

  /** Connection events are handled in order with each other, and never throw into the library. */
  private run(c: Connection, fn: () => Promise<void>): void {
    if (this.connections.get(c.account) !== c) return;
    c.inbox = c.inbox.then(fn).catch((e: unknown) => {
      this.deps.log.error('linked device event failed', { account: c.account, error: String(e) });
    });
  }

  private async drop(c: Connection): Promise<void> {
    this.connections.delete(c.account);
    c.open = false;
    c.socket?.close();
    c.socket = null;
    await c.inbox.catch(() => undefined);
    await c.store.close();
  }

  private async showCode(c: Connection, code: string): Promise<void> {
    c.coded = true;
    await this.deps.prisma.whatsAppQrSession.updateMany({
      where: { channelAccountId: c.account, wanted: 'link', revision: c.revision },
      data: {
        status: 'qr',
        statusAt: new Date(),
        problem: null,
        qrEnc: new Uint8Array(encryptField(this.deps.keyring, code, qrCodeContext(c.account))),
        qrExpiresAt: new Date(Date.now() + CODE_MS),
      },
    });
    this.deps.live(['inbox']);
  }

  private async opened(c: Connection, waId: string): Promise<void> {
    const { prisma } = this.deps;
    const now = new Date();
    const outcome = await prisma.$transaction(async (tx) => {
      // One at a time per business, so two consultants cannot link the same phone together.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`qr:${c.org}`}))::text AS locked`;
      const row = await tx.whatsAppQrSession.findUnique({
        where: { channelAccountId: c.account },
        include: { channelAccount: { select: { linkedAt: true, ownerUserId: true } } },
      });
      if (!row || row.revision !== c.revision || !['link', 'on'].includes(row.wanted)) return null;
      if (row.waId && row.waId !== waId) return 'wrong_phone' as const;
      const clash = await tx.whatsAppQrSession.findFirst({
        where: {
          organizationId: c.org,
          waId,
          wanted: 'on',
          channelAccountId: { not: c.account },
        },
        select: { channelAccountId: true },
      });
      const official = await tx.channelAccount.findMany({
        where: { organizationId: c.org, linkMethod: 'meta', enabled: true },
        select: { displayPhone: true },
      });
      const onApi = official.some((a) => a.displayPhone?.replace(/\D/g, '') === waId);
      if (clash || onApi) return 'already_linked' as const;
      const fresh = row.wanted === 'link';
      await tx.whatsAppQrSession.update({
        where: { channelAccountId: c.account },
        data: {
          wanted: 'on',
          status: 'connected',
          statusAt: now,
          problem: null,
          waId,
          qrEnc: null,
          qrExpiresAt: null,
          lastConnectedAt: now,
        },
      });
      await tx.channelAccount.update({
        where: { id: c.account },
        data: {
          displayPhone: `+${waId}`,
          ...(fresh ? { linkedAt: now, disconnectedAt: null, disconnectReason: null } : {}),
        },
      });
      if (fresh)
        await appendAudit(tx, {
          organizationId: c.org,
          action: 'integration.whatsapp_qr_connected',
          actorType: 'system',
          entityType: 'channel_account',
          entityId: c.account,
          metadata: { phone: `+${waId}`, ownerUserId: row.channelAccount.ownerUserId },
        });
      return fresh ? ('fresh' as const) : ('again' as const);
    });
    if (!outcome) return;
    if (outcome === 'wrong_phone' || outcome === 'already_linked') {
      // Not the phone we want: take the CRM off it again at once.
      await this.logout(c);
      await this.end(c, outcome, null);
      return;
    }
    if (outcome === 'fresh') c.since = now.getTime();
    c.attempts = 0;
    c.open = true;
    this.deps.log.info('linked device connected', { account: c.account });
    this.deps.live(['inbox']);
  }

  private async closed(c: Connection, reason: CloseReason, detail: string | null): Promise<void> {
    if (this.connections.get(c.account) !== c) return;
    c.socket = null;
    c.open = false;
    this.deps.log.info('linked device closed', { account: c.account, reason, detail });
    switch (reason) {
      case 'restart':
        c.retryAt = 0;
        return;
      case 'lost': {
        c.retryAt = Date.now() + backoffMs(c.attempts, this.random);
        c.attempts++;
        // A short break is normal; the screen only says so when the second try fails too.
        if (c.attempts > 1) await this.status(c, 'reconnecting', null);
        return;
      }
      case 'qr_ended':
        if (c.coded) {
          await this.end(c, 'expired', null);
          return;
        }
        // The library reports an unreachable WhatsApp the same way as an unscanned code.
        if (++c.attempts < CODE_TRIES) c.retryAt = Date.now() + backoffMs(0, this.random);
        else await this.end(c, 'expired', QR_UNREACHABLE);
        return;
      case 'logged_out':
        await this.end(c, 'logged_out', null);
        return;
      case 'restricted':
        await this.end(c, 'restricted', detail);
    }
  }

  /** The connection is over until someone acts. Only `restricted` keeps the keys. */
  private async end(c: Connection, status: QrStatus, problem: string | null): Promise<void> {
    const { prisma } = this.deps;
    this.connections.delete(c.account);
    void this.stopCopy(c.account);
    c.socket?.close();
    c.socket = null;
    if (status === 'restricted') await c.store.close();
    else await c.store.wipe();
    // Not when staff already asked for something newer.
    const changed = await prisma.whatsAppQrSession.updateMany({
      where: { channelAccountId: c.account, revision: c.revision },
      data: {
        wanted: 'off',
        status,
        statusAt: new Date(),
        problem,
        qrEnc: null,
        qrExpiresAt: null,
      },
    });
    if (changed.count && status !== 'expired')
      await prisma.$transaction((tx) =>
        appendAudit(tx, {
          organizationId: c.org,
          action: 'integration.whatsapp_qr_disconnected',
          actorType: 'system',
          entityType: 'channel_account',
          entityId: c.account,
          metadata: { status, problem },
        }),
      );
    if (status !== 'expired')
      await this.failWaiting(
        c.account,
        'The WhatsApp number was disconnected before this was sent.',
      );
    this.deps.live(['inbox']);
  }

  private async logout(c: Connection): Promise<boolean> {
    if (!c.socket) return false;
    try {
      await Promise.race([
        c.socket.logout(),
        new Promise((_, reject) => {
          setTimeout(() => {
            reject(new Error('timed out'));
          }, 10_000).unref();
        }),
      ]);
      return true;
    } catch (e) {
      this.deps.log.warn('linked device not logged out', { account: c.account, error: String(e) });
      return false;
    }
  }

  /**
   * Takes the CRM off the phone and forgets the keys. When WhatsApp cannot be told (the phone's
   * session was not connected), the keys are deleted all the same and the screen asks the
   * consultant to remove "CRM" on the phone too.
   */
  private async unlink(account: string, org: string): Promise<void> {
    const { prisma } = this.deps;
    const c = this.connections.get(account);
    const told = c?.open ? await this.logout(c) : false;
    await this.stopCopy(account);
    if (c) await this.drop(c);
    const store = new QrAuthStore(prisma, this.deps.keyring, account);
    const had = await store.load().catch(() => true);
    await store.wipe();
    await prisma.$transaction(async (tx) => {
      await tx.whatsAppQrSession.update({
        where: { channelAccountId: account },
        data: {
          wanted: 'off',
          status: 'unlinked',
          statusAt: new Date(),
          problem: had && !told ? 'remove_on_phone' : null,
        },
      });
      await appendAudit(tx, {
        organizationId: org,
        action: 'integration.whatsapp_qr_unlinked',
        actorType: 'system',
        entityType: 'channel_account',
        entityId: account,
        metadata: { phoneTold: told },
      });
    });
    await this.failWaiting(account, 'The WhatsApp number was unlinked before this was sent.');
    this.deps.live(['inbox']);
  }

  private async status(c: Connection, status: QrStatus, problem: string | null): Promise<void> {
    const r = await this.deps.prisma.whatsAppQrSession.updateMany({
      where: { channelAccountId: c.account, revision: c.revision, status: { not: status } },
      data: { status, statusAt: new Date(), problem },
    });
    if (r.count) this.deps.live(['inbox']);
  }

  /** WhatsApp paused writing to new people from this number: cold messages wait for it. */
  private async limited(c: Connection, until: Date | null, active: boolean): Promise<void> {
    const end = active ? (until ?? new Date(Date.now() + 24 * 3_600_000)) : null;
    await this.deps.prisma.whatsAppQrSession.updateMany({
      where: { channelAccountId: c.account },
      data: { problem: end ? `${QR_LIMITED_PREFIX}${end.toISOString()}` : null, nextPacedAt: end },
    });
    this.deps.live(['inbox']);
  }

  // ───────────── Receiving ─────────────

  private receive(c: Connection, item: QrIncoming): void {
    // A minute's grace: phones' clocks differ a little.
    if (Number(item.message.timestamp) * 1000 < c.since - 60_000) return;
    c.inbox = c.inbox.then(async () => {
      // WhatsApp does not send it again, so a short database outage must not lose it.
      for (let attempt = 0; ; attempt++) {
        try {
          const r = await ingestQrMessage(this.deps.prisma, c.account, item);
          if (r === 'filed') {
            if (item.message.wa_web) this.slowAt = 0;
            this.deps.live(['inbox']);
          }
          return;
        } catch (e) {
          if (attempt >= 5) {
            this.deps.log.error('MESSAGE NOT SAVED', {
              account: c.account,
              id: item.message.id,
              error: String(e),
            });
            return;
          }
          await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
        }
      }
    });
  }

  /** One customer at a time in small steps, newest chats first. Stops when the phone is let go. */
  private receivePast(
    c: Connection,
    past: QrPast[],
    names: { waId: string; name: string }[],
  ): void {
    if (this.connections.get(c.account) !== c) return;
    const chats = new Map<string, QrPast[]>();
    for (const item of past) {
      const who = item.peer.waId ?? `lid:${item.peer.lid ?? ''}`;
      const chat = chats.get(who);
      if (chat) chat.push(item);
      else chats.set(who, [item]);
    }
    const at = (i: QrPast | undefined) => Number(i?.message.timestamp ?? 0);
    const ordered = [...chats.values()]
      .map((chat) => chat.sort((a, b) => at(a) - at(b)))
      .sort((a, b) => at(b.at(-1)) - at(a.at(-1)));
    const { prisma, log } = this.deps;
    const copy = this.copies.get(c.account) ?? { stop: false, done: Promise.resolve() };
    this.copies.set(c.account, copy);
    const file = async () => {
      // Not before it is certain that the right phone was scanned.
      await c.inbox;
      const row = await prisma.whatsAppQrSession.findUnique({
        where: { channelAccountId: c.account },
        select: { wanted: true },
      });
      if (row?.wanted !== 'on') return;
      let filed = 0;
      let failed = 0;
      for (const chat of ordered)
        for (let i = 0; i < chat.length && !copy.stop; i += PAST_STEP) {
          const step = chat.slice(i, i + PAST_STEP);
          const peer = step[0]?.peer;
          if (!peer) continue;
          for (let attempt = 0; ; attempt++) {
            try {
              filed += await ingestQrHistory(prisma, c.account, peer, step);
              break;
            } catch (e) {
              if (attempt >= 3) {
                failed += step.length;
                log.error('older messages not saved', { account: c.account, error: String(e) });
                break;
              }
              await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
            }
          }
          this.deps.live(['inbox']);
        }
      if (copy.stop) return;
      await nameQrContacts(prisma, c.account, names);
      log.info('older chats copied', {
        account: c.account,
        chats: chats.size,
        messages: filed,
        failed,
      });
      if (filed)
        await prisma.$transaction((tx) =>
          appendAudit(tx, {
            organizationId: c.org,
            action: 'integration.whatsapp_qr_history_copied',
            actorType: 'system',
            entityType: 'channel_account',
            entityId: c.account,
            metadata: { chats: chats.size, messages: filed, failed },
          }),
        );
      this.deps.live(['inbox']);
    };
    copy.done = copy.done.then(file).catch((e: unknown) => {
      log.error('older chats not finished', { account: c.account, error: String(e) });
    });
  }

  private stopCopy(account: string): Promise<void> {
    const copy = this.copies.get(account);
    if (!copy) return Promise.resolve();
    copy.stop = true;
    this.copies.delete(account);
    return copy.done;
  }

  private async ticked(
    c: Connection,
    id: string,
    status: 'failed' | 'sent' | 'delivered' | 'read' | 'played',
  ): Promise<void> {
    try {
      const refused = 'WhatsApp did not accept this message.';
      await ingestQrStatus(this.deps.prisma, c.account, {
        id,
        status,
        ...(status === 'failed' ? { error: refused } : {}),
      });
      if (status === 'failed') {
        const ref = await this.deps.prisma.messageRef.findUnique({
          where: { channelAccountId_externalId: { channelAccountId: c.account, externalId: id } },
        });
        if (ref)
          await this.deps.prisma.whatsAppQrSend.updateMany({
            where: { id: ref.messageId },
            data: { status: 'failed', error: refused },
          });
      }
      this.deps.live(['inbox']);
    } catch (e) {
      this.deps.log.error('tick not saved', { account: c.account, error: String(e) });
    }
  }

  // ───────────── Housekeeping ─────────────

  /** Marks messages as not sent, in the chat and in the log. */
  async failSends(where: Prisma.WhatsAppQrSendWhereInput, reason: string): Promise<number> {
    const { prisma } = this.deps;
    const rows = await prisma.whatsAppQrSend.findMany({
      where,
      select: { id: true, messageCreatedAt: true, status: true },
      take: 500,
    });
    for (const r of rows)
      await prisma.$transaction(async (tx) => {
        const mine = await tx.whatsAppQrSend.updateMany({
          where: { id: r.id, status: r.status },
          data: { status: 'failed', error: reason },
        });
        if (mine.count)
          await tx.message.updateMany({
            where: { id: r.id, createdAt: r.messageCreatedAt, status: 'queued' },
            data: { status: 'failed', error: { message: reason } },
          });
      });
    if (rows.length) this.deps.live(['inbox']);
    return rows.length;
  }

  private failWaiting(account: string, reason: string): Promise<number> {
    return this.failSends({ channelAccountId: account, status: 'queued' }, reason);
  }

  private async giveUpOldSends(): Promise<void> {
    const now = Date.now();
    await this.failSends(
      { status: 'queued', createdAt: { lt: new Date(now - QUEUE_HOURS * 3_600_000) } },
      `Not sent: the number was not connected or busy for ${String(QUEUE_HOURS)} hours.`,
    );
    await this.failSends(
      { status: 'sending', attemptedAt: { lt: new Date(now - STUCK_MS) } },
      'Sending was interrupted. Check on the phone whether the customer got it.',
    );
  }

  /** Files of received messages, fetched through the phone's own connection. */
  private async sweepMedia(): Promise<void> {
    const { prisma, media } = this.deps;
    if (!media) return;
    const open = [...this.connections.values()].filter((c) => c.open && c.socket);
    if (!open.length) return;
    const rows = await prisma.$queryRaw<{ id: string; account: string }[]>`
      SELECT a.id, c.channel_account_id::text AS account
      FROM attachments a JOIN conversations c ON c.id = a.conversation_id
      WHERE a.status = 'pending' AND a.external_media_id IS NULL
        AND c.channel_account_id = ANY(${open.map((c) => c.account)}::uuid[])
        AND a.attempts < ${MEDIA_ATTEMPTS}
        AND a.created_at > now() - make_interval(days => ${MEDIA_DAYS})
        AND (a.attempts = 0 OR a.updated_at < now() - (interval '20 seconds' * a.attempts * a.attempts))
      ORDER BY a.message_created_at DESC
      LIMIT 5`;
    for (const r of rows) {
      const socket = this.connections.get(r.account)?.socket;
      if (socket) await this.fetchFile(socket, media, r.id);
    }
    if (rows.length) this.deps.live(['inbox']);
  }

  private async fetchFile(
    socket: LinkedSocket,
    media: Pick<MediaDeps, 'store' | 'clamav'>,
    id: string,
  ): Promise<void> {
    const { prisma } = this.deps;
    const att = await prisma.attachment.update({
      where: { id },
      data: { attempts: { increment: 1 } },
    });
    const fail = (error: string, final: boolean) =>
      prisma.attachment.update({
        where: { id },
        data: { error, ...(final ? { status: 'failed' as const } : {}) },
      });
    const message = await prisma.message.findUnique({
      where: { id_createdAt: { id: att.messageId, createdAt: att.messageCreatedAt } },
      select: { raw: true },
    });
    const web = (message?.raw as { wa_web?: unknown } | null)?.wa_web;
    if (typeof web !== 'string') {
      await fail('WhatsApp did not say where this file is.', true);
      return;
    }
    try {
      const bytes = await socket.download(web);
      if (bytes.byteLength > MAX_MEDIA_BYTES) {
        await fail('File is larger than WhatsApp allows.', true);
        return;
      }
      const blocked = await storeMedia({ prisma, ...media }, att, bytes, undefined);
      if (blocked) await fail(blocked, true);
    } catch (e) {
      await fail(e instanceof Error ? e.message : String(e), att.attempts >= MEDIA_ATTEMPTS);
    }
  }
}
