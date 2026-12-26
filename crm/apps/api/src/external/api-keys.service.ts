import { Inject, Injectable } from '@nestjs/common';
import {
  API_ACCESS,
  API_KEY_PREFIX,
  type ApiKeyCreated,
  type apiKeyInputSchema,
  type ApiKeySetup,
} from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { newToken, sha256 } from '../auth/tokens.js';
import { Problem } from '../common/problem.js';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FOUNDER_LEVEL } from '../users/founder-privacy.js';

const HINT_LENGTH = API_KEY_PREFIX.length + 4;

/** Making, listing and revoking connected apps' keys (ADR 0072). Founder only: `api_key.manage`. */
@Injectable()
export class ApiKeysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Active staff a key may act as; never the Founder (ADR 0015). */
  private candidates(organizationId: string) {
    return {
      organizationId,
      status: 'active' as const,
      deletedAt: null,
      roles: { some: {}, none: { role: { level: FOUNDER_LEVEL } } },
    };
  }

  async setup(actor: StaffActor): Promise<ApiKeySetup> {
    const [keys, staff] = await Promise.all([
      this.prisma.db.apiKey.findMany({
        where: { organizationId: actor.organizationId, revokedAt: null },
        include: { actsAs: { select: { displayName: true, status: true, deletedAt: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.db.user.findMany({
        where: this.candidates(actor.organizationId),
        select: {
          id: true,
          displayName: true,
          roles: { select: { role: { select: { name: true, level: true } } } },
        },
        orderBy: { displayName: 'asc' },
      }),
    ]);
    return {
      baseUrl: `${new URL(this.env.STAFF_ORIGIN).origin}/api/v1/external`,
      keys: keys.map((k) => ({
        id: k.id,
        name: k.name,
        hint: k.hint,
        access: API_ACCESS.filter((a) => k.access.includes(a)),
        actsAs: {
          id: k.actsAsUserId,
          name: k.actsAs.displayName,
          active: k.actsAs.status === 'active' && !k.actsAs.deletedAt,
        },
        createdAt: k.createdAt.toISOString(),
        lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
      })),
      staff: staff.map((u) => ({
        id: u.id,
        name: u.displayName,
        role: u.roles.map((r) => r.role).sort((a, b) => a.level - b.level)[0]?.name ?? '',
      })),
    };
  }

  async create(
    actor: StaffActor,
    input: z.output<typeof apiKeyInputSchema>,
  ): Promise<ApiKeyCreated> {
    const person = await this.prisma.db.user.findFirst({
      where: { id: input.actsAsUserId, ...this.candidates(actor.organizationId) },
      select: { id: true, branchId: true },
    });
    if (!person)
      throw Problem.validation([{ path: 'actsAsUserId', message: 'Choose a member of staff.' }]);
    const key = `${API_KEY_PREFIX}${newToken()}`;
    const id = await this.prisma.db.$transaction(async (tx) => {
      const row = await tx.apiKey.create({
        data: {
          organizationId: actor.organizationId,
          branchId: person.branchId,
          name: input.name,
          keyHash: sha256(key),
          hint: key.slice(0, HINT_LENGTH),
          access: input.access,
          actsAsUserId: person.id,
          createdBy: actor.userId,
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'api_key.created',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'api_key',
        entityId: row.id,
        metadata: { name: input.name, access: input.access, actsAsUserId: person.id },
      });
      return row.id;
    });
    return { id, key };
  }

  async revoke(actor: StaffActor, id: string): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      const done = await tx.apiKey.updateMany({
        where: { id, organizationId: actor.organizationId, revokedAt: null },
        data: { revokedAt: new Date(), revokedBy: actor.userId },
      });
      if (!done.count) throw Problem.notFound();
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'api_key.revoked',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'api_key',
        entityId: id,
      });
    });
  }
}
