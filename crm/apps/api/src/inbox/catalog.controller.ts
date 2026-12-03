import { Controller, Get, Param, ParseUUIDPipe, Post, Put, UseInterceptors } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  catalogLinkSchema,
  type CatalogView,
  type MessageView,
  sendProductsSchema,
} from '@flydesk/shared';
import type { z } from 'zod';
import { Can, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { ApiZodBody, ZodBody } from '../common/zod.js';
import { LiveInterceptor } from '../live/live.interceptor.js';
import { CatalogService } from './catalog.service.js';

/** Products from a number's catalogue in chats (ADR 0042). */
@ApiTags('inbox')
@Controller('inbox')
@UseInterceptors(LiveInterceptor)
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Can('conversation.reply')
  @Get('channels/:id/catalog')
  view(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<CatalogView> {
    return this.catalog.view(actor, id);
  }

  @Can('integration.manage')
  @Put('channels/:id/catalog')
  @ApiZodBody(catalogLinkSchema)
  link(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(catalogLinkSchema) body: z.output<typeof catalogLinkSchema>,
  ): Promise<CatalogView> {
    return this.catalog.link(actor, id, body);
  }

  @Can('conversation.reply')
  @Get('conversations/:id/catalog')
  forConversation(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<CatalogView> {
    return this.catalog.forConversation(actor, id);
  }

  @Can('conversation.reply')
  @Post('conversations/:id/products')
  @ApiZodBody(sendProductsSchema)
  send(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(sendProductsSchema) body: z.output<typeof sendProductsSchema>,
  ): Promise<MessageView> {
    return this.catalog.send(actor, id, body);
  }
}
