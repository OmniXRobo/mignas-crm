import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { type ChainReport, verifyOrganizationChain } from '@flydesk/db';
import { z } from 'zod';
import { Can, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { ZodPipe } from '../common/zod.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hiddenUserIds } from '../users/founder-privacy.js';

const listSchema = z.object({
  before: z.coerce.bigint().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  actorId: z.uuid().optional(),
  action: z.string().max(100).optional(),
  entityType: z.string().max(60).optional(),
  entityId: z.string().max(100).optional(),
});

export interface AuditRow {
  seq: string;
  createdAt: string;
  actorType: string;
  actorId: string | null;
  actorName: string | null;
  impersonatorId: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  outcome: string;
  diff: unknown;
  metadata: unknown;
  ip: string | null;
  requestId: string | null;
}

@ApiTags('audit')
@Controller('audit-logs')
export class AuditController {
  constructor(private readonly prisma: PrismaService) {}

  /** Newest first, cursor = seq. */
  @Can('audit_log.read')
  @Get()
  async list(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(listSchema)) q: z.infer<typeof listSchema>,
  ): Promise<{ items: AuditRow[]; nextBefore: string | null }> {
    const hidden = await hiddenUserIds(this.prisma, actor);
    const rows = await this.prisma.db.auditLog.findMany({
      where: {
        organizationId: actor.organizationId,
        // Nothing done by, on behalf of, or to a Founder is shown to anyone else. Spelled out with
        // explicit nulls because SQL `NOT IN` drops rows whose column is null.
        ...(hidden.length
          ? {
              AND: [
                { OR: [{ actorId: null }, { actorId: { notIn: hidden } }] },
                { OR: [{ impersonatorId: null }, { impersonatorId: { notIn: hidden } }] },
                {
                  OR: [
                    { entityType: null },
                    { entityType: { not: 'user' } },
                    { entityId: null },
                    { entityId: { notIn: hidden } },
                  ],
                },
              ],
            }
          : {}),
        ...(q.before ? { seq: { lt: q.before } } : {}),
        ...(q.actorId ? { actorId: q.actorId } : {}),
        ...(q.action ? { action: { startsWith: q.action } } : {}),
        ...(q.entityType ? { entityType: q.entityType } : {}),
        ...(q.entityId ? { entityId: q.entityId } : {}),
      },
      orderBy: { seq: 'desc' },
      take: q.limit,
    });
    const actorIds = [
      ...new Set(rows.map((r) => r.actorId).filter((x): x is string => x !== null)),
    ];
    const names = new Map(
      (
        await this.prisma.db.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, displayName: true },
        })
      ).map((u) => [u.id, u.displayName]),
    );
    return {
      items: rows.map((r) => ({
        seq: r.seq.toString(),
        createdAt: r.createdAt.toISOString(),
        actorType: r.actorType,
        actorId: r.actorId,
        actorName: r.actorId ? (names.get(r.actorId) ?? null) : null,
        impersonatorId: r.impersonatorId,
        action: r.action,
        entityType: r.entityType,
        entityId: r.entityId,
        outcome: r.outcome,
        diff: r.diff,
        metadata: r.metadata,
        ip: r.ip,
        requestId: r.requestId,
      })),
      nextBefore: rows.length === q.limit ? (rows[rows.length - 1]?.seq.toString() ?? null) : null,
    };
  }

  /** Re-computes the whole hash chain. Any edit or deletion shows up as the first broken seq. */
  @Can('audit_log.read')
  @Get('verify')
  verify(@Staff() actor: StaffActor): Promise<ChainReport> {
    return verifyOrganizationChain(this.prisma.db, actor.organizationId);
  }
}
