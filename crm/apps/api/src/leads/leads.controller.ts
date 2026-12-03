import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  autoAssignInputSchema,
  leadFormInputSchema,
  leadFormPatchSchema,
  leadListQuerySchema,
  leadPageInputSchema,
  type LeadPageView,
  type LeadSetup,
  type LeadView,
} from '@flydesk/shared';
import type { z } from 'zod';
import { Can, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { LeadsService } from './leads.service.js';

/** Meta Instant Form leads (ADR 0041). Record-level checks live in LeadsService. */
@ApiTags('leads')
@Controller('leads')
export class LeadsController {
  constructor(private readonly leads: LeadsService) {}

  @Can('conversation.assign')
  @Get('setup')
  setup(@Staff() actor: StaffActor): Promise<LeadSetup> {
    return this.leads.setup(actor);
  }

  @Can('integration.manage')
  @Post('pages')
  @ApiZodBody(leadPageInputSchema)
  connectPage(
    @Staff() actor: StaffActor,
    @ZodBody(leadPageInputSchema) body: z.output<typeof leadPageInputSchema>,
  ): Promise<LeadPageView> {
    return this.leads.connectPage(actor, body);
  }

  @Can('integration.manage')
  @Delete('pages/:id')
  @HttpCode(204)
  async disconnectPage(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.leads.disconnectPage(actor, id);
  }

  @Can('conversation.assign')
  @Post('forms')
  @HttpCode(204)
  @ApiZodBody(leadFormInputSchema)
  async addForm(
    @Staff() actor: StaffActor,
    @ZodBody(leadFormInputSchema) body: z.output<typeof leadFormInputSchema>,
  ): Promise<void> {
    await this.leads.addForm(actor, body);
  }

  @Can('conversation.assign')
  @Patch('forms/:id')
  @HttpCode(204)
  @ApiZodBody(leadFormPatchSchema)
  async updateForm(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(leadFormPatchSchema) body: z.output<typeof leadFormPatchSchema>,
  ): Promise<void> {
    await this.leads.updateForm(actor, id, body);
  }

  @Can('conversation.assign')
  @Put('forms/:id/people')
  @ApiZodBody(autoAssignInputSchema)
  setPeople(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(autoAssignInputSchema) body: z.output<typeof autoAssignInputSchema>,
  ): Promise<{ userIds: string[] }> {
    return this.leads.setFormPeople(actor, id, body.userIds);
  }

  @Can('conversation.assign')
  @Get()
  list(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(leadListQuerySchema)) q: z.output<typeof leadListQuerySchema>,
  ): Promise<LeadView[]> {
    return this.leads.list(actor, q);
  }

  @Can('conversation.read')
  @Get('conversations/:id')
  forConversation(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<LeadView[]> {
    return this.leads.forConversation(actor, id);
  }
}
