import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { LICENCE_KEY_CONTEXT } from '@flydesk/store';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { sha256 } from '../auth/tokens.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { MediaService } from '../media/media.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AccountsService, MT5_PASSWORD_CONTEXT } from './accounts.service.js';

export interface AgentActor {
  id: string;
  organizationId: string;
}

/** One thing for the agent to do on the MT5 server. */
export interface AgentJob {
  accountId: string;
  action: 'install' | 'stop';
  server: string;
  login: string;
  /** Only for install. */
  password?: string;
  product?: {
    slug: string;
    name: string;
    model: string;
    /** Download with GET /agent/files/:id. */
    eaFileId: string | null;
    presetFileId: string | null;
  };
  licenceKey?: string | null;
}

export const agentStatusSchema = z.object({
  status: z.enum(['installing', 'running', 'stopped', 'error']),
  note: z.string().trim().max(500).optional(),
});

export const heartbeatSchema = z.object({
  /** Accounts whose terminal is running with the EA attached right now. */
  running: z.array(z.uuid()).max(2000),
});

export interface AgentView {
  id: string;
  name: string;
  lastSeenAt: string | null;
  createdAt: string;
  revoked: boolean;
}

/** An agent that has not polled for this long is shown as offline. */
const RUNNING_STALE_MS = 5 * 60_000;

/**
 * The OmniX MT5 agent: a small program on our Windows MT5 server (docs/integrations/mt5-agent.md)
 * that asks for work, installs or stops EAs on clients' accounts and reports back. It signs in
 * with a token made here and shown once.
 */
@Injectable()
export class AgentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly accounts: AccountsService,
    private readonly media: MediaService,
  ) {}

  // ───────────── Staff: tokens ─────────────

  async list(actor: StaffActor): Promise<AgentView[]> {
    const rows = await this.prisma.db.eaAgent.findMany({
      where: { organizationId: actor.organizationId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((a) => ({
      id: a.id,
      name: a.name,
      lastSeenAt: a.lastSeenAt?.toISOString() ?? null,
      createdAt: a.createdAt.toISOString(),
      revoked: a.revokedAt !== null,
    }));
  }

  async create(actor: StaffActor, name: string): Promise<{ id: string; token: string }> {
    const token = `omxa_${randomBytes(32).toString('base64url')}`;
    return this.prisma.db.$transaction(async (tx) => {
      const a = await tx.eaAgent.create({
        data: {
          organizationId: actor.organizationId,
          name,
          tokenHash: sha256(token),
          createdBy: actor.userId,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'store.agent_created',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'ea_agent',
        entityId: a.id,
        diff: { name },
      });
      return { id: a.id, token };
    });
  }

  async revoke(actor: StaffActor, id: string): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      const r = await tx.eaAgent.updateMany({
        where: { id, organizationId: actor.organizationId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (!r.count) throw Problem.notFound();
      // Its accounts go back to the queue for another agent.
      await tx.tradingAccount.updateMany({
        where: { agentId: id, setupStatus: { in: ['installing', 'running'] } },
        data: { agentId: null, setupStatus: 'queued' },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'store.agent_revoked',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'ea_agent',
        entityId: id,
      });
    });
  }

  // ───────────── Agent API ─────────────

  async authenticate(header: string | undefined): Promise<AgentActor> {
    const token = header?.match(/^Bearer\s+(omxa_[A-Za-z0-9_-]{20,})$/)?.[1];
    if (!token) throw Problem.unauthenticated();
    const a = await this.prisma.db.eaAgent.findUnique({ where: { tokenHash: sha256(token) } });
    if (!a || a.revokedAt) throw Problem.unauthenticated();
    await this.prisma.db.eaAgent.update({ where: { id: a.id }, data: { lastSeenAt: new Date() } });
    return { id: a.id, organizationId: a.organizationId };
  }

  /**
   * Work for this agent: accounts queued for set-up (claimed so two agents never take the same
   * one) and accounts whose EA must stop. Licences that ran out stop their EA here too.
   */
  async jobs(agent: AgentActor): Promise<AgentJob[]> {
    const now = new Date();
    // Stop EAs whose licence is no longer valid.
    const live = await this.prisma.db.tradingAccount.findMany({
      where: {
        organizationId: agent.organizationId,
        setupStatus: { in: ['queued', 'installing', 'running'] },
      },
      select: { id: true, licenceId: true },
    });
    const licenceIds = [...new Set(live.map((a) => a.licenceId).filter((x): x is string => !!x))];
    const valid = new Set(
      (
        await this.prisma.db.licence.findMany({
          where: {
            id: { in: licenceIds },
            status: 'active',
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          select: { id: true },
        })
      ).map((l) => l.id),
    );
    const invalid = live.filter((a) => !a.licenceId || !valid.has(a.licenceId)).map((a) => a.id);
    if (invalid.length)
      await this.prisma.db.tradingAccount.updateMany({
        where: { id: { in: invalid } },
        data: { setupStatus: 'stopping', setupNote: 'The licence is no longer active.' },
      });
    await this.accounts.reconcileWaiting(agent.organizationId);
    await this.prisma.db.tradingAccount.updateMany({
      where: { organizationId: agent.organizationId, setupStatus: 'queued', agentId: null },
      data: { agentId: agent.id },
    });
    const rows = await this.prisma.db.tradingAccount.findMany({
      where: {
        organizationId: agent.organizationId,
        agentId: agent.id,
        setupStatus: { in: ['queued', 'stopping'] },
      },
      take: 50,
      orderBy: { updatedAt: 'asc' },
    });
    const jobs: AgentJob[] = [];
    for (const a of rows) {
      const login = a.login.replace(/#removed-.*$/, '');
      if (a.setupStatus === 'stopping') {
        jobs.push({ accountId: a.id, action: 'stop', server: a.server, login });
        continue;
      }
      if (!a.productId) continue;
      const product = await this.prisma.db.product.findUnique({
        where: { id: a.productId },
        include: {
          files: {
            where: { deletedAt: null, kind: { in: ['ea', 'preset'] } },
            orderBy: { createdAt: 'desc' },
          },
        },
      });
      if (!product) continue;
      const licence = a.licenceId
        ? await this.prisma.db.licence.findUnique({ where: { id: a.licenceId } })
        : null;
      jobs.push({
        accountId: a.id,
        action: 'install',
        server: a.server,
        login,
        password: this.crypto.decrypt(a.passwordEnc, MT5_PASSWORD_CONTEXT),
        product: {
          slug: product.slug,
          name: product.name,
          model: product.model,
          eaFileId: product.files.find((f) => f.kind === 'ea')?.id ?? null,
          presetFileId: product.files.find((f) => f.kind === 'preset')?.id ?? null,
        },
        licenceKey: licence?.keyEnc
          ? this.crypto.decrypt(licence.keyEnc, LICENCE_KEY_CONTEXT)
          : null,
      });
    }
    return jobs;
  }

  async report(
    agent: AgentActor,
    accountId: string,
    input: z.output<typeof agentStatusSchema>,
  ): Promise<void> {
    const a = await this.prisma.db.tradingAccount.findFirst({
      where: { id: accountId, organizationId: agent.organizationId, agentId: agent.id },
    });
    if (!a) throw Problem.notFound();
    const notes: Record<typeof input.status, string> = {
      installing: 'Setting up on our server.',
      running: 'Running on our server.',
      stopped: 'Stopped.',
      error: 'Set-up failed. Check the account details.',
    };
    await this.prisma.db.tradingAccount.update({
      where: { id: a.id },
      data: {
        setupStatus: input.status,
        setupNote: input.note ?? notes[input.status],
        ...(input.status === 'running' ? { lastHeartbeatAt: new Date() } : {}),
        ...(input.status === 'stopped' ? { agentId: null } : {}),
      },
    });
  }

  async heartbeat(agent: AgentActor, running: string[]): Promise<void> {
    const now = new Date();
    if (running.length)
      await this.prisma.db.tradingAccount.updateMany({
        where: { id: { in: running }, agentId: agent.id, setupStatus: 'running' },
        data: { lastHeartbeatAt: now },
      });
    // Terminals that were running but are no longer reported get set up again.
    await this.prisma.db.tradingAccount.updateMany({
      where: {
        agentId: agent.id,
        setupStatus: 'running',
        id: { notIn: running },
        lastHeartbeatAt: { lt: new Date(now.getTime() - RUNNING_STALE_MS) },
      },
      data: { setupStatus: 'queued', setupNote: 'Restarting on our server.' },
    });
  }

  async file(agent: AgentActor, fileId: string) {
    const f = await this.prisma.db.productFile.findFirst({
      where: {
        id: fileId,
        organizationId: agent.organizationId,
        deletedAt: null,
        kind: { in: ['ea', 'preset'] },
      },
    });
    if (!f) throw Problem.notFound();
    return f;
  }

  open(storageKey: string) {
    return this.media.storage().get(storageKey);
  }
}
