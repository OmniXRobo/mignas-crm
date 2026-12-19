import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import {
  IMPORT_MAX_BYTES,
  clientBoardQuerySchema,
  type ClientCard,
  importCommitSchema,
  type ImportPreview,
  importSettingsSchema,
  type ImportSummary,
  type RegisterActivityView,
  registerLeadInputSchema,
  registerLeadPatchSchema,
  registerLeadQuerySchema,
  type RegisterLeadView,
  type RegisterOptions,
  type UploadedImport,
} from '@flydesk/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { Can, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { sendXlsx } from '../common/send-file.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { LeadRecordsService } from './lead-records.service.js';
import { LeadRegisterService } from './lead-register.service.js';
import { writeXlsx } from './sheets.js';

interface UploadedSheet {
  buffer: Buffer;
  originalname: string;
  size: number;
}

const pageSchema = z.object({ page: z.coerce.number().int().min(1).max(1000).default(1) });

const stamp = () => new Date().toISOString().slice(0, 10);

/**
 * Lead register (ADR 0067). `lead.import` imports for the consultants in scope and sees the
 * import history; `lead.read` / `lead.update` list and change leads in scope; `lead.export`
 * downloads them. Record-level scope is checked in the services.
 */
@ApiTags('lead-register')
@Controller('lead-register')
export class LeadRegisterController {
  constructor(
    private readonly register: LeadRegisterService,
    private readonly records: LeadRecordsService,
  ) {}

  @Can('conversation.read')
  @Get('options')
  options(@Staff() actor: StaffActor): Promise<RegisterOptions> {
    return this.register.options(actor);
  }

  /** Step 1: the file (multipart `file`). Returns its headings and the columns matched. */
  @Can('lead.import')
  @Post('imports')
  @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: IMPORT_MAX_BYTES, files: 1 } }))
  upload(
    @Staff() actor: StaffActor,
    @UploadedFile() file: UploadedSheet | undefined,
  ): Promise<UploadedImport> {
    if (!file?.size) throw Problem.validation([{ path: 'file', message: 'Choose a file.' }]);
    return this.register.upload(actor, file);
  }

  /** Steps 2–4: consultant, columns and statuses → every row checked, duplicates found. */
  @Can('lead.import')
  @Post('imports/:id/preview')
  @HttpCode(200)
  @ApiZodBody(importSettingsSchema)
  preview(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(importSettingsSchema) body: z.output<typeof importSettingsSchema>,
  ): Promise<ImportPreview> {
    return this.register.preview(actor, id, body);
  }

  /** Step 5: imports the valid rows. */
  @Can('lead.import')
  @Post('imports/:id/commit')
  @HttpCode(200)
  @ApiZodBody(importCommitSchema)
  commit(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(importCommitSchema) body: z.output<typeof importCommitSchema>,
  ): Promise<ImportSummary> {
    return this.register.commit(actor, id, body);
  }

  @Can('lead.import')
  @Get('imports')
  history(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(pageSchema)) q: z.output<typeof pageSchema>,
  ): Promise<{ rows: ImportSummary[]; more: boolean }> {
    return this.register.history(actor, q.page);
  }

  /** The rows that were not imported, with the reason, as an Excel file. */
  @Can('lead.import')
  @Get('imports/:id/failed')
  async failed(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const f = await this.register.failedRows(actor, id);
    const data = writeXlsx([
      {
        name: 'Not imported',
        columns: [
          { heading: 'Row', width: 7 },
          ...f.headings.map((h) => ({ heading: h || ' ', width: 20, text: true })),
          { heading: 'Reason', width: 50 },
        ],
        rows: f.rows.map((r) => [r.row, ...r.cells, r.reason]),
      },
    ]);
    sendXlsx(res, `Not imported - ${f.fileName.replace(/\.[^.]+$/, '')}.xlsx`, data);
  }

  /** A blank register: the nine columns and the status dropdown. */
  @Can('conversation.read')
  @Get('template')
  template(@Res() res: Response): void {
    sendXlsx(res, 'Lead Register template.xlsx', writeXlsx([this.records.template()]));
  }

  @Can('lead.export')
  @Get('export')
  async export(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(registerLeadQuerySchema)) q: z.output<typeof registerLeadQuerySchema>,
    @Res() res: Response,
  ): Promise<void> {
    const sheet = await this.records.export(actor, q);
    sendXlsx(res, `Lead Register ${stamp()}.xlsx`, writeXlsx([sheet]));
  }

  /** Leads without a WhatsApp chat yet, as client board cards (ADR 0067). */
  @Can('conversation.read')
  @Get('board-cards')
  boardCards(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(clientBoardQuerySchema)) q: z.output<typeof clientBoardQuerySchema>,
  ): Promise<ClientCard[]> {
    return this.records.boardCards(actor, q);
  }

  @Can('conversation.read')
  @Get('leads')
  list(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(registerLeadQuerySchema)) q: z.output<typeof registerLeadQuerySchema>,
  ): Promise<{ rows: RegisterLeadView[]; more: boolean }> {
    return this.records.list(actor, q);
  }

  @Can('lead.update')
  @Post('leads')
  @ApiZodBody(registerLeadInputSchema)
  create(
    @Staff() actor: StaffActor,
    @ZodBody(registerLeadInputSchema) body: z.output<typeof registerLeadInputSchema>,
  ): Promise<RegisterLeadView> {
    return this.records.create(actor, body);
  }

  @Can('conversation.read')
  @Get('leads/:id')
  detail(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<RegisterLeadView> {
    return this.records.detail(actor, id);
  }

  @Can('lead.update')
  @Patch('leads/:id')
  @ApiZodBody(registerLeadPatchSchema)
  update(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(registerLeadPatchSchema) body: z.output<typeof registerLeadPatchSchema>,
  ): Promise<RegisterLeadView> {
    return this.records.update(actor, id, body);
  }

  @Can('conversation.read')
  @Get('leads/:id/activity')
  activity(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<RegisterActivityView[]> {
    return this.records.activity(actor, id);
  }
}
