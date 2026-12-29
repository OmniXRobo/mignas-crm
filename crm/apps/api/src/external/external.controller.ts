import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  type ApiKeyIdentity,
  type ChannelOption,
  chatListCursor,
  type ConversationDetail,
  conversationListQuerySchema,
  type ConversationSummary,
  externalStartChatSchema,
  externalTemplateSchema,
  type MessagePage,
  type MessageView,
  registerLeadInputSchema,
  registerLeadPatchSchema,
  registerLeadQuerySchema,
  type RegisterLeadView,
  type RegisterOptions,
  sendTextSchema,
  socialReportPostsQuerySchema,
  type SocialReportPostsView,
  socialReportQuerySchema,
  type SocialReportView,
  type StartChatResult,
  type TemplateList,
} from '@flydesk/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { ApiKeyAuth, RequiresModule, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { InboxService } from '../inbox/inbox.service.js';
import { TemplatesService } from '../inbox/templates.service.js';
import { LeadRecordsService } from '../lead-register/lead-records.service.js';
import { LeadRegisterService } from '../lead-register/lead-register.service.js';
import { SocialReportService } from '../social/social-report.service.js';
import { LiveInterceptor } from '../live/live.interceptor.js';

const beforeSchema = z.object({ before: z.iso.datetime({ offset: true }).optional() });

/** The inbox returns this many chats a page. */
const CHAT_PAGE = 50;

/** A runaway program must not flood customers: messages and new chats per address a minute. */
const SendLimit = () => Throttle({ default: { limit: 30, ttl: 60_000 } });

/**
 * The API for connected apps (ADR 0072, docs/integrations/connected-apps-api.md). Thin on
 * purpose: every call goes through the same services, record scope and audit as the staff app,
 * as the member of staff the key acts as.
 */
@ApiTags('external')
@ApiBearerAuth()
@Controller('external')
@UseInterceptors(LiveInterceptor)
export class ExternalController {
  constructor(
    private readonly records: LeadRecordsService,
    private readonly register: LeadRegisterService,
    private readonly inbox: InboxService,
    private readonly templates: TemplatesService,
    private readonly social: SocialReportService,
  ) {}

  /** Connection test. */
  @ApiKeyAuth()
  @Get('me')
  me(@Req() req: Request): ApiKeyIdentity {
    if (!req.apiKey) throw Problem.unauthenticated();
    return req.apiKey;
  }

  // ───────────── Leads ─────────────

  @ApiKeyAuth('leads:read')
  @Get('leads/options')
  async leadOptions(
    @Staff() actor: StaffActor,
  ): Promise<Pick<RegisterOptions, 'consultants' | 'statuses'>> {
    const { consultants, statuses } = await this.register.options(actor);
    return { consultants, statuses };
  }

  @ApiKeyAuth('leads:read')
  @Get('leads')
  leads(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(registerLeadQuerySchema)) q: z.output<typeof registerLeadQuerySchema>,
  ): Promise<{ rows: RegisterLeadView[]; more: boolean }> {
    return this.records.list(actor, q);
  }

  @ApiKeyAuth('leads:read')
  @Get('leads/:id')
  lead(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<RegisterLeadView> {
    return this.records.detail(actor, id);
  }

  @ApiKeyAuth('leads:write')
  @Post('leads')
  @ApiZodBody(registerLeadInputSchema)
  createLead(
    @Staff() actor: StaffActor,
    @ZodBody(registerLeadInputSchema) body: z.output<typeof registerLeadInputSchema>,
  ): Promise<RegisterLeadView> {
    return this.records.create(actor, body);
  }

  @ApiKeyAuth('leads:write')
  @Patch('leads/:id')
  @ApiZodBody(registerLeadPatchSchema)
  updateLead(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(registerLeadPatchSchema) body: z.output<typeof registerLeadPatchSchema>,
  ): Promise<RegisterLeadView> {
    return this.records.update(actor, id, body);
  }

  // ───────────── Chats ─────────────

  @ApiKeyAuth('chats:read')
  @Get('chats')
  async chats(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(conversationListQuerySchema))
    q: z.output<typeof conversationListQuerySchema>,
  ): Promise<{ rows: ConversationSummary[]; nextCursor: string | null }> {
    const rows = await this.inbox.list(actor, q);
    const last = rows.at(-1);
    return { rows, nextCursor: last && rows.length >= CHAT_PAGE ? chatListCursor(last) : null };
  }

  @ApiKeyAuth('chats:read')
  @Get('chats/:id')
  chat(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ConversationDetail> {
    return this.inbox.detail(actor, id);
  }

  /** Reading here never marks the chat read, so the customer sees no blue ticks. */
  @ApiKeyAuth('chats:read')
  @Get('chats/:id/messages')
  messages(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(beforeSchema)) q: z.output<typeof beforeSchema>,
  ): Promise<MessagePage> {
    return this.inbox.messages(actor, id, q.before);
  }

  // ───────────── Sending ─────────────

  @ApiKeyAuth('messages:send')
  @Get('channels')
  channels(@Staff() actor: StaffActor): Promise<ChannelOption[]> {
    return this.inbox.channels(actor);
  }

  /** Opens (or finds) the chat with a phone number. Sends nothing. */
  @ApiKeyAuth('messages:send')
  @SendLimit()
  @Post('chats')
  @ApiZodBody(externalStartChatSchema)
  async startChat(
    @Staff() actor: StaffActor,
    @ZodBody(externalStartChatSchema) body: z.output<typeof externalStartChatSchema>,
  ): Promise<StartChatResult> {
    const channelAccountId = body.channelId ?? (await this.inbox.defaultChannel(actor));
    if (!channelAccountId)
      throw Problem.notConfigured(
        'No main WhatsApp number is connected in the CRM. Choose a number with channelId.',
      );
    return this.inbox.startChat(actor, { channelAccountId, phone: body.phone, name: body.name });
  }

  @ApiKeyAuth('messages:send')
  @SendLimit()
  @Post('chats/:id/messages')
  @ApiZodBody(sendTextSchema)
  send(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(sendTextSchema) body: z.output<typeof sendTextSchema>,
  ): Promise<MessageView> {
    return this.inbox.sendText(actor, id, body);
  }

  @ApiKeyAuth('messages:send')
  @Get('chats/:id/templates')
  chatTemplates(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<TemplateList> {
    return this.templates.forConversation(actor, id);
  }

  @ApiKeyAuth('messages:send')
  @SendLimit()
  @Post('chats/:id/template')
  @ApiZodBody(externalTemplateSchema)
  sendTemplate(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(externalTemplateSchema) body: z.output<typeof externalTemplateSchema>,
  ): Promise<MessageView> {
    return this.templates.send(actor, id, body, undefined);
  }

  // ───────────── Social media report (read only, ADR 0074) ─────────────

  @ApiKeyAuth('social:read')
  @RequiresModule('social')
  @Get('social/report')
  socialReport(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(socialReportQuerySchema)) q: z.output<typeof socialReportQuerySchema>,
  ): Promise<SocialReportView> {
    return this.social.report(actor, q);
  }

  /** The posts behind the report's numbers, `limit` a page (at most 200). */
  @ApiKeyAuth('social:read')
  @RequiresModule('social')
  @Get('social/report/posts')
  socialReportPosts(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(socialReportPostsQuerySchema))
    q: z.output<typeof socialReportPostsQuerySchema>,
  ): Promise<SocialReportPostsView> {
    return this.social.posts(actor, q);
  }
}
