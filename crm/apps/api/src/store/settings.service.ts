import { Injectable } from '@nestjs/common';
import type { Prisma } from '@flydesk/db';
import { type IbSettings, ibSettingsSchema } from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Organization-wide settings kept as JSON per key (app_settings). */
@Injectable()
export class AppSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Reads a setting, falling back to `fallback` when unset or no longer valid. */
  async get<S extends z.ZodType>(
    organizationId: string,
    key: string,
    schema: S,
    fallback: z.output<S>,
  ): Promise<z.output<S>> {
    const row = await this.prisma.db.appSetting.findUnique({
      where: { organizationId_key: { organizationId, key } },
    });
    if (!row) return fallback;
    const parsed = schema.safeParse(row.value);
    return parsed.success ? parsed.data : fallback;
  }

  async set(
    actor: StaffActor,
    key: string,
    value: Prisma.InputJsonValue,
    /** What goes in the audit log; secrets are left out by the caller. */
    auditValue: Prisma.InputJsonValue = value,
  ): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      await tx.appSetting.upsert({
        where: { organizationId_key: { organizationId: actor.organizationId, key } },
        create: { organizationId: actor.organizationId, key, value, updatedBy: actor.userId },
        update: { value, updatedBy: actor.userId },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'settings.updated',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'app_setting',
        entityId: null,
        diff: { key, value: auditValue },
      });
    });
  }

  ib(organizationId: string): Promise<IbSettings> {
    return this.get(organizationId, 'store.ib', ibSettingsSchema, {
      link: null,
      broker: null,
      note: null,
    });
  }
}
