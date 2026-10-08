import { Module } from '@nestjs/common';
import { GraphClient } from './graph.client.js';
import { MetaWebhookController, WhatsAppSetupController } from './whatsapp.controller.js';
import { WhatsAppService } from './whatsapp.service.js';

@Module({
  controllers: [MetaWebhookController, WhatsAppSetupController],
  providers: [WhatsAppService, GraphClient],
  exports: [GraphClient],
})
export class WhatsAppModule {}
