import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { InboxModule } from '../inbox/inbox.module.js';
import { WhatsAppModule } from '../whatsapp/whatsapp.module.js';
import { AppointmentRemindersService } from './appointment-reminders.service.js';
import { AppointmentsController } from './appointments.controller.js';
import { AppointmentsService } from './appointments.service.js';
import { MeetingLinksService } from './meeting-links.service.js';

@Module({
  imports: [InboxModule, WhatsAppModule, AuthModule],
  controllers: [AppointmentsController],
  providers: [AppointmentsService, AppointmentRemindersService, MeetingLinksService],
})
export class AppointmentsModule {}
