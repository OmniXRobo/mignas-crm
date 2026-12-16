import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import {
  assignSchema,
  autoAssignInputSchema,
  type AutoAssignInput,
  type AutoAssignView,
  type AdSourceView,
  bulkAssignSchema,
  type BulkAssignResult,
  type ChannelOption,
  type InboxCounts,
  labelInputSchema,
  type ClientBoard,
  clientBoardQuerySchema,
  clientFieldInputSchema,
  clientFieldOrderSchema,
  type ClientFieldView,
  clientStatusInputSchema,
  clientStatusOrderSchema,
  type ClientStatusView,
  type LabelView,
  setLabelsSchema,
  startChatSchema,
  importChatExportSchema,
  type ImportChatExportResult,
  updateChatContactSchema,
  type StartChatResult,
  type StaffOption,
  type ConversationDetail,
  conversationListQuerySchema,
  dashboardQuerySchema,
  type DashboardView,
  type ConsultantReport,
  consultantReportQuerySchema,
  conversationStatusUpdateSchema,
  type ChatFileView,
  type ConversationSummary,
  forwardSchema,
  type ForwardResult,
  MAX_MEDIA_BYTES,
  quickReplyInputSchema,
  type QuickReplyView,
  sendContactsSchema,
  sendLocationSchema,
  sendMediaFieldsSchema,
  type MessagePage,
  type MessageView,
  noteSchema,
  type NoteView,
  type AssignmentEventView,
  sendTextSchema,
} from '@flydesk/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { Can, Staff } from '../auth/decorators.js';
import { LiveInterceptor } from '../live/live.interceptor.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { sendTextFile } from '../common/send-file.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { InboxService } from './inbox.service.js';
import { ClientFieldsService } from './client-fields.service.js';
import { ClientStatusesService } from './client-statuses.service.js';
import { DashboardService } from './dashboard.service.js';
import { ConsultantReportService } from './consultant-report.service.js';
import { LabelsService } from './labels.service.js';
import { ChatExportService } from './export.service.js';
import { ChatExportImportService } from './export-import.service.js';
import { QuickRepliesService } from './quick-replies.service.js';

/** The parts of a multer upload we use. */
interface UploadedChatFile {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

const beforeSchema = z.object({ before: z.iso.datetime({ offset: true }).optional() });

/** The shared WhatsApp inbox. Row-level scope is applied in InboxService. */
@ApiTags('inbox')
@Controller('inbox')
@UseInterceptors(LiveInterceptor)
export class InboxController {
  constructor(
    private readonly inbox: InboxService,
    private readonly quick: QuickRepliesService,
    private readonly labels: LabelsService,
    private readonly statuses: ClientStatusesService,
    private readonly fields: ClientFieldsService,
    private readonly dashboard: DashboardService,
    private readonly report: ConsultantReportService,
    private readonly exporter: ChatExportService,
    private readonly importer: ChatExportImportService,
  ) {}

  @Can('conversation.reply')
  @Get('channels')
  channels(@Staff() actor: StaffActor): Promise<ChannelOption[]> {
    return this.inbox.channels(actor);
  }

  /** Opens (or finds) the chat with a phone number. */
  @Can('conversation.reply')
  @Post('conversations')
  @ApiZodBody(startChatSchema)
  startChat(
    @Staff() actor: StaffActor,
    @ZodBody(startChatSchema) body: z.output<typeof startChatSchema>,
  ): Promise<StartChatResult> {
    return this.inbox.startChat(actor, body);
  }

  @Can('conversation.read')
  @Get('labels')
  labelList(@Staff() actor: StaffActor): Promise<LabelView[]> {
    return this.labels.list(actor);
  }

  @Can('conversation.assign')
  @Post('labels')
  @ApiZodBody(labelInputSchema)
  addLabel(
    @Staff() actor: StaffActor,
    @ZodBody(labelInputSchema) body: z.output<typeof labelInputSchema>,
  ): Promise<{ id: string }> {
    return this.labels.create(actor, body);
  }

  @Can('conversation.assign')
  @Put('labels/:id')
  @HttpCode(204)
  @ApiZodBody(labelInputSchema)
  async updateLabel(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(labelInputSchema) body: z.output<typeof labelInputSchema>,
  ): Promise<void> {
    await this.labels.update(actor, id, body);
  }

  @Can('conversation.assign')
  @Delete('labels/:id')
  @HttpCode(204)
  async deleteLabel(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.labels.remove(actor, id);
  }

  @Can('conversation.read')
  @Get('client-statuses')
  statusList(@Staff() actor: StaffActor): Promise<ClientStatusView[]> {
    return this.statuses.list(actor);
  }

  @Can('conversation.assign')
  @Post('client-statuses')
  @ApiZodBody(clientStatusInputSchema)
  addStatus(
    @Staff() actor: StaffActor,
    @ZodBody(clientStatusInputSchema) body: z.output<typeof clientStatusInputSchema>,
  ): Promise<{ id: string }> {
    return this.statuses.create(actor, body);
  }

  /** Adds the brokerage statuses the list is missing (ADR 0064). */
  @Can('conversation.assign')
  @Post('client-statuses/brokerage')
  addBrokerageStatuses(@Staff() actor: StaffActor): Promise<{ added: number }> {
    return this.statuses.addBrokerage(actor);
  }

  @Can('conversation.assign')
  @Put('client-statuses/order')
  @HttpCode(204)
  @ApiZodBody(clientStatusOrderSchema)
  async orderStatuses(
    @Staff() actor: StaffActor,
    @ZodBody(clientStatusOrderSchema) body: z.output<typeof clientStatusOrderSchema>,
  ): Promise<void> {
    await this.statuses.reorder(actor, body.ids);
  }

  @Can('conversation.assign')
  @Put('client-statuses/:id')
  @HttpCode(204)
  @ApiZodBody(clientStatusInputSchema)
  async updateStatus(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(clientStatusInputSchema) body: z.output<typeof clientStatusInputSchema>,
  ): Promise<void> {
    await this.statuses.update(actor, id, body);
  }

  @Can('conversation.assign')
  @Delete('client-statuses/:id')
  @HttpCode(204)
  async deleteStatus(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.statuses.remove(actor, id);
  }

  // ───────────── Client details and board (ADR 0044) ─────────────

  @Can('conversation.read')
  @Get('client-fields')
  fieldList(@Staff() actor: StaffActor): Promise<ClientFieldView[]> {
    return this.fields.list(actor);
  }

  @Can('conversation.assign')
  @Post('client-fields')
  @ApiZodBody(clientFieldInputSchema)
  addField(
    @Staff() actor: StaffActor,
    @ZodBody(clientFieldInputSchema) body: z.output<typeof clientFieldInputSchema>,
  ): Promise<{ id: string }> {
    return this.fields.create(actor, body);
  }

  @Can('conversation.assign')
  @Put('client-fields/order')
  @HttpCode(204)
  @ApiZodBody(clientFieldOrderSchema)
  async orderFields(
    @Staff() actor: StaffActor,
    @ZodBody(clientFieldOrderSchema) body: z.output<typeof clientFieldOrderSchema>,
  ): Promise<void> {
    await this.fields.reorder(actor, body.ids);
  }

  @Can('conversation.assign')
  @Put('client-fields/:id')
  @HttpCode(204)
  @ApiZodBody(clientFieldInputSchema)
  async updateField(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(clientFieldInputSchema) body: z.output<typeof clientFieldInputSchema>,
  ): Promise<void> {
    await this.fields.update(actor, id, body);
  }

  @Can('conversation.assign')
  @Delete('client-fields/:id')
  @HttpCode(204)
  async deleteField(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.fields.remove(actor, id);
  }

  @Can('conversation.read')
  @Get('client-board')
  board(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(clientBoardQuerySchema)) q: z.output<typeof clientBoardQuerySchema>,
  ): Promise<ClientBoard> {
    return this.fields.board(actor, q);
  }

  @Can('conversation.reply')
  @Patch('conversations/:id/contact')
  @HttpCode(204)
  @ApiZodBody(updateChatContactSchema)
  async updateContact(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(updateChatContactSchema) body: z.output<typeof updateChatContactSchema>,
  ): Promise<void> {
    await this.inbox.updateContact(actor, id, body);
  }

  @Can('conversation.reply')
  @Put('conversations/:id/labels')
  @HttpCode(204)
  @ApiZodBody(setLabelsSchema)
  async setLabels(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(setLabelsSchema) body: z.output<typeof setLabelsSchema>,
  ): Promise<void> {
    await this.labels.setForConversation(actor, id, body.labelIds);
  }

  @Can('conversation.read')
  @Get('conversations')
  list(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(conversationListQuerySchema))
    q: z.output<typeof conversationListQuerySchema>,
  ): Promise<ConversationSummary[]> {
    return this.inbox.list(actor, q);
  }

  @Can('conversation.read')
  @Get('dashboard')
  dashboardView(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(dashboardQuerySchema)) q: z.output<typeof dashboardQuerySchema>,
  ): Promise<DashboardView> {
    return this.dashboard.view(actor, q.tz);
  }

  /** Leads, statuses, signed clients and sales per consultant (ADR 0064). */
  @Can('conversation.read')
  @Get('consultant-report')
  consultantReport(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(consultantReportQuerySchema))
    q: z.output<typeof consultantReportQuerySchema>,
  ): Promise<ConsultantReport> {
    return this.report.view(actor, q);
  }

  @Can('conversation.read')
  @Get('counts')
  counts(@Staff() actor: StaffActor): Promise<InboxCounts> {
    return this.inbox.counts(actor);
  }

  @Can('conversation.assign')
  @Get('staff')
  staff(@Staff() actor: StaffActor): Promise<StaffOption[]> {
    return this.inbox.staff(actor);
  }

  @Can('conversation.assign')
  @Get('auto-assign')
  autoAssign(@Staff() actor: StaffActor): Promise<AutoAssignView[]> {
    return this.inbox.autoAssign(actor);
  }

  @Can('conversation.assign')
  @Put('auto-assign/:id')
  @ApiZodBody(autoAssignInputSchema)
  setAutoAssign(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(autoAssignInputSchema)) body: AutoAssignInput,
  ): Promise<AutoAssignView> {
    return this.inbox.setAutoAssign(actor, id, body);
  }

  @Can('conversation.assign')
  @Get('ads')
  ads(@Staff() actor: StaffActor): Promise<AdSourceView[]> {
    return this.inbox.ads(actor);
  }

  @Can('conversation.assign')
  @Put('ads/:id')
  @ApiZodBody(autoAssignInputSchema)
  setAdAssign(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(autoAssignInputSchema)) body: AutoAssignInput,
  ): Promise<AdSourceView> {
    return this.inbox.setAdAssign(actor, id, body);
  }

  @Can('conversation.assign')
  @Post('conversations/assign')
  @HttpCode(200)
  @ApiZodBody(bulkAssignSchema)
  bulkAssign(
    @Staff() actor: StaffActor,
    @ZodBody(bulkAssignSchema) body: z.output<typeof bulkAssignSchema>,
  ): Promise<BulkAssignResult> {
    return this.inbox.bulkAssign(actor, body.conversationIds, body.assigneeId);
  }

  @Can('conversation.read')
  @Get('conversations/:id')
  detail(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ConversationDetail> {
    return this.inbox.detail(actor, id);
  }

  @Can('conversation.read')
  @Get('conversations/:id/messages')
  messages(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(beforeSchema)) q: z.output<typeof beforeSchema>,
  ): Promise<MessagePage> {
    return this.inbox.messages(actor, id, q.before);
  }

  @Can('conversation.read')
  @Post('conversations/:id/read')
  @HttpCode(204)
  async markRead(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inbox.markRead(actor, id);
  }

  /** Continues a phone-app chat on the main number, in the CRM (ADR 0034). */
  @Can('conversation.reply')
  @Post('conversations/:id/continue-on-main')
  @HttpCode(200)
  continueOnMain(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<StartChatResult> {
    return this.inbox.continueOnMain(actor, id);
  }

  @Can('conversation.reply')
  @Post('conversations/:id/messages')
  @ApiZodBody(sendTextSchema)
  send(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(sendTextSchema) body: z.output<typeof sendTextSchema>,
  ): Promise<MessageView> {
    return this.inbox.sendText(actor, id, body);
  }

  /** Claiming (assigning to yourself) needs conversation.reply; the service checks the rest. */
  @Can('conversation.reply')
  @Post('conversations/:id/assign')
  @HttpCode(204)
  @ApiZodBody(assignSchema)
  async assign(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(assignSchema) body: z.output<typeof assignSchema>,
  ): Promise<void> {
    await this.inbox.assign(actor, id, body.assigneeId);
  }

  @Can('conversation.reply')
  @Patch('conversations/:id/status')
  @HttpCode(204)
  async setStatus(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(conversationStatusUpdateSchema))
    body: z.output<typeof conversationStatusUpdateSchema>,
  ): Promise<void> {
    await this.inbox.setStatus(actor, id, body.status);
  }

  @Can('conversation.read')
  @Get('conversations/:id/assignments')
  assignments(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<AssignmentEventView[]> {
    return this.inbox.assignments(actor, id);
  }

  /** Every chat with this client as a .txt file, without photos, videos, voice or documents. */
  @Can('conversation.export')
  @Get('conversations/:id/export')
  async exportChat(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query('tz') tz: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.exporter.export(actor, id, tz ?? 'Asia/Dubai');
    sendTextFile(res, file.fileName, file.text);
  }

  @Can('note.read')
  @Get('conversations/:id/notes')
  notes(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<NoteView[]> {
    return this.inbox.notes(actor, id);
  }

  @Can('note.create')
  @Post('conversations/:id/notes')
  @ApiZodBody(noteSchema)
  addNote(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(noteSchema) body: z.output<typeof noteSchema>,
  ): Promise<{ id: string }> {
    return this.inbox.addNote(actor, id, body.body);
  }

  /**
   * Adds older messages from WhatsApp's "Export chat" file (.txt or .zip with media) to this chat
   * (ADR 0035). Multipart: file + optional businessName.
   */
  @Can('conversation.reply')
  @Post('conversations/:id/import-export')
  @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_MEDIA_BYTES, files: 1 } }))
  importExport(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() file: UploadedChatFile | undefined,
    @Body(new ZodPipe(importChatExportSchema)) fields: z.output<typeof importChatExportSchema>,
  ): Promise<ImportChatExportResult> {
    if (!file?.size) throw Problem.validation([{ path: 'file', message: 'Choose a file.' }]);
    return this.importer.import(actor, id, file, fields.businessName);
  }

  /** A photo, video, audio file, document or recorded voice note (multipart: file + fields). */
  @Can('conversation.reply')
  @Post('conversations/:id/media')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_MEDIA_BYTES, files: 1 } }))
  sendMedia(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() file: UploadedChatFile | undefined,
    @Body(new ZodPipe(sendMediaFieldsSchema)) fields: z.output<typeof sendMediaFieldsSchema>,
  ): Promise<MessageView> {
    if (!file?.size) throw Problem.validation([{ path: 'file', message: 'Choose a file.' }]);
    return this.inbox.sendMedia(actor, id, file, fields);
  }

  @Can('conversation.reply')
  @Post('conversations/:id/location')
  @ApiZodBody(sendLocationSchema)
  sendLocation(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(sendLocationSchema) body: z.output<typeof sendLocationSchema>,
  ): Promise<MessageView> {
    return this.inbox.sendLocation(actor, id, body);
  }

  @Can('conversation.reply')
  @Post('conversations/:id/contacts')
  @ApiZodBody(sendContactsSchema)
  sendContacts(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(sendContactsSchema) body: z.output<typeof sendContactsSchema>,
  ): Promise<MessageView> {
    return this.inbox.sendContacts(actor, id, body);
  }

  @Can('conversation.reply')
  @Post('messages/:id/forward')
  @HttpCode(200)
  @ApiZodBody(forwardSchema)
  forward(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(forwardSchema) body: z.output<typeof forwardSchema>,
  ): Promise<ForwardResult> {
    return this.inbox.forward(actor, id, body);
  }

  @Can('conversation.read')
  @Get('conversations/:id/files')
  files(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ChatFileView[]> {
    return this.inbox.files(actor, id);
  }

  /**
   * Streams a chat file. Photos, videos and audio open in the page; everything else (and any
   * file with ?download=1) downloads, so a document can never run as a web page.
   */
  @Can('conversation.read')
  @Get('files/:id')
  async file(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query('download') download: string | undefined,
    @Headers('range') range: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const validRange = range && /^bytes=\d*-\d*$/.test(range) ? range : undefined;
    const f = await this.inbox.fileContent(actor, id, validRange);
    const inline =
      download !== '1' && /^(image\/(jpeg|png|webp)|video\/(mp4|3gpp)|audio\/)/.test(f.mimeType);
    const ascii = f.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
    res.status(f.object.contentRange ? 206 : 200);
    res.setHeader('Content-Type', inline ? f.mimeType : 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.fileName)}`,
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    if (f.object.contentLength !== undefined)
      res.setHeader('Content-Length', String(f.object.contentLength));
    if (f.object.contentRange) res.setHeader('Content-Range', f.object.contentRange);
    f.object.body.on('error', () => res.destroy());
    f.object.body.pipe(res);
  }

  @Can('conversation.reply')
  @Get('quick-replies')
  quickReplies(@Staff() actor: StaffActor): Promise<QuickReplyView[]> {
    return this.quick.list(actor);
  }

  @Can('conversation.assign')
  @Post('quick-replies')
  @ApiZodBody(quickReplyInputSchema)
  addQuickReply(
    @Staff() actor: StaffActor,
    @ZodBody(quickReplyInputSchema) body: z.output<typeof quickReplyInputSchema>,
  ): Promise<{ id: string }> {
    return this.quick.create(actor, body);
  }

  @Can('conversation.assign')
  @Put('quick-replies/:id')
  @HttpCode(204)
  @ApiZodBody(quickReplyInputSchema)
  async updateQuickReply(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(quickReplyInputSchema) body: z.output<typeof quickReplyInputSchema>,
  ): Promise<void> {
    await this.quick.update(actor, id, body);
  }

  @Can('conversation.assign')
  @Delete('quick-replies/:id')
  @HttpCode(204)
  async deleteQuickReply(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.quick.remove(actor, id);
  }
}
