import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  type IbSettings,
  licenceCheckSchema,
  type LicenceView,
  orderCreateSchema,
  type OrderView,
  paymentSubmitFieldsSchema,
  type ProductView,
  tradingAccountInputSchema,
  tradingAccountUpdateSchema,
  type TradingAccountView,
  type WalletView,
} from '@flydesk/shared';
import { checkLicence, type LicenceCheck } from '@flydesk/store';
import type { Response } from 'express';
import type { z } from 'zod';
import { Client, PortalAuth, Public, RequiresModule } from '../auth/decorators.js';
import type { PortalActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { sendStoredFile, sendTextFile } from '../common/send-file.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AccountsService } from './accounts.service.js';
import {
  type AgentJob,
  AgentService,
  agentStatusSchema,
  heartbeatSchema,
} from './agent.service.js';
import { CatalogService, type UploadedStoreFile } from './catalog.service.js';
import { CheckoutService, MAX_RECEIPT_BYTES } from './checkout.service.js';
import { LicencesService } from './licences.service.js';
import {
  type AgentScreen,
  type LiveFeedView,
  LiveFeedService,
  liveSnapshotSchema,
  screenStatusSchema,
} from './live-feed.service.js';

/** Screen containers on the private network are named omnix-screen-<slot> (MT5 server agent). */
const SCREEN_HOST_PREFIX = 'omnix-screen-';
import { AppSettingsService } from './settings.service.js';

/** The client portal's store: EAs, checkout, licences, MT5 accounts and the live dashboard. */
@ApiTags('portal-store')
@PortalAuth()
@RequiresModule('ea_store')
@Controller('portal/store')
export class PortalStoreController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly checkout: CheckoutService,
    private readonly licences: LicencesService,
    private readonly accounts: AccountsService,
    private readonly feeds: LiveFeedService,
    private readonly settings: AppSettingsService,
  ) {}

  @Get('products')
  products(@Client() c: PortalActor): Promise<ProductView[]> {
    return this.catalog.storefront(c.organizationId, c.portalAccountId);
  }

  @Get('files/:id')
  async file(
    @Client() c: PortalActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query('download') download: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const f = await this.catalog.clientFile(c.organizationId, c.portalAccountId, id);
    sendStoredFile(
      res,
      {
        body: f.object.body,
        contentLength: f.object.contentLength,
        fileName: f.fileName,
        mimeType: f.mimeType,
      },
      { download: download === '1' },
    );
  }

  /** "How to install" as a .txt file, with the client's licence key filled in when they have one. */
  @Get('products/:id/install-guide')
  async installGuide(
    @Client() c: PortalActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const key = await this.licences.keyFor(c, id);
    const g = await this.catalog.installGuide(c.organizationId, c.portalAccountId, id, key);
    sendTextFile(res, g.fileName, g.text);
  }

  @Get('wallets')
  wallets(@Client() c: PortalActor): Promise<WalletView[]> {
    return this.checkout.wallets(c.organizationId, true);
  }

  @Get('ib')
  ib(@Client() c: PortalActor): Promise<IbSettings> {
    return this.settings.ib(c.organizationId);
  }

  @Get('orders')
  orders(@Client() c: PortalActor): Promise<OrderView[]> {
    return this.checkout.myOrders(c);
  }

  @Get('orders/:id')
  order(
    @Client() c: PortalActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<OrderView> {
    return this.checkout.myOrder(c, id);
  }

  @Post('orders')
  @ApiZodBody(orderCreateSchema)
  createOrder(
    @Client() c: PortalActor,
    @ZodBody(orderCreateSchema) body: z.output<typeof orderCreateSchema>,
  ): Promise<OrderView> {
    return this.checkout.createOrder(c, body);
  }

  @Post('orders/:id/cancel')
  @HttpCode(204)
  async cancel(
    @Client() c: PortalActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.checkout.cancelOrder(c, id);
  }

  /** "I have paid": transaction id and/or a receipt picture (multipart). */
  @Throttle({ default: { limit: 20, ttl: 15 * 60_000 } })
  @Post('orders/:id/payments')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('receipt', { limits: { fileSize: MAX_RECEIPT_BYTES, files: 1 } }),
  )
  pay(
    @Client() c: PortalActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() receipt: UploadedStoreFile | undefined,
    @Body(new ZodPipe(paymentSubmitFieldsSchema))
    fields: z.output<typeof paymentSubmitFieldsSchema>,
  ): Promise<OrderView> {
    return this.checkout.submitPayment(c, id, fields, receipt);
  }

  @Get('payments/:id/receipt')
  async receipt(
    @Client() c: PortalActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ): Promise<void> {
    sendStoredFile(res, await this.checkout.clientReceipt(c, id));
  }

  @Get('licences')
  licenceList(@Client() c: PortalActor): Promise<LicenceView[]> {
    return this.licences.mine(c);
  }

  @Get('accounts')
  accountList(@Client() c: PortalActor): Promise<TradingAccountView[]> {
    return this.accounts.mine(c);
  }

  @Throttle({ default: { limit: 10, ttl: 15 * 60_000 } })
  @Post('accounts')
  @ApiZodBody(tradingAccountInputSchema)
  addAccount(
    @Client() c: PortalActor,
    @ZodBody(tradingAccountInputSchema) body: z.output<typeof tradingAccountInputSchema>,
  ): Promise<TradingAccountView> {
    return this.accounts.add(c, body);
  }

  @Patch('accounts/:id')
  @ApiZodBody(tradingAccountUpdateSchema)
  updateAccount(
    @Client() c: PortalActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(tradingAccountUpdateSchema) body: z.output<typeof tradingAccountUpdateSchema>,
  ): Promise<TradingAccountView> {
    return this.accounts.update(c, id, body);
  }

  @Delete('accounts/:id')
  @HttpCode(204)
  async removeAccount(
    @Client() c: PortalActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.accounts.remove(c, id);
  }

  @Get('live')
  live(@Client() c: PortalActor): Promise<LiveFeedView[]> {
    return this.feeds.forClients(c.organizationId);
  }

  /**
   * The latest picture of one live MT5 screen (a JPEG, refreshed about twice a second on the MT5
   * server). Fetched from that screen's container on the private network, so only signed-in
   * clients ever see it.
   */
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @Get('live/:id/frame')
  async liveFrame(
    @Client() c: PortalActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const slot = await this.feeds.clientScreenSlot(c.organizationId, id);
    let r: globalThis.Response;
    try {
      r = await fetch(`http://${SCREEN_HOST_PREFIX}${String(slot)}:8081/frame.jpg`, {
        signal: AbortSignal.timeout(4000),
      });
    } catch {
      throw new Problem('internal', 503, 'The live screen is not reachable right now.');
    }
    if (!r.ok) throw new Problem('internal', 503, 'The live screen is not reachable right now.');
    const bytes = Buffer.from(await r.arrayBuffer());
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(bytes);
  }
}

/**
 * Machine endpoints, no user session: the EAs' licence check, the MT5 server agent and the live
 * feed EA. Each authenticates its own way and is rate-limited.
 */
@ApiTags('ea')
@Public()
@RequiresModule('ea_store')
@Controller()
export class EaMachineController {
  constructor(
    private readonly agents: AgentService,
    private readonly feeds: LiveFeedService,
    private readonly prisma: PrismaService,
  ) {}

  /** Called by our EAs on start and every few hours (docs/integrations/licence-check.md). */
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('licences/check')
  @HttpCode(200)
  @ApiZodBody(licenceCheckSchema)
  check(
    @ZodBody(licenceCheckSchema) body: z.output<typeof licenceCheckSchema>,
  ): Promise<LicenceCheck> {
    return checkLicence(this.prisma.db, body);
  }

  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Get('agent/jobs')
  async jobs(@Headers('authorization') auth: string | undefined): Promise<AgentJob[]> {
    return this.agents.jobs(await this.agents.authenticate(auth));
  }

  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @Post('agent/accounts/:id/status')
  @HttpCode(204)
  @ApiZodBody(agentStatusSchema)
  async status(
    @Headers('authorization') auth: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(agentStatusSchema) body: z.output<typeof agentStatusSchema>,
  ): Promise<void> {
    await this.agents.report(await this.agents.authenticate(auth), id, body);
  }

  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Post('agent/heartbeat')
  @HttpCode(204)
  @ApiZodBody(heartbeatSchema)
  async heartbeat(
    @Headers('authorization') auth: string | undefined,
    @ZodBody(heartbeatSchema) body: z.output<typeof heartbeatSchema>,
  ): Promise<void> {
    await this.agents.heartbeat(await this.agents.authenticate(auth), body.running);
  }

  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Get('agent/files/:id')
  async agentFile(
    @Headers('authorization') auth: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const agent = await this.agents.authenticate(auth);
    const f = await this.agents.file(agent, id);
    const object = await this.agents.open(f.storageKey);
    sendStoredFile(
      res,
      {
        body: object.body,
        contentLength: object.contentLength,
        fileName: f.fileName,
        mimeType: f.mimeType,
      },
      { download: true },
    );
  }

  /** The live MT5 screens the agent must run (with their accounts). */
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Get('agent/screens')
  async screens(@Headers('authorization') auth: string | undefined): Promise<AgentScreen[]> {
    return this.feeds.agentScreens(await this.agents.authenticate(auth));
  }

  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @Post('agent/screens/:id/status')
  @HttpCode(204)
  @ApiZodBody(screenStatusSchema)
  async screenStatus(
    @Headers('authorization') auth: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(screenStatusSchema) body: z.output<typeof screenStatusSchema>,
  ): Promise<void> {
    await this.feeds.agentScreenStatus(await this.agents.authenticate(auth), id, body.status);
  }

  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Post('live-feed/push')
  @HttpCode(204)
  @ApiZodBody(liveSnapshotSchema)
  async push(
    @Headers('authorization') auth: string | undefined,
    @ZodBody(liveSnapshotSchema) body: z.output<typeof liveSnapshotSchema>,
  ): Promise<void> {
    await this.feeds.push(auth, body);
  }
}
