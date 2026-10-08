import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { InboxModule } from '../inbox/inbox.module.js';
import { CandidateFilesService } from './candidate-files.service.js';
import { CareersController } from './careers.controller.js';
import { CareersService } from './careers.service.js';
import { InterviewRemindersService } from './interview-reminders.service.js';
import { RecruitmentController } from './recruitment.controller.js';
import { RecruitmentService } from './recruitment.service.js';

@Module({
  imports: [AuthModule, InboxModule],
  controllers: [RecruitmentController, CareersController],
  providers: [RecruitmentService, CandidateFilesService, InterviewRemindersService, CareersService],
})
export class RecruitmentModule {}
