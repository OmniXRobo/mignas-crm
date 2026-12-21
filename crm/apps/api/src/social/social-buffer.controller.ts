import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  socialAccountProviderSchema,
  socialBufferChannelSchema,
  socialBufferJobActionSchema,
  socialBufferJobsQuerySchema,
  type SocialBufferJobsView,
  socialBufferPauseSchema,
  socialBufferSettingsSchema,
  socialBufferTestSchema,
  type SocialBufferTestView,
  type SocialBufferView,
} from '@flydesk/shared';
import type { z } from 'zod';
import { Can, RequiresModule, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { SocialBufferService } from './social-buffer.service.js';
import { SocialLiveInterceptor } from './social-live.interceptor.js';

/**
 * Settings → Social media → X → Buffer API, and the Buffer queue (ADR 0070). Buffer publishes
 * X only. Connection settings need `social_account.manage`; the queue and dashboard need it or
 * `social_post.approve` (checked in the service).
 */
@ApiTags('social')
@Controller('social/buffer')
@RequiresModule('social')
@UseInterceptors(SocialLiveInterceptor)
export class SocialBufferController {
  constructor(private readonly buffer: SocialBufferService) {}

  @Get()
  view(@Staff() actor: StaffActor): Promise<SocialBufferView> {
    return this.buffer.view(actor);
  }

  @Can('social_account.manage')
  @Put()
  @ApiZodBody(socialBufferSettingsSchema)
  save(
    @Staff() actor: StaffActor,
    @ZodBody(socialBufferSettingsSchema) body: z.output<typeof socialBufferSettingsSchema>,
  ): Promise<SocialBufferView> {
    return this.buffer.save(actor, body);
  }

  /** Test Connection: a pasted key (nothing saved) or the saved one. One request to Buffer. */
  @Can('social_account.manage')
  @Post('test')
  @HttpCode(200)
  @ApiZodBody(socialBufferTestSchema)
  test(
    @Staff() actor: StaffActor,
    @ZodBody(socialBufferTestSchema) body: z.output<typeof socialBufferTestSchema>,
  ): Promise<SocialBufferTestView> {
    return this.buffer.test(actor, body);
  }

  /** Fetch Connected Accounts / Refresh Account. */
  @Can('social_account.manage')
  @Post('channels/refresh')
  @HttpCode(200)
  refresh(@Staff() actor: StaffActor): Promise<SocialBufferView> {
    return this.buffer.fetchChannels(actor);
  }

  @Can('social_account.manage')
  @Put('channels/:id')
  @ApiZodBody(socialBufferChannelSchema)
  channel(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(socialBufferChannelSchema) body: z.output<typeof socialBufferChannelSchema>,
  ): Promise<SocialBufferView> {
    return this.buffer.setChannel(actor, id, body);
  }

  /** Publishing provider of one X account: Buffer or X's own API. */
  @Can('social_account.manage')
  @Put('accounts/:id/provider')
  @ApiZodBody(socialAccountProviderSchema)
  provider(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(socialAccountProviderSchema) body: z.output<typeof socialAccountProviderSchema>,
  ): Promise<SocialBufferView> {
    return this.buffer.setProvider(actor, id, body.publishVia);
  }

  @Can('social_account.manage')
  @Post('pause')
  @HttpCode(200)
  @ApiZodBody(socialBufferPauseSchema)
  pause(
    @Staff() actor: StaffActor,
    @ZodBody(socialBufferPauseSchema) body: z.output<typeof socialBufferPauseSchema>,
  ): Promise<SocialBufferView> {
    return this.buffer.pause(actor, true, body);
  }

  @Can('social_account.manage')
  @Post('resume')
  @HttpCode(200)
  resume(@Staff() actor: StaffActor): Promise<SocialBufferView> {
    return this.buffer.pause(actor, false, { reason: null });
  }

  /** Disconnect: deletes the key and switches Buffer off. */
  @Can('social_account.manage')
  @Delete()
  disconnect(@Staff() actor: StaffActor): Promise<SocialBufferView> {
    return this.buffer.disconnect(actor);
  }

  @Get('jobs')
  jobs(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(socialBufferJobsQuerySchema))
    q: z.output<typeof socialBufferJobsQuerySchema>,
  ): Promise<SocialBufferJobsView> {
    return this.buffer.jobs(actor, q);
  }

  /** Retry, approve, cancel or edit one queued X post. */
  @Post('jobs/:id')
  @HttpCode(204)
  @ApiZodBody(socialBufferJobActionSchema)
  async act(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(socialBufferJobActionSchema) body: z.output<typeof socialBufferJobActionSchema>,
  ): Promise<void> {
    await this.buffer.action(actor, id, body);
  }
}
