import { Module } from '@nestjs/common';
import { WhatsAppModule } from '../whatsapp/whatsapp.module.js';
import { CatalogController } from './catalog.controller.js';
import {
  CatalogImagesController,
  CatalogProductsController,
} from './catalog-products.controller.js';
import { CatalogProductsService } from './catalog-products.service.js';
import { CatalogService } from './catalog.service.js';
import { CallsController } from './calls.controller.js';
import { CallsService } from './calls.service.js';
import { InboxController } from './inbox.controller.js';
import { ChatExportService } from './export.service.js';
import { ChatExportImportService } from './export-import.service.js';
import { ClientFieldsService } from './client-fields.service.js';
import { ClientStatusesService } from './client-statuses.service.js';
import { DashboardService } from './dashboard.service.js';
import { ConsultantReportService } from './consultant-report.service.js';
import { InboxService } from './inbox.service.js';
import { LabelsService } from './labels.service.js';
import { QuickRepliesService } from './quick-replies.service.js';
import { TemplatesController } from './templates.controller.js';
import { TemplatesService } from './templates.service.js';
import { TypingController } from './typing.controller.js';

@Module({
  imports: [WhatsAppModule],
  controllers: [
    InboxController,
    CallsController,
    TemplatesController,
    TypingController,
    CatalogController,
    CatalogProductsController,
    CatalogImagesController,
  ],
  providers: [
    ClientStatusesService,
    ClientFieldsService,
    DashboardService,
    ConsultantReportService,
    ChatExportService,
    ChatExportImportService,
    InboxService,
    QuickRepliesService,
    CallsService,
    TemplatesService,
    LabelsService,
    CatalogService,
    CatalogProductsService,
  ],
  exports: [InboxService, TemplatesService],
})
export class InboxModule {}
