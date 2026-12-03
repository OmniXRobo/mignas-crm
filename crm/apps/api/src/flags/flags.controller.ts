import { Body, Controller, Get, HttpCode, Param, Patch } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { Can, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { ZodPipe } from '../common/zod.js';
import { ModulesService } from '../prisma/modules.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const patchSchema = z.object({ enabled: z.boolean() });

export interface FlagView {
  key: string;
  enabled: boolean;
  description: string;
  updatedAt: string;
}

@ApiTags('feature-flags')
@Controller('feature-flags')
export class FlagsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly modules: ModulesService,
  ) {}

  @Can('feature_flag.read')
  @Get()
  async list(@Staff() actor: StaffActor): Promise<FlagView[]> {
    const flags = await this.prisma.db.featureFlag.findMany({
      where: { organizationId: actor.organizationId },
      orderBy: { key: 'asc' },
    });
    return flags.map((f) => ({
      key: f.key,
      enabled: f.enabled,
      description: f.description,
      updatedAt: f.updatedAt.toISOString(),
    }));
  }

  @Can('feature_flag.manage')
  @Patch(':key')
  @HttpCode(204)
  async set(
    @Staff() actor: StaffActor,
    @Param('key') key: string,
    @Body(new ZodPipe(patchSchema)) body: z.infer<typeof patchSchema>,
  ): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      const flag = await tx.featureFlag.findUnique({
        where: { organizationId_key: { organizationId: actor.organizationId, key } },
      });
      if (!flag) throw Problem.notFound();
      if (flag.enabled === body.enabled) return;
      await tx.featureFlag.update({
        where: { id: flag.id },
        data: { enabled: body.enabled, updatedBy: actor.userId },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'feature_flag.changed',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'feature_flag',
        entityId: key,
        diff: { enabled: { from: flag.enabled, to: body.enabled } },
      });
    });
    this.modules.invalidate(actor.organizationId);
  }
}
