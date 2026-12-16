import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type ColleagueOption,
  type LeadTransferEventView,
  myLeadQuerySchema,
  type MyLeadView,
  type NoticeList,
  type TaskCounts,
  taskInputSchema,
  taskQuerySchema,
  taskUpdateSchema,
  type TaskView,
  transferSchema,
  type TransferResult,
} from '@flydesk/shared';
import { z } from 'zod';
import { Can, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { LiveInterceptor } from '../live/live.interceptor.js';
import { WorkspaceService } from './workspace.service.js';

const noticeReadSchema = z.object({ id: z.uuid().nullable().default(null) });

/** The consultant workspace (ADR 0062). Each route checks its permission here and its scope in the service. */
@ApiTags('workspace')
@Controller('workspace')
@UseInterceptors(LiveInterceptor)
export class WorkspaceController {
  constructor(private readonly workspace: WorkspaceService) {}

  @Can('conversation.transfer')
  @Get('colleagues')
  colleagues(@Staff() actor: StaffActor): Promise<ColleagueOption[]> {
    return this.workspace.colleagues(actor);
  }

  /** Assign to Colleague: a chat, with an optional note. */
  @Can('conversation.transfer')
  @Post('conversations/:id/transfer')
  @HttpCode(200)
  @ApiZodBody(transferSchema)
  transferChat(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(transferSchema) body: z.output<typeof transferSchema>,
  ): Promise<TransferResult> {
    return this.workspace.transferChat(actor, id, body);
  }

  // Every consultant's own leads: the list is always the caller's own (assignee = me).
  @Can('conversation.read')
  @Get('leads')
  leads(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(myLeadQuerySchema)) q: z.output<typeof myLeadQuerySchema>,
  ): Promise<{ rows: MyLeadView[]; more: boolean }> {
    return this.workspace.myLeads(actor, q);
  }

  @Can('conversation.read')
  @Get('leads/:id/history')
  leadHistory(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<LeadTransferEventView[]> {
    return this.workspace.leadHistory(actor, id);
  }

  /** Assign to Colleague: a lead (and its chat), with an optional note. */
  @Can('conversation.transfer')
  @Post('leads/:id/transfer')
  @HttpCode(200)
  @ApiZodBody(transferSchema)
  transferLead(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(transferSchema) body: z.output<typeof transferSchema>,
  ): Promise<TransferResult> {
    return this.workspace.transferLead(actor, id, body);
  }

  @Can('task.read')
  @Get('tasks')
  tasks(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(taskQuerySchema)) q: z.output<typeof taskQuerySchema>,
  ): Promise<{ rows: TaskView[]; more: boolean }> {
    return this.workspace.tasks(actor, q);
  }

  @Can('task.read')
  @Get('tasks/counts')
  taskCounts(@Staff() actor: StaffActor): Promise<TaskCounts> {
    return this.workspace.taskCounts(actor);
  }

  @Can('task.manage')
  @Post('tasks')
  @ApiZodBody(taskInputSchema)
  createTask(
    @Staff() actor: StaffActor,
    @ZodBody(taskInputSchema) body: z.output<typeof taskInputSchema>,
  ): Promise<TaskView> {
    return this.workspace.createTask(actor, body);
  }

  @Can('task.manage')
  @Patch('tasks/:id')
  @ApiZodBody(taskUpdateSchema)
  updateTask(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(taskUpdateSchema) body: z.output<typeof taskUpdateSchema>,
  ): Promise<TaskView> {
    return this.workspace.updateTask(actor, id, body);
  }

  @Can('task.manage')
  @Delete('tasks/:id')
  @HttpCode(204)
  async deleteTask(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.workspace.deleteTask(actor, id);
  }

  /** The bell: everyone's own notices. */
  @Get('notices')
  notices(@Staff() actor: StaffActor): Promise<NoticeList> {
    return this.workspace.notices(actor);
  }

  @Post('notices/read')
  @HttpCode(204)
  @ApiZodBody(noticeReadSchema)
  async readNotices(
    @Staff() actor: StaffActor,
    @ZodBody(noticeReadSchema) body: z.output<typeof noticeReadSchema>,
  ): Promise<void> {
    await this.workspace.readNotices(actor, body.id);
  }
}
