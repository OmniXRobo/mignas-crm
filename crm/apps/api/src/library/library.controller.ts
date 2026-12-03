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
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import {
  type ForwardResult,
  LIBRARY_MAX_BYTES,
  type LibraryFileView,
  type LibraryListing,
  libraryFilePatchSchema,
  libraryFolderInputSchema,
  libraryFolderPatchSchema,
  libraryListQuerySchema,
  librarySendSchema,
  libraryUploadFieldsSchema,
} from '@flydesk/shared';
import type { Response } from 'express';
import type { z } from 'zod';
import { Can, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { LiveInterceptor } from '../live/live.interceptor.js';
import { LibraryService } from './library.service.js';

interface Uploaded {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

/** The team's shared Files page (ADR 0039). Record-level checks live in LibraryService. */
@ApiTags('library')
@Controller('library')
export class LibraryController {
  constructor(private readonly library: LibraryService) {}

  @Can('conversation.read')
  @Get()
  list(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(libraryListQuerySchema)) q: z.output<typeof libraryListQuerySchema>,
  ): Promise<LibraryListing> {
    return this.library.list(actor, q.folderId, q.search);
  }

  @Can('conversation.reply')
  @Post('folders')
  @ApiZodBody(libraryFolderInputSchema)
  createFolder(
    @Staff() actor: StaffActor,
    @ZodBody(libraryFolderInputSchema) body: z.output<typeof libraryFolderInputSchema>,
  ): Promise<{ id: string }> {
    return this.library.createFolder(actor, body);
  }

  @Can('conversation.reply')
  @Patch('folders/:id')
  @HttpCode(204)
  @ApiZodBody(libraryFolderPatchSchema)
  async updateFolder(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(libraryFolderPatchSchema) body: z.output<typeof libraryFolderPatchSchema>,
  ): Promise<void> {
    await this.library.updateFolder(actor, id, body);
  }

  @Can('conversation.reply')
  @Delete('folders/:id')
  @HttpCode(204)
  async deleteFolder(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.library.deleteFolder(actor, id);
  }

  /** Multipart: `file`, and `folderId` (none for the top level). */
  @Can('conversation.reply')
  @Post('files')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: LIBRARY_MAX_BYTES, files: 1 } }))
  upload(
    @Staff() actor: StaffActor,
    @UploadedFile() file: Uploaded | undefined,
    @Body(new ZodPipe(libraryUploadFieldsSchema))
    fields: z.output<typeof libraryUploadFieldsSchema>,
  ): Promise<LibraryFileView> {
    if (!file?.size) throw Problem.validation([{ path: 'file', message: 'Choose a file.' }]);
    return this.library.upload(actor, fields.folderId, file);
  }

  @Can('conversation.reply')
  @Patch('files/:id')
  @HttpCode(204)
  @ApiZodBody(libraryFilePatchSchema)
  async updateFile(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(libraryFilePatchSchema) body: z.output<typeof libraryFilePatchSchema>,
  ): Promise<void> {
    await this.library.updateFile(actor, id, body);
  }

  @Can('conversation.reply')
  @Delete('files/:id')
  @HttpCode(204)
  async deleteFile(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.library.deleteFile(actor, id);
  }

  /**
   * The file itself. Photos, videos, audio and PDFs open in the page (sandboxed); `?download=1`
   * always downloads. Ranges let videos and audio seek.
   */
  @Can('conversation.read')
  @Get('files/:id/content')
  async content(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query('download') download: string | undefined,
    @Headers('range') range: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const validRange = range && /^bytes=\d*-\d*$/.test(range) ? range : undefined;
    const f = await this.library.content(actor, id, validRange);
    const inline =
      download !== '1' &&
      /^(image\/(jpeg|png|webp)|video\/(mp4|3gpp)|audio\/|application\/pdf$)/.test(f.mimeType);
    const ascii = f.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
    res.status(f.object.contentRange ? 206 : 200);
    res.setHeader('Content-Type', inline ? f.mimeType : 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.fileName)}`,
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    if (f.object.contentLength !== undefined)
      res.setHeader('Content-Length', String(f.object.contentLength));
    if (f.object.contentRange) res.setHeader('Content-Range', f.object.contentRange);
    f.object.body.on('error', () => res.destroy());
    f.object.body.pipe(res);
  }

  /** "Share inside": sends the file into up to five chats on the CRM's numbers. */
  @Can('conversation.reply')
  @Post('files/:id/send')
  @UseInterceptors(LiveInterceptor)
  @ApiZodBody(librarySendSchema)
  send(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(librarySendSchema) body: z.output<typeof librarySendSchema>,
  ): Promise<ForwardResult> {
    return this.library.send(actor, id, body);
  }
}
