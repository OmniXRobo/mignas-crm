import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import {
  type BusinessAppStatus,
  businessAppOwnerSchema,
  linkBusinessAppSchema,
  callingSettingSchema,
  channelAccountInputSchema,
  type ChannelCheck,
  metaAppInputSchema,
  myWhatsAppConnectSchema,
  type MyWhatsAppNumber,
  type MyWhatsAppView,
  type TeamWhatsAppRow,
  type WhatsAppSetupView,
} from '@flydesk/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { Can, Public, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { WhatsAppService } from './whatsapp.service.js';

/** Meta calls these. Signature-checked, public, not rate limited (Meta retries on errors). */
@ApiTags('webhooks')
@Controller('webhooks/meta')
@Public()
@SkipThrottle()
export class MetaWebhookController {
  constructor(private readonly whatsapp: WhatsAppService) {}

  @Get()
  @Header('Content-Type', 'text/plain')
  @ApiExcludeEndpoint()
  verify(
    @Query('hub.mode') mode: unknown,
    @Query('hub.verify_token') token: unknown,
    @Query('hub.challenge') challenge: unknown,
  ): Promise<string> {
    return this.whatsapp.verifySubscription(mode, token, challenge);
  }

  @Post()
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async receive(@Req() req: Request): Promise<void> {
    if (!Buffer.isBuffer(req.body)) throw Problem.validation([{ path: 'body', message: 'Empty.' }]);
    await this.whatsapp.receive(req.body, req.header('x-hub-signature-256'));
  }
}

const enabledSchema = z.object({ enabled: z.boolean() });

/** The Founder's WhatsApp connection screen (Settings > WhatsApp). */
@ApiTags('whatsapp')
@Controller('whatsapp')
export class WhatsAppSetupController {
  constructor(private readonly whatsapp: WhatsAppService) {}

  @Can('integration.manage')
  @Get('setup')
  setup(@Staff() actor: StaffActor): Promise<WhatsAppSetupView> {
    return this.whatsapp.view(actor);
  }

  @Can('integration.manage')
  @Put('app')
  @HttpCode(204)
  @ApiZodBody(metaAppInputSchema)
  async saveApp(
    @Staff() actor: StaffActor,
    @ZodBody(metaAppInputSchema) body: z.output<typeof metaAppInputSchema>,
  ): Promise<void> {
    await this.whatsapp.saveApp(actor, body);
  }

  @Can('integration.manage')
  @Post('accounts')
  @ApiZodBody(channelAccountInputSchema)
  addAccount(
    @Staff() actor: StaffActor,
    @ZodBody(channelAccountInputSchema) body: z.output<typeof channelAccountInputSchema>,
  ): Promise<{ id: string; check: ChannelCheck }> {
    return this.whatsapp.saveAccount(actor, null, body);
  }

  @Can('integration.manage')
  @Put('accounts/:id')
  @ApiZodBody(channelAccountInputSchema)
  updateAccount(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(channelAccountInputSchema) body: z.output<typeof channelAccountInputSchema>,
  ): Promise<{ id: string; check: ChannelCheck }> {
    return this.whatsapp.saveAccount(actor, id, body);
  }

  @Can('integration.manage')
  @Post('accounts/:id/check')
  @HttpCode(200)
  check(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ChannelCheck> {
    return this.whatsapp.check(actor, id);
  }

  @Can('integration.manage')
  @Patch('accounts/:id')
  @HttpCode(204)
  async setEnabled(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(enabledSchema)) body: z.infer<typeof enabledSchema>,
  ): Promise<void> {
    await this.whatsapp.setEnabled(actor, id, body.enabled);
  }

  @Can('integration.manage')
  @Put('accounts/:id/calling')
  @HttpCode(204)
  async setCalling(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(callingSettingSchema)) body: z.infer<typeof callingSettingSchema>,
  ): Promise<void> {
    await this.whatsapp.setCalling(actor, id, body.enabled);
  }

  /** Links a consultant's WhatsApp Business app number after Embedded Signup (ADR 0034). */
  @Can('integration.manage')
  @Post('business-app')
  @ApiZodBody(linkBusinessAppSchema)
  linkBusinessApp(
    @Staff() actor: StaffActor,
    @ZodBody(linkBusinessAppSchema) body: z.output<typeof linkBusinessAppSchema>,
  ): Promise<{ id: string; check: ChannelCheck }> {
    return this.whatsapp.linkBusinessApp(actor, body);
  }

  /** Asks Meta again for the phone's contacts and history (only within 24 hours of linking). */
  @Can('integration.manage')
  @Post('accounts/:id/business-app-sync')
  @HttpCode(200)
  requestSync(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<BusinessAppStatus> {
    return this.whatsapp.requestBusinessAppSync(actor, id);
  }

  @Can('integration.manage')
  @Put('accounts/:id/owner')
  @HttpCode(204)
  async setOwner(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(businessAppOwnerSchema)) body: z.infer<typeof businessAppOwnerSchema>,
  ): Promise<void> {
    await this.whatsapp.setBusinessAppOwner(actor, id, body.userId);
  }

  // ───────────── My WhatsApp (ADR 0062): consultants connect and look after their own number ─────────────

  @Can('conversation.reply')
  @Get('mine')
  mine(@Staff() actor: StaffActor): Promise<MyWhatsAppView> {
    return this.whatsapp.mine(actor);
  }

  /** Connect (or reconnect) the person's own WhatsApp Business app number after Embedded Signup. */
  @Can('conversation.reply')
  @Post('mine/connect')
  @ApiZodBody(myWhatsAppConnectSchema)
  connectMine(
    @Staff() actor: StaffActor,
    @ZodBody(myWhatsAppConnectSchema) body: z.output<typeof myWhatsAppConnectSchema>,
  ): Promise<{ id: string; check: ChannelCheck }> {
    return this.whatsapp.connectMine(actor, body);
  }

  @Can('conversation.reply')
  @Post('mine/:id/check')
  @HttpCode(200)
  checkMine(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<{ check: ChannelCheck; number: MyWhatsAppNumber }> {
    return this.whatsapp.checkMine(actor, id);
  }

  @Can('conversation.reply')
  @Post('mine/:id/sync')
  @HttpCode(200)
  syncMine(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<MyWhatsAppNumber> {
    return this.whatsapp.syncMine(actor, id);
  }

  /** Every consultant's number with its connection and activity (Admins and managers). */
  @Can('conversation.assign')
  @Get('team')
  team(@Staff() actor: StaffActor): Promise<TeamWhatsAppRow[]> {
    return this.whatsapp.team(actor);
  }
}
