import {
  Body,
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
  applySchema,
  CANDIDATE_FILE_MAX_BYTES,
  type InterviewReminderResult,
  interviewReminderFieldsSchema,
  MAX_MEDIA_BYTES,
  candidateFileFieldsSchema,
  type CandidateFileView,
  type ApplicationCard,
  type CandidateDetail,
  candidateInputSchema,
  interviewInputSchema,
  interviewStatusSchema,
  type InterviewView,
  jobInputSchema,
  type JobSummary,
  type RecruitmentOptions,
  moveStageSchema,
  scorecardInputSchema,
  type ScorecardView,
  setOutcomeSchema,
} from '@flydesk/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { LiveInterceptor } from '../live/live.interceptor.js';
import { CandidateFilesService } from './candidate-files.service.js';
import { InterviewRemindersService } from './interview-reminders.service.js';
import { RecruitmentService } from './recruitment.service.js';

/** The parts of a multer upload we use. */
interface UploadedCandidateFile {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

const listSchema = z.object({
  jobId: z.uuid().optional(),
  outcome: z.enum(['active', 'hired', 'rejected', 'withdrawn', 'talent_pool', 'all']).optional(),
  search: z.string().trim().min(1).max(100).optional(),
});

const rangeSchema = z.object({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  mine: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

const interviewPatchSchema = z
  .object({
    status: interviewStatusSchema.optional(),
    notes: z.string().trim().max(2000).optional(),
    startsAt: z.iso.datetime({ offset: true }).optional(),
    durationMin: z.number().int().min(5).max(480).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

/**
 * Recruitment endpoints. Permission checks are in the service because they depend on scope
 * (all vs own) and on interview panels; the HR domain seal is enforced by `authorize`.
 */
@ApiTags('recruitment')
@Controller('recruitment')
export class RecruitmentController {
  constructor(
    private readonly recruitment: RecruitmentService,
    private readonly files: CandidateFilesService,
    private readonly reminders: InterviewRemindersService,
  ) {}

  @Get('staff')
  staff(@Staff() actor: StaffActor): Promise<{ id: string; name: string }[]> {
    return this.recruitment.staffOptions(actor);
  }

  @Get('options')
  options(@Staff() actor: StaffActor): Promise<RecruitmentOptions> {
    return this.recruitment.options(actor);
  }

  @Get('jobs')
  jobs(@Staff() actor: StaffActor): Promise<JobSummary[]> {
    return this.recruitment.listJobs(actor);
  }

  @Post('jobs')
  @ApiZodBody(jobInputSchema)
  createJob(
    @Staff() actor: StaffActor,
    @ZodBody(jobInputSchema) body: z.output<typeof jobInputSchema>,
  ): Promise<{ id: string }> {
    return this.recruitment.createJob(actor, body);
  }

  @Put('jobs/:id')
  @HttpCode(204)
  @ApiZodBody(jobInputSchema)
  async updateJob(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(jobInputSchema) body: z.output<typeof jobInputSchema>,
  ): Promise<void> {
    await this.recruitment.updateJob(actor, id, body);
  }

  @Get('applications')
  applications(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(listSchema)) q: z.infer<typeof listSchema>,
  ): Promise<ApplicationCard[]> {
    return this.recruitment.listApplications(actor, q);
  }

  @Post('applications/:id/stage')
  @HttpCode(204)
  @ApiZodBody(moveStageSchema)
  async move(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(moveStageSchema) body: z.output<typeof moveStageSchema>,
  ): Promise<void> {
    await this.recruitment.moveStage(actor, id, body.stage, body.note);
  }

  @Post('applications/:id/outcome')
  @HttpCode(204)
  @ApiZodBody(setOutcomeSchema)
  async outcome(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(setOutcomeSchema) body: z.output<typeof setOutcomeSchema>,
  ): Promise<void> {
    await this.recruitment.setOutcome(actor, id, body.outcome, body.reason);
  }

  @Post('candidates')
  @ApiZodBody(candidateInputSchema)
  createCandidate(
    @Staff() actor: StaffActor,
    @ZodBody(candidateInputSchema) body: z.output<typeof candidateInputSchema>,
  ): Promise<{ id: string; applicationId: string | null }> {
    return this.recruitment.createCandidate(actor, body);
  }

  @Get('candidates/:id')
  candidate(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<CandidateDetail> {
    return this.recruitment.candidate(actor, id);
  }

  @Put('candidates/:id')
  @HttpCode(204)
  @ApiZodBody(candidateInputSchema)
  async updateCandidate(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(candidateInputSchema) body: z.output<typeof candidateInputSchema>,
  ): Promise<void> {
    await this.recruitment.updateCandidate(actor, id, body);
  }

  @Get('candidates/:id/files')
  candidateFiles(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<CandidateFileView[]> {
    return this.files.list(actor, id);
  }

  /** A CV or other document (multipart: file + kind). */
  @Post('candidates/:id/files')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    // A little over the limit, so the service can answer in plain words instead of multer.
    FileInterceptor('file', { limits: { fileSize: CANDIDATE_FILE_MAX_BYTES + 1, files: 1 } }),
  )
  addFile(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() file: UploadedCandidateFile | undefined,
    @Body(new ZodPipe(candidateFileFieldsSchema))
    fields: z.output<typeof candidateFileFieldsSchema>,
  ): Promise<{ id: string }> {
    if (!file?.size) throw Problem.validation([{ path: 'file', message: 'Choose a file.' }]);
    return this.files.upload(actor, id, fields.kind, file);
  }

  /** Always downloads (never opens in the page), so a document can never run as a web page. */
  @Get('files/:id')
  async file(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const f = await this.files.content(actor, id);
    const ascii = f.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.fileName)}`,
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    if (f.object.contentLength !== undefined)
      res.setHeader('Content-Length', String(f.object.contentLength));
    f.object.body.on('error', () => res.destroy());
    f.object.body.pipe(res);
  }

  @Delete('files/:id')
  @HttpCode(204)
  async removeFile(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.files.remove(actor, id);
  }

  @Post('candidates/:id/applications')
  @ApiZodBody(applySchema)
  apply(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(applySchema) body: z.output<typeof applySchema>,
  ): Promise<{ id: string }> {
    return this.recruitment.apply(actor, id, body.jobId);
  }

  @Get('interviews')
  interviews(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(rangeSchema)) q: z.output<typeof rangeSchema>,
  ): Promise<InterviewView[]> {
    return this.recruitment.listInterviews(actor, {
      from: new Date(q.from),
      to: new Date(q.to),
      mine: q.mine,
    });
  }

  @Post('interviews')
  @ApiZodBody(interviewInputSchema)
  schedule(
    @Staff() actor: StaffActor,
    @ZodBody(interviewInputSchema) body: z.output<typeof interviewInputSchema>,
  ): Promise<{ id: string }> {
    return this.recruitment.scheduleInterview(actor, body);
  }

  @Patch('interviews/:id')
  @HttpCode(204)
  @ApiZodBody(interviewPatchSchema)
  async updateInterview(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(interviewPatchSchema) body: z.output<typeof interviewPatchSchema>,
  ): Promise<void> {
    await this.recruitment.updateInterview(actor, id, body);
  }

  /**
   * Sends the candidate an approved WhatsApp template about this interview (multipart: data, the
   * WhatsApp number, and the header file when the template has one).
   */
  @Post('interviews/:id/whatsapp-reminder')
  @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_MEDIA_BYTES, files: 1 } }),
    LiveInterceptor,
  )
  remind(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() file: UploadedCandidateFile | undefined,
    @Body(new ZodPipe(interviewReminderFieldsSchema))
    fields: z.output<typeof interviewReminderFieldsSchema>,
  ): Promise<InterviewReminderResult> {
    return this.reminders.send(actor, id, fields, file?.size ? file : undefined);
  }

  @Get('interviews/:id/my-scorecard')
  myScorecard(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ScorecardView | null> {
    return this.recruitment.myScorecard(actor, id);
  }

  @Put('interviews/:id/scorecard')
  @HttpCode(204)
  @ApiZodBody(scorecardInputSchema)
  async scorecard(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(scorecardInputSchema) body: z.output<typeof scorecardInputSchema>,
  ): Promise<void> {
    await this.recruitment.submitScorecard(actor, id, body);
  }
}
