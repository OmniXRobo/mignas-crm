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
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import {
  calendarMoveSchema,
  type GroupRunPreview,
  LIBRARY_VIDEO_MAX_BYTES,
  manualDestinationInputSchema,
  type ManualDestinationView,
  manualTaskPatchSchema,
  manualTaskRescheduleSchema,
  type ManualTaskView,
  publishingGroupInputSchema,
  type PublishingGroupView,
  type SocialCalendarEvent,
  socialCalendarQuerySchema,
  socialAiWriteSchema,
  type SocialAiWriteView,
  socialContentInputSchema,
  socialContentPatchSchema,
  socialContentQuerySchema,
  type SocialContentView,
  type SocialDashboardView,
  type SocialHistoryRow,
  socialHistoryQuerySchema,
  type SocialLibraryOptions,
  socialPublishingSettingsSchema,
  socialScheduleInputSchema,
  socialSchedulePatchSchema,
  type SocialScheduleView,
  mediaPlatformsSchema,
  socialAiPostSchema,
  type SocialAiPostView,
  socialResultsQuerySchema,
} from '@flydesk/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { RequiresModule, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { SocialLiveInterceptor } from './social-live.interceptor.js';
import { SocialLibraryService, type UploadedLibraryFile } from './social-library.service.js';

const taskQuerySchema = z.object({
  status: z.enum(['pending', 'done', 'moderation', 'skipped', 'all']).default('pending'),
});
const scheduleQuerySchema = z.object({ contentId: z.uuid().optional() });

/**
 * Social media library, schedules, calendar and publishing history (ADR 0051). Who may do what
 * is checked in SocialLibraryService (create, approve or manage social posts).
 */
@ApiTags('social-library')
@Controller('social/library')
@RequiresModule('social')
@UseInterceptors(SocialLiveInterceptor)
export class SocialLibraryController {
  constructor(private readonly library: SocialLibraryService) {}

  @Get('options')
  options(@Staff() actor: StaffActor): Promise<SocialLibraryOptions> {
    return this.library.options(actor);
  }

  @Get('dashboard')
  dashboard(@Staff() actor: StaffActor): Promise<SocialDashboardView> {
    return this.library.dashboard(actor);
  }

  @Put('settings')
  @HttpCode(204)
  @ApiZodBody(socialPublishingSettingsSchema)
  async settings(
    @Staff() actor: StaffActor,
    @ZodBody(socialPublishingSettingsSchema) body: z.output<typeof socialPublishingSettingsSchema>,
  ): Promise<void> {
    await this.library.saveSettings(actor, body);
  }

  // Content

  @Get('contents')
  contents(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(socialContentQuerySchema)) q: z.output<typeof socialContentQuerySchema>,
  ): Promise<SocialContentView[]> {
    return this.library.listContents(actor, q);
  }

  @Post('contents')
  @ApiZodBody(socialContentInputSchema)
  createContent(
    @Staff() actor: StaffActor,
    @ZodBody(socialContentInputSchema) body: z.output<typeof socialContentInputSchema>,
  ): Promise<SocialContentView> {
    return this.library.createContent(actor, body);
  }

  @Get('contents/:id')
  content(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<SocialContentView> {
    return this.library.getContent(actor, id);
  }

  @Patch('contents/:id')
  @ApiZodBody(socialContentPatchSchema)
  updateContent(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(socialContentPatchSchema) body: z.output<typeof socialContentPatchSchema>,
  ): Promise<SocialContentView> {
    return this.library.updateContent(actor, id, body);
  }

  /** The AI writes or improves a post's title, caption and hashtags; nothing is saved. */
  @Post('ai-write')
  @HttpCode(200)
  @ApiZodBody(socialAiWriteSchema)
  aiWrite(
    @Staff() actor: StaffActor,
    @ZodBody(socialAiWriteSchema) body: z.output<typeof socialAiWriteSchema>,
  ): Promise<SocialAiWriteView> {
    return this.library.aiWrite(actor, body);
  }

  @Post('contents/:id/duplicate')
  duplicate(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<SocialContentView> {
    return this.library.duplicateContent(actor, id);
  }

  @Delete('contents/:id')
  @HttpCode(204)
  async deleteContent(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.library.deleteContent(actor, id);
  }

  /**
   * Multipart `file`: a JPEG, PNG or WebP photo (15 MB) or an MP4 video (200 MB). With
   * `?replace=<fileId>` the new file takes that file's place (ADR 0057).
   */
  @Post('contents/:id/media')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: LIBRARY_VIDEO_MAX_BYTES, files: 1 } }),
  )
  upload(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() file: UploadedLibraryFile | undefined,
    @Query('replace', new ParseUUIDPipe({ optional: true })) replace: string | undefined,
    @Query('platforms') platforms: string | undefined,
  ): Promise<SocialContentView> {
    if (!file?.size) throw Problem.validation([{ path: 'file', message: 'Choose a file.' }]);
    const only = mediaPlatformsSchema.safeParse({
      platforms: (platforms ?? '').split(',').filter(Boolean),
    });
    if (!only.success)
      throw Problem.validation([{ path: 'platforms', message: 'Unknown platform.' }]);
    return this.library.uploadMedia(actor, id, file, replace ?? null, only.data.platforms);
  }

  /** "Use this photo for" every platform or chosen ones (ADR 0061). */
  @Patch('contents/:id/media/:fileId')
  @ApiZodBody(mediaPlatformsSchema)
  filePlatforms(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @ZodBody(mediaPlatformsSchema) body: z.output<typeof mediaPlatformsSchema>,
  ): Promise<SocialContentView> {
    return this.library.setFilePlatforms(actor, id, fileId, body.platforms);
  }

  /** The photo cut to a platform's recommended size, as it will be published (ADR 0061). */
  @Get('media/:fileId/preview/:platform')
  async platformPreview(
    @Staff() actor: StaffActor,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @Param('platform') platform: string,
    @Query('type') type: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    await this.library.platformPreview(actor, fileId, platform, res, type);
  }

  /** Create AI Post (ADR 0061): a draft with title, caption, hashtags and picture. */
  @Post('ai-post')
  @HttpCode(200)
  @ApiZodBody(socialAiPostSchema)
  aiPost(
    @Staff() actor: StaffActor,
    @ZodBody(socialAiPostSchema) body: z.output<typeof socialAiPostSchema>,
  ): Promise<SocialAiPostView> {
    return this.library.aiPost(actor, body);
  }

  /** Publishing History (ADR 0061): every platform, group and date with a plain status. */
  @Get('results')
  results(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(socialResultsQuerySchema)) q: z.output<typeof socialResultsQuerySchema>,
  ) {
    return this.library.results(actor, q);
  }

  @Delete('contents/:id/media/:fileId')
  removeMedia(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
  ): Promise<SocialContentView> {
    return this.library.removeMedia(actor, id, fileId);
  }

  @Get('media/:fileId')
  async media(
    @Staff() actor: StaffActor,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @Query('download') download: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    await this.library.mediaFile(actor, fileId, res, download === '1');
  }

  // Destinations and publishing groups

  @Post('destinations')
  @ApiZodBody(manualDestinationInputSchema)
  createDestination(
    @Staff() actor: StaffActor,
    @ZodBody(manualDestinationInputSchema) body: z.output<typeof manualDestinationInputSchema>,
  ): Promise<ManualDestinationView> {
    return this.library.createDestination(actor, body);
  }

  @Put('destinations/:id')
  @ApiZodBody(manualDestinationInputSchema)
  updateDestination(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(manualDestinationInputSchema) body: z.output<typeof manualDestinationInputSchema>,
  ): Promise<ManualDestinationView> {
    return this.library.updateDestination(actor, id, body);
  }

  @Delete('destinations/:id')
  @HttpCode(204)
  async deleteDestination(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.library.deleteDestination(actor, id);
  }

  @Post('groups')
  @ApiZodBody(publishingGroupInputSchema)
  createGroup(
    @Staff() actor: StaffActor,
    @ZodBody(publishingGroupInputSchema) body: z.output<typeof publishingGroupInputSchema>,
  ): Promise<PublishingGroupView> {
    return this.library.createGroup(actor, body);
  }

  @Put('groups/:id')
  @ApiZodBody(publishingGroupInputSchema)
  updateGroup(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(publishingGroupInputSchema) body: z.output<typeof publishingGroupInputSchema>,
  ): Promise<PublishingGroupView> {
    return this.library.updateGroup(actor, id, body);
  }

  @Delete('groups/:id')
  @HttpCode(204)
  async deleteGroup(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.library.deleteGroup(actor, id);
  }

  // Schedules

  @Get('schedules')
  schedules(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(scheduleQuerySchema)) q: z.output<typeof scheduleQuerySchema>,
  ): Promise<SocialScheduleView[]> {
    return this.library.listSchedules(actor, q.contentId);
  }

  @Post('schedules')
  @ApiZodBody(socialScheduleInputSchema)
  createSchedule(
    @Staff() actor: StaffActor,
    @ZodBody(socialScheduleInputSchema) body: z.output<typeof socialScheduleInputSchema>,
  ): Promise<SocialScheduleView> {
    return this.library.createSchedule(actor, body);
  }

  /** Where a schedule would publish automatically and what becomes manual, without saving. */
  @Post('schedules/preview')
  @HttpCode(200)
  @ApiZodBody(socialScheduleInputSchema)
  preview(
    @Staff() actor: StaffActor,
    @ZodBody(socialScheduleInputSchema) body: z.output<typeof socialScheduleInputSchema>,
  ): Promise<{
    automatic: { accountId: string; platform: string }[];
    manual: { name: string; reason: string }[];
    groups: GroupRunPreview;
  }> {
    return this.library.previewSchedule(actor, body);
  }

  @Get('schedules/:id')
  schedule(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<SocialScheduleView> {
    return this.library.getSchedule(actor, id);
  }

  @Patch('schedules/:id')
  @ApiZodBody(socialSchedulePatchSchema)
  updateSchedule(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(socialSchedulePatchSchema) body: z.output<typeof socialSchedulePatchSchema>,
  ): Promise<SocialScheduleView> {
    return this.library.updateSchedule(actor, id, body);
  }

  // Calendar, history and manual tasks

  @Get('calendar')
  calendar(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(socialCalendarQuerySchema)) q: z.output<typeof socialCalendarQuerySchema>,
  ): Promise<SocialCalendarEvent[]> {
    return this.library.calendar(actor, q);
  }

  @Post('calendar/move')
  @HttpCode(204)
  @ApiZodBody(calendarMoveSchema)
  async move(
    @Staff() actor: StaffActor,
    @ZodBody(calendarMoveSchema) body: z.output<typeof calendarMoveSchema>,
  ): Promise<void> {
    await this.library.move(actor, body);
  }

  @Get('history')
  history(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(socialHistoryQuerySchema)) q: z.output<typeof socialHistoryQuerySchema>,
  ): Promise<{ rows: SocialHistoryRow[]; more: boolean }> {
    return this.library.history(actor, q);
  }

  @Post('history/:targetId/retry')
  @HttpCode(204)
  async retry(
    @Staff() actor: StaffActor,
    @Param('targetId', new ParseUUIDPipe()) targetId: string,
  ): Promise<void> {
    await this.library.retryTarget(actor, targetId);
  }

  @Get('tasks')
  tasks(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(taskQuerySchema)) q: z.output<typeof taskQuerySchema>,
  ): Promise<ManualTaskView[]> {
    return this.library.tasks(actor, q.status);
  }

  @Patch('tasks/:id')
  @HttpCode(204)
  @ApiZodBody(manualTaskPatchSchema)
  async updateTask(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(manualTaskPatchSchema) body: z.output<typeof manualTaskPatchSchema>,
  ): Promise<void> {
    await this.library.updateTask(actor, id, body);
  }

  /** Moves a task waiting to be posted to another time, within the group posting limits. */
  @Post('tasks/:id/reschedule')
  @HttpCode(200)
  @ApiZodBody(manualTaskRescheduleSchema)
  rescheduleTask(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(manualTaskRescheduleSchema) body: z.output<typeof manualTaskRescheduleSchema>,
  ): Promise<{ dueAt: string }> {
    return this.library.rescheduleTask(actor, id, body);
  }
}
