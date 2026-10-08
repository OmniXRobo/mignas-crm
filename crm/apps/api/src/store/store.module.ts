import { Module } from '@nestjs/common';
import { AccountsService } from './accounts.service.js';
import { AgentService } from './agent.service.js';
import { CatalogService } from './catalog.service.js';
import { CheckoutService } from './checkout.service.js';
import { ClientScope } from './client-scope.js';
import { LicencesService } from './licences.service.js';
import { LiveFeedService } from './live-feed.service.js';
import { EaMachineController, PortalStoreController } from './portal-store.controller.js';
import { AppSettingsService } from './settings.service.js';
import { StoreController } from './store.controller.js';

/** The EA store (ADR 0031): catalogue, crypto checkout, licences, MT5 accounts, live dashboard. */
@Module({
  controllers: [StoreController, PortalStoreController, EaMachineController],
  providers: [
    AccountsService,
    AgentService,
    AppSettingsService,
    CatalogService,
    CheckoutService,
    ClientScope,
    LicencesService,
    LiveFeedService,
  ],
  exports: [AppSettingsService],
})
export class StoreModule {}
