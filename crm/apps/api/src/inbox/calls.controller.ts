import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseInterceptors,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type CallConfig,
  callPermissionRequestSchema,
  callSdpSchema,
  type CallView,
  type MessageView,
  startCallSchema,
} from '@flydesk/shared';
import type { z } from 'zod';
import { Can, Staff } from '../auth/decorators.js';
import { LiveInterceptor } from '../live/live.interceptor.js';
import type { StaffActor } from '../auth/principal.js';
import { ApiZodBody, ZodBody } from '../common/zod.js';
import { CallsService } from './calls.service.js';

/** WhatsApp voice calls; the browser does the WebRTC side (ADR 0018). */
@ApiTags('inbox')
@Controller('inbox')
@UseInterceptors(LiveInterceptor)
export class CallsController {
  constructor(private readonly calls: CallsService) {}

  @Can('conversation.reply')
  @Get('calls/config')
  config(): CallConfig {
    return this.calls.config();
  }

  /** Polled every couple of seconds by the staff app until realtime arrives. */
  @Can('conversation.reply')
  @Get('calls/active')
  active(@Staff() actor: StaffActor): Promise<CallView[]> {
    return this.calls.active(actor);
  }

  @Can('conversation.read')
  @Get('calls/:id')
  get(@Staff() actor: StaffActor, @Param('id', new ParseUUIDPipe()) id: string): Promise<CallView> {
    return this.calls.get(actor, id);
  }

  @Can('conversation.reply')
  @Post('calls/:id/accept')
  @HttpCode(200)
  @ApiZodBody(callSdpSchema)
  accept(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(callSdpSchema) body: z.output<typeof callSdpSchema>,
  ): Promise<CallView> {
    return this.calls.accept(actor, id, body.sdp);
  }

  @Can('conversation.reply')
  @Post('calls/:id/reject')
  @HttpCode(204)
  async reject(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.calls.reject(actor, id);
  }

  @Can('conversation.reply')
  @Post('calls/:id/hang-up')
  @HttpCode(204)
  async hangUp(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.calls.hangUp(actor, id);
  }

  @Can('conversation.reply')
  @Post('conversations/:id/call')
  @HttpCode(200)
  @ApiZodBody(startCallSchema)
  start(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(startCallSchema) body: z.output<typeof startCallSchema>,
  ): Promise<CallView> {
    return this.calls.start(actor, id, body.clientId, body.sdp);
  }

  @Can('conversation.reply')
  @Post('conversations/:id/call-permission')
  @HttpCode(200)
  @ApiZodBody(callPermissionRequestSchema)
  requestPermission(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(callPermissionRequestSchema) body: z.output<typeof callPermissionRequestSchema>,
  ): Promise<MessageView> {
    return this.calls.requestPermission(actor, id, body.clientId);
  }
}
