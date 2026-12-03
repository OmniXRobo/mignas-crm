import { Module } from '@nestjs/common';
import { InboxModule } from '../inbox/inbox.module.js';
import { WhatsAppModule } from '../whatsapp/whatsapp.module.js';
import { LeadsController } from './leads.controller.js';
import { LeadsService } from './leads.service.js';

@Module({
  imports: [InboxModule, WhatsAppModule],
  controllers: [LeadsController],
  providers: [LeadsService],
})
export class LeadsModule {}
