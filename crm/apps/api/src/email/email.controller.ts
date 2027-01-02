import { Readable } from 'node:stream';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import {
  MAIL_ATTACHMENTS_MAX_BYTES,
  MAIL_ATTACHMENTS_MAX_FILES,
  mailboxConnectSchema,
  mailFlagsSchema,
  type MailFolderView,
  type MailList,
  mailListQuerySchema,
  type MailMessageView,
  mailRefSchema,
  mailSendSchema,
  type MailSendResult,
  mailServerSchema,
  type MailServerView,
  type MyMailboxView,
  SIGNATURE_IMAGE_MAX_BYTES,
} from '@flydesk/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { Can, RequiresModule, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { sendStoredFile } from '../common/send-file.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { EmailService, type UploadedMailFile } from './email.service.js';

/** Multipart send: the message as JSON in `message`, files in `files`. */
const sendFieldsSchema = z.object({
  message: z.string().transform((raw, ctx) => {
    try {
      return mailSendSchema.parse(JSON.parse(raw));
    } catch (e) {
      if (e instanceof z.ZodError) {
        for (const issue of e.issues)
          ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
      } else {
        ctx.addIssue({ code: 'custom', message: 'The message is not valid.' });
      }
      return z.NEVER;
    }
  }),
});

/**
 * Company email (ADR 0065). Everyone works only with their own mailbox; `email.manage` sets the
 * mail server and sees who has connected one, never anyone's mail.
 */
@ApiTags('email')
@Controller('email')
@RequiresModule('company_email')
export class EmailController {
  constructor(private readonly email: EmailService) {}

  // ───────────── Administrators ─────────────

  @Can('email.manage')
  @Get('server')
  server(@Staff() actor: StaffActor): Promise<MailServerView> {
    return this.email.serverView(actor);
  }

  @Can('email.manage')
  @Put('server')
  @ApiZodBody(mailServerSchema)
  saveServer(
    @Staff() actor: StaffActor,
    @ZodBody(mailServerSchema) body: z.output<typeof mailServerSchema>,
  ): Promise<MailServerView> {
    return this.email.saveServer(actor, body);
  }

  @Can('email.manage')
  @Delete('mailboxes/:userId')
  @HttpCode(204)
  async removeMailbox(
    @Staff() actor: StaffActor,
    @Param('userId', new ParseUUIDPipe()) userId: string,
  ): Promise<void> {
    await this.email.removeMailbox(actor, userId);
  }

  // ───────────── My mailbox ─────────────

  @Can('email.use')
  @Get('mailbox')
  mailbox(@Staff() actor: StaffActor): Promise<MyMailboxView> {
    return this.email.myMailbox(actor);
  }

  /** Connects or updates the caller's mailbox; a new address or password is checked first. */
  @Can('email.use')
  @Put('mailbox')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiZodBody(mailboxConnectSchema)
  connect(
    @Staff() actor: StaffActor,
    @ZodBody(mailboxConnectSchema) body: z.output<typeof mailboxConnectSchema>,
  ): Promise<MyMailboxView> {
    return this.email.connect(actor, body);
  }

  @Can('email.use')
  @Delete('mailbox')
  @HttpCode(204)
  async disconnect(@Staff() actor: StaffActor): Promise<void> {
    await this.email.disconnect(actor);
  }

  /** The photo or logo under the caller's signature (multipart, one file as `file`). */
  @Can('email.use')
  @Post('mailbox/signature-image')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    // One byte over the limit still arrives, so the service can say what the limit is.
    FileInterceptor('file', { limits: { fileSize: SIGNATURE_IMAGE_MAX_BYTES + 1, files: 1 } }),
  )
  setSignatureImage(
    @Staff() actor: StaffActor,
    @UploadedFile() file: UploadedMailFile | undefined,
  ): Promise<MyMailboxView> {
    return this.email.setSignatureImage(actor, file);
  }

  @Can('email.use')
  @Delete('mailbox/signature-image')
  removeSignatureImage(@Staff() actor: StaffActor): Promise<MyMailboxView> {
    return this.email.removeSignatureImage(actor);
  }

  @Can('email.use')
  @Get('mailbox/signature-image')
  async signatureImage(@Staff() actor: StaffActor, @Res() res: Response): Promise<void> {
    const file = await this.email.signatureImageFile(actor);
    sendStoredFile(res, {
      body: Readable.from(file.content),
      fileName: file.contentType === 'image/png' ? 'signature.png' : 'signature.jpg',
      mimeType: file.contentType,
      contentLength: file.content.length,
    });
  }

  @Can('email.use')
  @Get('unread')
  unread(@Staff() actor: StaffActor): Promise<{ unread: number | null }> {
    return this.email.unread(actor);
  }

  @Can('email.use')
  @Get('folders')
  folders(@Staff() actor: StaffActor): Promise<MailFolderView[]> {
    return this.email.folders(actor);
  }

  @Can('email.use')
  @Get('messages')
  list(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(mailListQuerySchema)) q: z.output<typeof mailListQuerySchema>,
  ): Promise<MailList> {
    return this.email.list(actor, q);
  }

  @Can('email.use')
  @Get('messages/:folder/:uid')
  message(
    @Staff() actor: StaffActor,
    @Param(new ZodPipe(mailRefSchema)) ref: z.output<typeof mailRefSchema>,
  ): Promise<MailMessageView> {
    return this.email.message(actor, ref);
  }

  @Can('email.use')
  @Patch('messages/:folder/:uid')
  @HttpCode(204)
  @ApiZodBody(mailFlagsSchema)
  async flags(
    @Staff() actor: StaffActor,
    @Param(new ZodPipe(mailRefSchema)) ref: z.output<typeof mailRefSchema>,
    @ZodBody(mailFlagsSchema) body: z.output<typeof mailFlagsSchema>,
  ): Promise<void> {
    await this.email.setFlags(actor, ref, body);
  }

  @Can('email.use')
  @Delete('messages/:folder/:uid')
  remove(
    @Staff() actor: StaffActor,
    @Param(new ZodPipe(mailRefSchema)) ref: z.output<typeof mailRefSchema>,
  ): Promise<{ deleted: 'trash' | 'permanently' }> {
    return this.email.remove(actor, ref);
  }

  @Can('email.use')
  @Get('messages/:folder/:uid/attachments/:index')
  async attachment(
    @Staff() actor: StaffActor,
    @Param('folder') folder: string,
    @Param('uid') uid: string,
    @Param('index', new ParseIntPipe()) index: number,
    @Res() res: Response,
  ): Promise<void> {
    const ref = new ZodPipe(mailRefSchema).transform({ folder, uid });
    const file = await this.email.attachment(actor, ref, index);
    sendStoredFile(res, {
      body: Readable.from(file.content),
      fileName: file.fileName,
      mimeType: file.contentType,
      contentLength: file.content.length,
    });
  }

  @Can('email.use')
  @Post('send')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FilesInterceptor('files', MAIL_ATTACHMENTS_MAX_FILES, {
      limits: { fileSize: MAIL_ATTACHMENTS_MAX_BYTES, files: MAIL_ATTACHMENTS_MAX_FILES },
    }),
  )
  send(
    @Staff() actor: StaffActor,
    @UploadedFiles() files: UploadedMailFile[] | undefined,
    @Body(new ZodPipe(sendFieldsSchema)) fields: z.output<typeof sendFieldsSchema>,
  ): Promise<MailSendResult> {
    return this.email.send(actor, fields.message, files ?? []);
  }
}
