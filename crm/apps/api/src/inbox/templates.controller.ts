import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import {
  MAX_MEDIA_BYTES,
  type MessageView,
  sendTemplateFieldsSchema,
  type TemplateList,
} from '@flydesk/shared';
import type { z } from 'zod';
import { Can, Staff } from '../auth/decorators.js';
import { LiveInterceptor } from '../live/live.interceptor.js';
import type { StaffActor } from '../auth/principal.js';
import { ZodPipe } from '../common/zod.js';
import { TemplatesService } from './templates.service.js';

interface UploadedHeaderFile {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

/** WhatsApp message templates (ADR 0019). */
@ApiTags('inbox')
@Controller('inbox')
@UseInterceptors(LiveInterceptor)
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  /** The templates a chat's number can send. */
  @Can('conversation.reply')
  @Get('conversations/:id/templates')
  forConversation(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<TemplateList> {
    return this.templates.forConversation(actor, id);
  }

  @Can('conversation.reply')
  @Get('channels/:id/templates')
  list(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<TemplateList> {
    return this.templates.list(actor, id, false);
  }

  /** Copies the list from Meta now ("Refresh"). */
  @Can('conversation.reply')
  @Post('channels/:id/templates/sync')
  @HttpCode(200)
  sync(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<TemplateList> {
    return this.templates.list(actor, id, true);
  }

  /** Multipart: `data` (JSON, sendTemplateSchema) and `file` for a photo, video or document header. */
  @Can('conversation.reply')
  @Post('conversations/:id/template')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_MEDIA_BYTES, files: 1 } }))
  send(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() file: UploadedHeaderFile | undefined,
    @Body(new ZodPipe(sendTemplateFieldsSchema)) fields: z.output<typeof sendTemplateFieldsSchema>,
  ): Promise<MessageView> {
    return this.templates.send(actor, id, fields.data, file);
  }
}
