import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import {
  type ClientRef,
  ibDecisionSchema,
  type IbSettings,
  ibSettingsSchema,
  ibStatusSchema,
  licenceIssueSchema,
  licenceRevokeSchema,
  paymentDecisionSchema,
  productFileKindSchema,
  type ProductFileView,
  productInputSchema,
  type StaffLicenceView,
  type StaffPaymentView,
  type StaffProductView,
  type StaffTradingAccountView,
  walletInputSchema,
  type WalletView,
} from '@flydesk/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { Can, RequiresModule, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { sendStoredFile, sendTextFile } from '../common/send-file.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { seesFounders } from '../users/founder-privacy.js';
import { AccountsService } from './accounts.service.js';
import { type AgentView, AgentService } from './agent.service.js';
import { CatalogService, MAX_STORE_FILE_BYTES, type UploadedStoreFile } from './catalog.service.js';
import { CheckoutService } from './checkout.service.js';
import { ClientScope } from './client-scope.js';
import { LicencesService } from './licences.service.js';
import { LiveFeedService, mt5AccountSchema, type StaffLiveFeedView } from './live-feed.service.js';
import { AppSettingsService } from './settings.service.js';
import { clientRef } from './views.js';

const productUpdateSchema = z.object({
  version: z.number().int().positive(),
  product: productInputSchema,
});
const fileFieldsSchema = z.object({ kind: productFileKindSchema });
const nameSchema = z.object({ name: z.string().trim().min(2).max(60) });
const feedUpdateSchema = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  /** The EA running on that account, shown to clients; empty clears it. */
  eaName: z.string().trim().max(80).nullable().optional(),
  enabled: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(1000).optional(),
});
const queueSchema = z.object({
  queue: z.enum(['review', 'checking', 'confirmed', 'rejected', 'all']).default('review'),
});
const licenceQuerySchema = z.object({
  status: z.enum(['active', 'expired', 'revoked', 'all']).default('active'),
  search: z.string().max(100).default(''),
});
const accountQuerySchema = z.object({
  ib: z.union([ibStatusSchema, z.literal('all')]).default('all'),
});
const clientSearchSchema = z.object({ search: z.string().trim().max(100).default('') });

/** Staff side of the EA store (ADR 0031). Row scope is applied in the services. */
@ApiTags('store')
@RequiresModule('ea_store')
@Controller('store')
export class StoreController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly checkout: CheckoutService,
    private readonly licences: LicencesService,
    private readonly accounts: AccountsService,
    private readonly agents: AgentService,
    private readonly feeds: LiveFeedService,
    private readonly settings: AppSettingsService,
    private readonly scope: ClientScope,
    private readonly prisma: PrismaService,
  ) {}

  // ───────────── Catalogue ─────────────

  @Can('product.read')
  @Get('products')
  products(@Staff() actor: StaffActor): Promise<StaffProductView[]> {
    return this.catalog.list(actor);
  }

  @Can('product.manage')
  @Post('products')
  @ApiZodBody(productInputSchema)
  createProduct(
    @Staff() actor: StaffActor,
    @ZodBody(productInputSchema) body: z.output<typeof productInputSchema>,
  ): Promise<{ id: string }> {
    return this.catalog.create(actor, body);
  }

  @Can('product.manage')
  @Put('products/:id')
  @ApiZodBody(productUpdateSchema)
  updateProduct(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(productUpdateSchema) body: z.output<typeof productUpdateSchema>,
  ): Promise<{ version: number }> {
    return this.catalog.update(actor, id, body.version, body.product);
  }

  /** Performance sheet (PDF), preset (.set), the EA (.ex5) or a picture. */
  @Can('product.manage')
  @Post('products/:id/files')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_STORE_FILE_BYTES, files: 1 } }),
  )
  addFile(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() file: UploadedStoreFile | undefined,
    @Body(new ZodPipe(fileFieldsSchema)) fields: z.output<typeof fileFieldsSchema>,
  ): Promise<ProductFileView> {
    if (!file?.size) throw Problem.validation([{ path: 'file', message: 'Choose a file.' }]);
    return this.catalog.addFile(actor, id, fields.kind, file);
  }

  @Can('product.manage')
  @Delete('files/:id')
  @HttpCode(204)
  async removeFile(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.catalog.removeFile(actor, id);
  }

  @Can('product.read')
  @Get('files/:id')
  async file(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query('download') download: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const f = await this.catalog.staffFile(actor, id);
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

  @Can('product.read')
  @Get('products/:id/install-guide')
  async installGuide(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const g = await this.catalog.installGuide(actor.organizationId, null, id, null);
    sendTextFile(res, g.fileName, g.text);
  }

  // ───────────── Wallets and IB link ─────────────

  @Can('payment.read')
  @Get('wallets')
  wallets(@Staff() actor: StaffActor): Promise<WalletView[]> {
    return this.checkout.wallets(actor.organizationId, false);
  }

  @Can('product.manage')
  @Post('wallets')
  @ApiZodBody(walletInputSchema)
  addWallet(
    @Staff() actor: StaffActor,
    @ZodBody(walletInputSchema) body: z.output<typeof walletInputSchema>,
  ): Promise<WalletView> {
    return this.checkout.saveWallet(actor, null, body);
  }

  @Can('product.manage')
  @Put('wallets/:id')
  @ApiZodBody(walletInputSchema)
  updateWallet(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(walletInputSchema) body: z.output<typeof walletInputSchema>,
  ): Promise<WalletView> {
    return this.checkout.saveWallet(actor, id, body);
  }

  @Can('product.read')
  @Get('ib')
  ib(@Staff() actor: StaffActor): Promise<IbSettings> {
    return this.settings.ib(actor.organizationId);
  }

  @Can('product.manage')
  @Put('ib')
  @HttpCode(204)
  @ApiZodBody(ibSettingsSchema)
  async setIb(
    @Staff() actor: StaffActor,
    @ZodBody(ibSettingsSchema) body: z.output<typeof ibSettingsSchema>,
  ): Promise<void> {
    await this.settings.set(actor, 'store.ib', body);
  }

  // ───────────── Payments ─────────────

  @Can('payment.read')
  @Get('payments')
  payments(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(queueSchema)) q: z.output<typeof queueSchema>,
  ): Promise<StaffPaymentView[]> {
    return this.checkout.payments(actor, q.queue);
  }

  @Can('payment.read')
  @Get('payments/:id/receipt')
  async receipt(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Res() res: Response,
  ): Promise<void> {
    sendStoredFile(res, await this.checkout.staffReceipt(actor, id));
  }

  @Can('payment.verify')
  @Post('payments/:id/decision')
  @HttpCode(204)
  @ApiZodBody(paymentDecisionSchema)
  async decide(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(paymentDecisionSchema) body: z.output<typeof paymentDecisionSchema>,
  ): Promise<void> {
    await this.checkout.decide(actor, id, body);
  }

  // ───────────── Licences ─────────────

  @Can('license.read')
  @Get('licences')
  licenceList(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(licenceQuerySchema)) q: z.output<typeof licenceQuerySchema>,
  ): Promise<StaffLicenceView[]> {
    return this.licences.list(actor, q.status, q.search);
  }

  @Can('license.issue')
  @Post('licences')
  @ApiZodBody(licenceIssueSchema)
  async issue(
    @Staff() actor: StaffActor,
    @ZodBody(licenceIssueSchema) body: z.output<typeof licenceIssueSchema>,
  ): Promise<{ id: string }> {
    const r = await this.licences.issue(actor, body);
    await this.accounts.reconcileClient(body.portalAccountId);
    return r;
  }

  @Can('license.revoke')
  @Post('licences/:id/revoke')
  @HttpCode(204)
  @ApiZodBody(licenceRevokeSchema)
  async revoke(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(licenceRevokeSchema) body: z.output<typeof licenceRevokeSchema>,
  ): Promise<void> {
    await this.licences.revoke(actor, id, body.reason);
  }

  @Can('license.issue')
  @Post('licences/:id/release')
  @HttpCode(204)
  async release(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.licences.release(actor, id);
  }

  /** Clients to pick from when giving a licence by hand. */
  @Can('license.issue')
  @Get('clients')
  async clients(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(clientSearchSchema)) q: z.output<typeof clientSearchSchema>,
  ): Promise<ClientRef[]> {
    const where = await this.scope.where(actor, 'license.issue');
    const rows = await this.prisma.db.portalAccount.findMany({
      where: {
        AND: [
          where,
          q.search
            ? {
                OR: [
                  { email: { contains: q.search, mode: 'insensitive' } },
                  { displayName: { contains: q.search, mode: 'insensitive' } },
                  { phoneE164: { contains: q.search } },
                ],
              }
            : {},
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
    return rows.map(clientRef);
  }

  // ───────────── MT5 accounts ─────────────

  @Can('trading_account.read')
  @Get('accounts')
  accountList(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(accountQuerySchema)) q: z.output<typeof accountQuerySchema>,
  ): Promise<StaffTradingAccountView[]> {
    return this.accounts.list(actor, q.ib);
  }

  @Can('trading_account.manage')
  @Post('accounts/:id/ib')
  @HttpCode(204)
  @ApiZodBody(ibDecisionSchema)
  async decideIb(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(ibDecisionSchema) body: z.output<typeof ibDecisionSchema>,
  ): Promise<void> {
    await this.accounts.decideIb(actor, id, body);
  }

  // ───────────── MT5 server agents and live feeds ─────────────

  @Can('integration.manage')
  @Get('agents')
  agentList(@Staff() actor: StaffActor): Promise<AgentView[]> {
    return this.agents.list(actor);
  }

  /** The token is shown once; only its hash is kept. */
  @Can('integration.manage')
  @Post('agents')
  @ApiZodBody(nameSchema)
  createAgent(
    @Staff() actor: StaffActor,
    @ZodBody(nameSchema) body: z.output<typeof nameSchema>,
  ): Promise<{ id: string; token: string }> {
    return this.agents.create(actor, body.name);
  }

  @Can('integration.manage')
  @Post('agents/:id/revoke')
  @HttpCode(204)
  async revokeAgent(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.agents.revoke(actor, id);
  }

  @Can('product.manage')
  @Get('live-feeds')
  feedList(@Staff() actor: StaffActor): Promise<StaffLiveFeedView[]> {
    return this.feeds.list(actor);
  }

  @Can('product.manage')
  @Post('live-feeds')
  @ApiZodBody(nameSchema)
  createFeed(
    @Staff() actor: StaffActor,
    @ZodBody(nameSchema) body: z.output<typeof nameSchema>,
  ): Promise<{ id: string; token: string }> {
    return this.feeds.create(actor, body.name);
  }

  @Can('product.manage')
  @Patch('live-feeds/:id')
  @HttpCode(204)
  @ApiZodBody(feedUpdateSchema)
  async updateFeed(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(feedUpdateSchema) body: z.output<typeof feedUpdateSchema>,
  ): Promise<void> {
    await this.feeds.update(actor, id, body);
  }

  @Can('product.manage')
  @Delete('live-feeds/:id')
  @HttpCode(204)
  async removeFeed(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.feeds.remove(actor, id);
  }

  /** Sets or replaces the MT5 account behind a feed's live screen (Founder only). */
  @Can('integration.manage')
  @Put('live-feeds/:id/mt5')
  @HttpCode(204)
  @ApiZodBody(mt5AccountSchema)
  async setFeedMt5(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(mt5AccountSchema) body: z.output<typeof mt5AccountSchema>,
  ): Promise<void> {
    await this.feeds.setMt5(actor, id, body);
  }

  /** Removes the MT5 account from a feed; its screen stops (Founder only). */
  @Can('integration.manage')
  @Delete('live-feeds/:id/mt5')
  @HttpCode(204)
  async clearFeedMt5(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.feeds.clearMt5(actor, id);
  }

  /**
   * Gate for the web server in front of the MT5 screens' remote view (/mt5-screen/...): 204 for
   * a signed-in Founder, 401/403 otherwise.
   */
  @Can('integration.manage')
  @Get('screens/admin-auth')
  @HttpCode(204)
  screenAdminAuth(@Staff() actor: StaffActor): void {
    if (!seesFounders(actor)) throw Problem.forbidden();
  }
}
