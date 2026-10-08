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
import { Throttle } from '@nestjs/throttler';
import {
  CANDIDATE_FILE_MAX_BYTES,
  careersApplyFieldsSchema,
  type PublicJob,
} from '@flydesk/shared';
import type { z } from 'zod';
import { Public } from '../auth/decorators.js';
import { ZodPipe } from '../common/zod.js';
import type { UploadedFileLike } from './candidate-files.service.js';
import { CareersService } from './careers.service.js';

/** Public, signed-out routes for the careers page (ADR 0024). */
@ApiTags('careers')
@Controller('careers')
export class CareersController {
  constructor(private readonly careers: CareersService) {}

  @Public()
  @Get('jobs')
  jobs(): Promise<PublicJob[]> {
    return this.careers.jobs();
  }

  @Public()
  @Get('jobs/:id')
  job(@Param('id', new ParseUUIDPipe()) id: string): Promise<PublicJob> {
    return this.careers.job(id);
  }

  /** Multipart: `data` (JSON) and an optional CV in `file`. Five a quarter-hour per address. */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 15 * 60_000 } })
  @Post('jobs/:id/apply')
  @HttpCode(202)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: CANDIDATE_FILE_MAX_BYTES + 1, files: 1 } }),
  )
  async apply(
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() file: UploadedFileLike | undefined,
    @Body(new ZodPipe(careersApplyFieldsSchema)) fields: z.output<typeof careersApplyFieldsSchema>,
  ): Promise<{ received: true }> {
    await this.careers.apply(id, fields.data, file?.size ? file : undefined);
    return { received: true };
  }
}
