import { Module } from '@nestjs/common';
import { LeadChatsService } from './lead-chats.service.js';
import { LeadRecordsService } from './lead-records.service.js';
import { LeadRegisterController } from './lead-register.controller.js';
import { LeadRegisterService } from './lead-register.service.js';

@Module({
  controllers: [LeadRegisterController],
  providers: [LeadRegisterService, LeadRecordsService, LeadChatsService],
  exports: [LeadRegisterService, LeadRecordsService],
})
export class LeadRegisterModule {}
