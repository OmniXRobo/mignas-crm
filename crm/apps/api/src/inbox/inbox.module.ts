import { Module } from '@nestjs/common';
import { WhatsAppModule } from '../whatsapp/whatsapp.module.js';
import { CallsController } from './calls.controller.js';
import { CallsService } from './calls.service.js';
import { InboxController } from './inbox.controller.js';
import { ChatExportService } from './export.service.js';
import { ChatExportImportService } from './export-import.service.js';
import { ClientStatusesService } from './client-statuses.service.js';
import { DashboardService } from './dashboard.service.js';
import { InboxService } from './inbox.service.js';
import { LabelsService } from './labels.service.js';
import { QuickRepliesService } from './quick-replies.service.js';
import { TemplatesController } from './templates.controller.js';
import { TemplatesService } from './templates.service.js';
import { TypingController } from './typing.controller.js';

@Module({
  imports: [WhatsAppModule],
  controllers: [InboxController, CallsController, TemplatesController, TypingController],
  providers: [
    ClientStatusesService,
    DashboardService,
    ChatExportService,
    ChatExportImportService,
    InboxService,
    QuickRepliesService,
    CallsService,
    TemplatesService,
    LabelsService,
  ],
  exports: [InboxService, TemplatesService],
})
export class InboxModule {}
