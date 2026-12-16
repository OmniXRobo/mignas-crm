import { Module } from '@nestjs/common';
import { InboxModule } from '../inbox/inbox.module.js';
import { WorkspaceController } from './workspace.controller.js';
import { WorkspaceService } from './workspace.service.js';

/** The consultant workspace (ADR 0062): transfers, My Leads, follow-ups, tasks and the bell. */
@Module({
  imports: [InboxModule],
  controllers: [WorkspaceController],
  providers: [WorkspaceService],
})
export class WorkspaceModule {}
