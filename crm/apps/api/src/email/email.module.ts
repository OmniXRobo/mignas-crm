import { Module } from '@nestjs/common';
import { EmailController } from './email.controller.js';
import { EmailService } from './email.service.js';
import { MailConnections } from './mail-connections.js';

/** Company email (ADR 0064): each person's own mailbox over IMAP and SMTP. */
@Module({
  controllers: [EmailController],
  providers: [EmailService, MailConnections],
})
export class EmailModule {}
