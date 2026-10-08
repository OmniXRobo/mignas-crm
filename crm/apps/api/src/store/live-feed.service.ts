import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@flydesk/db';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { sha256 } from '../auth/tokens.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { PrismaService } from '../prisma/prisma.service.js';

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
  updatedAt: string | null;
  /** True when the EA has posted within the last two minutes. */
  online: boolean;
  snapshot: LiveSnapshot | null;
  history: LivePoint[];
}

export interface StaffLiveFeedView {
  id: string;
  name: string;
  enabled: boolean;
  sortOrder: number;
  updatedAt: string | null;
  online: boolean;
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
  ) {}

  private online(updatedAt: Date | null): boolean {
    return Boolean(updatedAt && Date.now() - updatedAt.getTime() < ONLINE_MS);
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
        updatedAt: f.updatedAt?.toISOString() ?? null,
        online: this.online(f.updatedAt),
        snapshot: snap.success ? snap.data : null,
        history: Array.isArray(f.history) ? (f.history as unknown as LivePoint[]) : [],
      };
    });
  }

  async list(actor: StaffActor): Promise<StaffLiveFeedView[]> {
    const rows = await this.prisma.db.liveFeed.findMany({
      where: { organizationId: actor.organizationId, deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((f) => ({
      id: f.id,
      name: f.name,
      enabled: f.enabled,
      sortOrder: f.sortOrder,
      updatedAt: f.updatedAt?.toISOString() ?? null,
      online: this.online(f.updatedAt),
    }));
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
      enabled?: boolean | undefined;
      sortOrder?: number | undefined;
    },
  ): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      const r = await tx.liveFeed.updateMany({
        where: { id, organizationId: actor.organizationId, deletedAt: null },
        data: input,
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
      const r = await tx.liveFeed.updateMany({
        where: { id, organizationId: actor.organizationId, deletedAt: null },
        data: { deletedAt: new Date(), enabled: false },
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
