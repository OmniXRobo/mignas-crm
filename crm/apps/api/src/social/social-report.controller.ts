import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  socialReportExportQuerySchema,
  socialReportPostsQuerySchema,
  type SocialReportPostsView,
  socialReportQuerySchema,
  type SocialReportView,
} from '@flydesk/shared';
import type { Response } from 'express';
import type { z } from 'zod';
import { Can, RequiresModule, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { ZodPipe } from '../common/zod.js';
import { SocialReportService } from './social-report.service.js';

type ExportQuery = z.output<typeof socialReportExportQuerySchema>;

/** The social media report (ADR 0074): read only. */
@ApiTags('social-report')
@Controller('social/report')
@RequiresModule('social')
export class SocialReportController {
  constructor(private readonly reports: SocialReportService) {}

  @Can('social_report.read')
  @Get()
  report(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(socialReportQuerySchema)) q: z.output<typeof socialReportQuerySchema>,
  ): Promise<SocialReportView> {
    return this.reports.report(actor, q);
  }

  /** One line per post, newest first: link, times, state, figures and why it failed. */
  @Can('social_report.read')
  @Get('posts')
  posts(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(socialReportPostsQuerySchema))
    q: z.output<typeof socialReportPostsQuerySchema>,
  ): Promise<SocialReportPostsView> {
    return this.reports.posts(actor, q);
  }

  @Can('social_report.read')
  @Get('export.csv')
  async csv(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(socialReportExportQuerySchema)) q: ExportQuery,
    @Res() res: Response,
  ): Promise<void> {
    this.send(res, await this.reports.export(actor, q, 'csv'));
  }

  @Can('social_report.read')
  @Get('export.pdf')
  async pdf(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(socialReportExportQuerySchema)) q: ExportQuery,
    @Res() res: Response,
  ): Promise<void> {
    this.send(res, await this.reports.export(actor, q, 'pdf'));
  }

  private send(res: Response, file: { name: string; type: string; body: Buffer }): void {
    res.setHeader('Content-Type', file.type);
    res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(file.body);
  }
}
