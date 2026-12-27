import { Module } from '@nestjs/common';
import { GraphClient } from './graph.client.js';
import { MetaWebhookController, WhatsAppSetupController } from './whatsapp.controller.js';
import { WhatsAppQrController } from './whatsapp-qr.controller.js';
import { WhatsAppQrService } from './whatsapp-qr.service.js';
import { WhatsAppService } from './whatsapp.service.js';

@Module({
  controllers: [MetaWebhookController, WhatsAppSetupController, WhatsAppQrController],
  providers: [WhatsAppService, WhatsAppQrService, GraphClient],
  exports: [GraphClient, WhatsAppQrService],
})
export class WhatsAppModule {}
