import {
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  qrCapSchema,
  type QrChannelView,
  type QrCodeView,
  qrLinkSchema,
  type QrLogPage,
  qrLogQuerySchema,
  type QrNumberView,
  qrSettingsSchema,
  type QrSetupView,
} from '@flydesk/shared';
import type { z } from 'zod';
import { Can, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { WhatsAppQrService } from './whatsapp-qr.service.js';

/** Consultants' WhatsApp by QR code (ADR 0073): Settings > WhatsApp and My WhatsApp. */
@ApiTags('whatsapp')
@Controller('whatsapp/qr')
export class WhatsAppQrController {
  constructor(private readonly qr: WhatsAppQrService) {}

  @Can('integration.manage')
  @Get('setup')
  setup(@Staff() actor: StaffActor): Promise<QrSetupView> {
    return this.qr.setup(actor);
  }

  @Can('integration.manage')
  @Put('settings')
  @HttpCode(204)
  @ApiZodBody(qrSettingsSchema)
  async saveSettings(
    @Staff() actor: StaffActor,
    @ZodBody(qrSettingsSchema) body: z.output<typeof qrSettingsSchema>,
  ): Promise<void> {
    await this.qr.saveSettings(actor, body);
  }

  @Can('integration.manage')
  @Put(':id/cap')
  @ApiZodBody(qrCapSchema)
  setCap(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(qrCapSchema) body: z.output<typeof qrCapSchema>,
  ): Promise<QrNumberView> {
    return this.qr.setCap(actor, id, body.dailyCap);
  }

  // Everything below checks that the number is the person's own, unless they are an administrator.

  @Can('conversation.reply')
  @Get('mine')
  mine(@Staff() actor: StaffActor): Promise<QrChannelView> {
    return this.qr.mine(actor);
  }

  @Can('conversation.reply')
  @Post('link')
  @HttpCode(200)
  @ApiZodBody(qrLinkSchema)
  link(
    @Staff() actor: StaffActor,
    @ZodBody(qrLinkSchema) body: z.output<typeof qrLinkSchema>,
  ): Promise<QrNumberView> {
    return this.qr.link(actor, body);
  }

  @Can('conversation.reply')
  @Get('log')
  log(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(qrLogQuerySchema)) q: z.output<typeof qrLogQuerySchema>,
  ): Promise<QrLogPage> {
    return this.qr.log(actor, q);
  }

  /** Whoever scans the code gets the phone's chats, so it is never cached. */
  @Can('conversation.reply')
  @Get(':id/code')
  @Header('Cache-Control', 'no-store')
  code(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<QrCodeView> {
    return this.qr.code(actor, id);
  }

  @Can('conversation.reply')
  @Post(':id/reconnect')
  @HttpCode(200)
  reconnect(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<QrNumberView> {
    return this.qr.reconnect(actor, id);
  }

  @Can('conversation.reply')
  @Post(':id/unlink')
  @HttpCode(200)
  unlink(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<QrNumberView> {
    return this.qr.unlink(actor, id);
  }
}
