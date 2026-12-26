import { Module } from '@nestjs/common';
import { InboxModule } from '../inbox/inbox.module.js';
import { LeadRegisterModule } from '../lead-register/lead-register.module.js';
import { ApiKeysController } from './api-keys.controller.js';
import { ApiKeysService } from './api-keys.service.js';
import { ExternalController } from './external.controller.js';

@Module({
  imports: [InboxModule, LeadRegisterModule],
  controllers: [ApiKeysController, ExternalController],
  providers: [ApiKeysService],
})
export class ExternalModule {}
