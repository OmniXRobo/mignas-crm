import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@flydesk/db';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { sha256 } from '../auth/tokens.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { seesFounders } from '../users/founder-privacy.js';
import type { AgentActor } from './agent.service.js';

const MT5_PASSWORD_CONTEXT = 'live_feed.mt5_password';
/** Screens the MT5 server runs side by side (each is one MetaTrader under Wine). */
export const MAX_SCREEN_SLOTS = 4;
/** The agent reports every few seconds; a screen silent for longer is shown as offline. */
const SCREEN_ONLINE_MS = 2 * 60_000;

/** The Founder's MT5 account for one feed. Leaving the password out keeps the saved one. */
export const mt5AccountSchema = z.object({
  login: z
    .string()
    .trim()
    .regex(/^\d{3,15}$/, 'The MT5 account number has only digits.'),
  server: z.string().trim().min(2).max(120),
  password: z.string().min(4).max(64).optional(),
  passwordKind: z.enum(['master', 'investor']),
  symbol: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._#+-]{2,30}$/)
    .default('XAUUSD'),
});
export type Mt5AccountInput = z.output<typeof mt5AccountSchema>;

export const screenStatusSchema = z.object({
  status: z.enum(['starting', 'running', 'error']),
});

/** What the MT5 server agent needs to run one screen. */
export interface AgentScreen {
  id: string;
  name: string;
  slot: number;
  version: number;
  login: string;
  server: string;
  password: string;
  passwordKind: 'master' | 'investor';
  symbol: string;
}

export interface StaffScreenView {
  login: string;
  server: string;
  passwordKind: 'master' | 'investor';
  symbol: string;
  slot: number | null;
  status: string | null;
  seenAt: string | null;
  online: boolean;
}

const num = z.number();
const text = (max: number) => z.string().max(max);

/** What the OmniX Live Feed EA posts every few seconds (docs/integrations/mt5-live-feed.md). */
export const liveSnapshotSchema = z.object({
  account: z.object({
    login: text(20),
    server: text(120),
    company: text(120).optional(),
    currency: text(10),
    leverage: z.number().int().min(0).max(100_000).optional(),
    balance: num,
    equity: num,
    margin: num,
    freeMargin: num,
    profit: num,
  }),
  positions: z
    .array(
      z.object({
        ticket: text(30),
        symbol: text(40),
        type: z.enum(['buy', 'sell']),
        volume: num,
        openPrice: num,
        currentPrice: num,
        sl: num.optional(),
        tp: num.optional(),
        profit: num,
        openTime: z.iso.datetime({ offset: true }),
      }),
    )
    .max(500),
  deals: z
    .array(
      z.object({
        ticket: text(30),
        symbol: text(40),
        type: z.enum(['buy', 'sell']),
        volume: num,
        price: num,
        profit: num,
        time: z.iso.datetime({ offset: true }),
      }),
    )
    .max(100),
});
export type LiveSnapshot = z.output<typeof liveSnapshotSchema>;

export interface LivePoint {
  t: string;
  equity: number;
  balance: number;
}

export interface LiveFeedView {
  id: string;
  name: string;
  /** The EA running on this account, when set. */
  eaName: string | null;
  updatedAt: string | null;
  /** True when the EA has posted within the last two minutes. */
  online: boolean;
  snapshot: LiveSnapshot | null;
  history: LivePoint[];
  /** True when the live MT5 screen of this account is being filmed right now. */
  screen: boolean;
}

export interface StaffLiveFeedView {
  id: string;
  name: string;
  eaName: string | null;
  enabled: boolean;
  sortOrder: number;
  updatedAt: string | null;
  online: boolean;
  /** The MT5 account behind the screen; only the Founder sees it (null for everyone else). */
  mt5: StaffScreenView | null;
}

/** One chart point every five minutes, a week of them. */
const POINT_EVERY_MS = 5 * 60_000;
const MAX_POINTS = 2016;
const ONLINE_MS = 2 * 60_000;

/** Our own MT5 accounts, streamed live to the client dashboard (item 18). */
@Injectable()
export class LiveFeedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
  ) {}

  private online(updatedAt: Date | null): boolean {
    return Boolean(updatedAt && Date.now() - updatedAt.getTime() < ONLINE_MS);
  }

  private screenLive(f: {
    screenSlot: number | null;
    screenStatus: string | null;
    screenSeenAt: Date | null;
  }): boolean {
    return Boolean(
      f.screenSlot &&
      f.screenStatus === 'running' &&
      f.screenSeenAt &&
      Date.now() - f.screenSeenAt.getTime() < SCREEN_ONLINE_MS,
    );
  }

  private assertFounder(actor: StaffActor): void {
    if (!seesFounders(actor)) throw Problem.forbidden();
  }

  /** For the portal: enabled feeds with their latest picture and chart. */
  async forClients(organizationId: string): Promise<LiveFeedView[]> {
    const rows = await this.prisma.db.liveFeed.findMany({
      where: { organizationId, enabled: true, deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((f) => {
      const snap = liveSnapshotSchema.safeParse(f.snapshot);
      return {
        id: f.id,
        name: f.name,
        eaName: f.eaName,
        updatedAt: f.updatedAt?.toISOString() ?? null,
        online: this.online(f.updatedAt),
        snapshot: snap.success ? snap.data : null,
        history: Array.isArray(f.history) ? (f.history as unknown as LivePoint[]) : [],
        screen: this.screenLive(f),
      };
    });
  }

  async list(actor: StaffActor): Promise<StaffLiveFeedView[]> {
    const rows = await this.prisma.db.liveFeed.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    const founder = seesFounders(actor);
    return rows.map((f) => ({
      id: f.id,
      name: f.name,
      eaName: f.eaName,
      enabled: f.enabled,
      sortOrder: f.sortOrder,
      updatedAt: f.updatedAt?.toISOString() ?? null,
      online: this.online(f.updatedAt),
      mt5:
        founder && f.mt5Login && f.mt5Server
          ? {
              login: f.mt5Login,
              server: f.mt5Server,
              passwordKind: f.mt5PasswordKind === 'master' ? 'master' : 'investor',
              symbol: f.screenSymbol,
              slot: f.screenSlot,
              status: f.screenStatus,
              seenAt: f.screenSeenAt?.toISOString() ?? null,
              online: this.screenLive(f),
            }
          : null,
    }));
  }

  /**
   * Sets or replaces the MT5 account a feed's screen runs (Founder only). The MT5 server agent
   * picks the change up within seconds and restarts that screen with the new account.
   */
  async setMt5(actor: StaffActor, id: string, input: Mt5AccountInput): Promise<void> {
    this.assertFounder(actor);
    await this.prisma.db.$transaction(async (tx) => {
      const feed = await tx.liveFeed.findFirst({
        where: { id, organizationId: actor.organizationId, deletedAt: null },
      });
      if (!feed) throw Problem.notFound();
      if (!input.password && !feed.mt5PasswordEnc)
        throw Problem.validation([{ path: 'password', message: 'Enter the MT5 password.' }]);
      let slot = feed.screenSlot;
      if (!slot) {
        const taken = new Set(
          (
            await tx.liveFeed.findMany({
              where: {
                organizationId: actor.organizationId,
                deletedAt: null,
                NOT: { screenSlot: null },
              },
              select: { screenSlot: true },
            })
          ).map((r) => r.screenSlot),
        );
        slot =
          Array.from({ length: MAX_SCREEN_SLOTS }, (_, i) => i + 1).find((s) => !taken.has(s)) ??
          null;
        if (!slot)
          throw Problem.conflict(
            `The MT5 server runs ${MAX_SCREEN_SLOTS} screens at most. Remove an account first.`,
          );
      }
      await tx.liveFeed.update({
        where: { id },
        data: {
          mt5Login: input.login,
          mt5Server: input.server,
          mt5PasswordKind: input.passwordKind,
          ...(input.password
            ? { mt5PasswordEnc: this.crypto.encrypt(input.password, MT5_PASSWORD_CONTEXT) }
            : {}),
          screenSymbol: input.symbol,
          screenSlot: slot,
          screenVersion: { increment: 1 },
          screenStatus: 'starting',
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'store.live_screen_set',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'live_feed',
        entityId: id,
        // Never the password.
        diff: {
          login: input.login,
          server: input.server,
          passwordKind: input.passwordKind,
          symbol: input.symbol,
          passwordChanged: Boolean(input.password),
        },
      });
    });
  }

  /** Takes the MT5 account off a feed (Founder only); the agent stops and deletes that screen. */
  async clearMt5(actor: StaffActor, id: string): Promise<void> {
    this.assertFounder(actor);
    await this.prisma.db.$transaction(async (tx) => {
      const r = await tx.liveFeed.updateMany({
        where: { id, organizationId: actor.organizationId, deletedAt: null },
        data: {
          mt5Login: null,
          mt5Server: null,
          mt5PasswordEnc: null,
          mt5PasswordKind: null,
          screenSlot: null,
          screenStatus: null,
          screenSeenAt: null,
          screenVersion: { increment: 1 },
        },
      });
      if (!r.count) throw Problem.notFound();
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'store.live_screen_removed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'live_feed',
        entityId: id,
      });
    });
  }

  /** The screens the MT5 server agent must run, with the decrypted password. */
  async agentScreens(agent: AgentActor): Promise<AgentScreen[]> {
    const rows = await this.prisma.db.liveFeed.findMany({
      where: {
        organizationId: agent.organizationId,
        deletedAt: null,
        NOT: [
          { screenSlot: null },
          { mt5Login: null },
          { mt5Server: null },
          { mt5PasswordEnc: null },
        ],
      },
      orderBy: { screenSlot: 'asc' },
    });
    return rows.map((f) => ({
      id: f.id,
      name: f.name,
      slot: f.screenSlot ?? 0,
      version: f.screenVersion,
      login: f.mt5Login ?? '',
      server: f.mt5Server ?? '',
      password: f.mt5PasswordEnc ? this.crypto.decrypt(f.mt5PasswordEnc, MT5_PASSWORD_CONTEXT) : '',
      passwordKind: f.mt5PasswordKind === 'master' ? 'master' : 'investor',
      symbol: f.screenSymbol,
    }));
  }

  async agentScreenStatus(
    agent: AgentActor,
    id: string,
    status: z.output<typeof screenStatusSchema>['status'],
  ): Promise<void> {
    const r = await this.prisma.db.liveFeed.updateMany({
      where: {
        id,
        organizationId: agent.organizationId,
        deletedAt: null,
        NOT: { screenSlot: null },
      },
      data: { screenStatus: status, screenSeenAt: new Date() },
    });
    if (!r.count) throw Problem.notFound();
  }

  /** The screen slot a client may watch, or not found when that screen is not live. */
  async clientScreenSlot(organizationId: string, id: string): Promise<number> {
    const f = await this.prisma.db.liveFeed.findFirst({
      where: { id, organizationId, enabled: true, deletedAt: null },
    });
    if (!f || !this.screenLive(f) || !f.screenSlot) throw Problem.notFound();
    return f.screenSlot;
  }

  async create(actor: StaffActor, name: string): Promise<{ id: string; token: string }> {
    const token = `omxf_${randomBytes(32).toString('base64url')}`;
    return this.prisma.db.$transaction(async (tx) => {
      const f = await tx.liveFeed.create({
        data: {
          organizationId: actor.organizationId,
          name,
          tokenHash: sha256(token),
          createdBy: actor.userId,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'store.live_feed_created',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'live_feed',
        entityId: f.id,
        diff: { name },
      });
      return { id: f.id, token };
    });
  }

  async update(
    actor: StaffActor,
    id: string,
    input: {
      name?: string | undefined;
      eaName?: string | null | undefined;
      enabled?: boolean | undefined;
      sortOrder?: number | undefined;
    },
  ): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      const r = await tx.liveFeed.updateMany({
        where: { id, organizationId: actor.organizationId, deletedAt: null },
        data: {
          ...input,
          // An empty EA name clears it.
          ...(input.eaName !== undefined ? { eaName: input.eaName?.trim() || null } : {}),
        },
      });
      if (!r.count) throw Problem.notFound();
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'store.live_feed_updated',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'live_feed',
        entityId: id,
        diff: input,
      });
    });
  }

  async remove(actor: StaffActor, id: string): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      const feed = await tx.liveFeed.findFirst({
        where: { id, organizationId: actor.organizationId, deletedAt: null },
        select: { mt5Login: true },
      });
      // A feed with an MT5 account behind it is the Founder's to delete.
      if (feed?.mt5Login) this.assertFounder(actor);
      const r = await tx.liveFeed.updateMany({
        where: { id, organizationId: actor.organizationId, deletedAt: null },
        data: {
          deletedAt: new Date(),
          enabled: false,
          mt5PasswordEnc: null,
          screenSlot: null,
          screenStatus: null,
          screenVersion: { increment: 1 },
        },
      });
      if (!r.count) throw Problem.notFound();
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'store.live_feed_removed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'live_feed',
        entityId: id,
      });
    });
  }

  /** The feed EA's post. Adds a chart point when the last one is five minutes old. */
  async push(header: string | undefined, snapshot: LiveSnapshot): Promise<void> {
    const token = header?.match(/^Bearer\s+(omxf_[A-Za-z0-9_-]{20,})$/)?.[1];
    if (!token) throw Problem.unauthenticated();
    const feed = await this.prisma.db.liveFeed.findUnique({ where: { tokenHash: sha256(token) } });
    if (!feed || feed.deletedAt) throw Problem.unauthenticated();
    const now = new Date();
    const history = Array.isArray(feed.history) ? (feed.history as unknown as LivePoint[]) : [];
    const last = history.at(-1);
    const next =
      !last || now.getTime() - new Date(last.t).getTime() >= POINT_EVERY_MS
        ? [
            ...history,
            {
              t: now.toISOString(),
              equity: snapshot.account.equity,
              balance: snapshot.account.balance,
            },
          ].slice(-MAX_POINTS)
        : history;
    await this.prisma.db.liveFeed.update({
      where: { id: feed.id },
      data: {
        snapshot: snapshot,
        history: next as unknown as Prisma.InputJsonValue,
        updatedAt: now,
      },
    });
  }
}
