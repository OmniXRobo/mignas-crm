import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { TypingNow } from '@flydesk/shared';
import { Can, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { LiveService } from '../live/live.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { hiddenUserIds } from '../users/founder-privacy.js';
import { InboxService } from './inbox.service.js';

/**
 * "Someone is replying" (ADR 0021): while a colleague types in a chat, others who have it open
 * see it, so two people don't answer the same customer. Kept out of InboxController so a
 * keystroke ping only refreshes this line, not every chat list.
 */
@ApiTags('inbox')
@Controller('inbox/conversations/:id/typing')
export class TypingController {
  constructor(
    private readonly inbox: InboxService,
    private readonly live: LiveService,
    private readonly prisma: PrismaService,
  ) {}

  @Can('conversation.reply')
  @Post()
  @HttpCode(204)
  async ping(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    const row = await this.inbox.load(actor, id);
    if (!this.inbox.allowed(actor, 'conversation.reply', row)) throw Problem.forbidden();
    await this.live.setTyping(row.id, actor.userId);
    this.live.publish(['typing']);
  }

  @Can('conversation.read')
  @Get()
  async now(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<TypingNow> {
    const row = await this.inbox.load(actor, id);
    const ids = (await this.live.typing(row.id)).filter((u) => u !== actor.userId);
    if (!ids.length) return { people: [] };
    const hidden = new Set(await hiddenUserIds(this.prisma, actor));
    const users = await this.prisma.db.user.findMany({
      where: { id: { in: ids }, organizationId: actor.organizationId },
      select: { id: true, displayName: true },
    });
    return {
      people: users.map((u) => ({ name: hidden.has(u.id) ? null : u.displayName })),
    };
  }
}
