import { Controller, HttpCode, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { ApiZodBody, ZodBody } from '../common/zod.js';
import { PrismaService } from '../prisma/prisma.service.js';

export const pushDeviceSchema = z.object({
  /** Firebase Cloud Messaging registration token from the phone app. */
  token: z
    .string()
    .min(20)
    .max(4096)
    .regex(/^[\w:.-]+$/),
  platform: z.enum(['android', 'ios']),
});

/**
 * Phone-app notifications (ADR 0029). The app registers its Firebase token after sign-in; the
 * worker sends new-chat notifications to it while this session is live.
 */
@ApiTags('push')
@Controller('push')
export class PushController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Put('devices')
  @HttpCode(204)
  @ApiZodBody(pushDeviceSchema)
  async register(
    @Staff() actor: StaffActor,
    @ZodBody(pushDeviceSchema) body: z.infer<typeof pushDeviceSchema>,
  ): Promise<void> {
    // Someone acting as another person must not receive that person's notifications.
    if (actor.impersonatorId) return;
    await this.prisma.db.$transaction(async (tx) => {
      const existing = await tx.pushDevice.findUnique({ where: { token: body.token } });
      const data = {
        organizationId: actor.organizationId,
        userId: actor.userId,
        sessionId: actor.sessionId,
        platform: body.platform,
        lastSeenAt: new Date(),
        revokedAt: null,
      };
      if (existing) {
        await tx.pushDevice.update({ where: { id: existing.id }, data });
        if (existing.userId === actor.userId && !existing.revokedAt) return;
      } else {
        await tx.pushDevice.create({ data: { ...data, token: body.token } });
      }
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'push.device_registered',
        actorId: actor.userId,
        entityType: 'session',
        entityId: actor.sessionId,
        diff: { platform: body.platform },
      });
    });
  }
}
