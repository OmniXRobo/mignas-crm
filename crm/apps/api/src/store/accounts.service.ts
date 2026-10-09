import { Injectable } from '@nestjs/common';
import { Prisma, type TradingAccount } from '@flydesk/db';
import type {
  IbStatus,
  SetupStatus,
  StaffTradingAccountView,
  TradingAccountView,
} from '@flydesk/shared';
import { grantLicence } from '@flydesk/store';
import { AuditService } from '../audit/audit.service.js';
import type { PortalActor, StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ClientScope } from './client-scope.js';
import { clientRef } from './views.js';

/** How long the EA is free on an account opened and funded through our IB link. */
const IB_FREE_PERIOD = 'monthly';

export const MT5_PASSWORD_CONTEXT = 'trading_account.password';

type Tx = Prisma.TransactionClient;
type Row = TradingAccount & { product?: { id: string; name: string } | null };

/** Setups the agent still has work on, or that are live. */
const ACTIVE_SETUP: SetupStatus[] = ['queued', 'installing', 'running'];

export function accountView(
  a: Row,
  product: { id: string; name: string } | null,
): TradingAccountView {
  return {
    id: a.id,
    broker: a.broker,
    server: a.server,
    login: a.login,
    ibStatus: a.ibStatus as IbStatus,
    ibNote: a.ibNote,
    product,
    setupStatus: a.setupStatus as SetupStatus,
    setupNote: a.setupNote,
    lastHeartbeatAt: a.lastHeartbeatAt?.toISOString() ?? null,
    createdAt: a.createdAt.toISOString(),
  };
}

/**
 * Clients' real MT5 accounts (ADR 0031, item 5): the client links an account and picks an EA; our
 * agent on the MT5 server installs and runs it. An account opened through our IB link gets the
 * EA free, for that account only, once staff confirm it with the broker.
 */
@Injectable()
export class AccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly scope: ClientScope,
  ) {}

  private async products(
    ids: (string | null)[],
  ): Promise<Map<string, { id: string; name: string }>> {
    const want = [...new Set(ids.filter((x): x is string => !!x))];
    if (!want.length) return new Map();
    const rows = await this.prisma.db.product.findMany({
      where: { id: { in: want } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((p) => [p.id, p]));
  }

  // ───────────── Entitlement ─────────────

  /**
   * The licence that lets this account run `productId`: an IB licence for this account, or the
   * client's active licence for the EA that is not tied to another account.
   */
  private async entitlement(
    tx: Tx,
    a: { id: string; portalAccountId: string; login: string },
    productId: string,
  ): Promise<string | null> {
    const now = new Date();
    const l = await tx.licence.findFirst({
      where: {
        portalAccountId: a.portalAccountId,
        productId,
        status: 'active',
        AND: [
          { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
          {
            OR: [
              { source: 'ib', tradingAccountId: a.id },
              { source: { not: 'ib' }, OR: [{ accountLogin: null }, { accountLogin: a.login }] },
            ],
          },
        ],
      },
      orderBy: [{ source: 'asc' }, { createdAt: 'desc' }],
    });
    return l?.id ?? null;
  }

  /** Queues the EA when the account may run it; otherwise says what is missing. */
  private async reconcile(tx: Tx, accountId: string): Promise<void> {
    const a = await tx.tradingAccount.findUniqueOrThrow({ where: { id: accountId } });
    if (a.deletedAt) return;
    if (!a.productId) {
      if (ACTIVE_SETUP.includes(a.setupStatus as SetupStatus))
        await tx.tradingAccount.update({
          where: { id: a.id },
          data: { setupStatus: 'stopping', setupNote: null, licenceId: null },
        });
      return;
    }
    const product = await tx.product.findUnique({ where: { id: a.productId } });
    if (product?.ibFree && a.ibStatus === 'verified') {
      // One free period per account: once it has run out the client buys a plan, so an expired IB
      // licence is not granted again. A revoked one (IB link rejected, later confirmed) is.
      const has = await tx.licence.findFirst({
        where: {
          tradingAccountId: a.id,
          productId: a.productId,
          source: 'ib',
          status: { in: ['active', 'expired'] },
        },
      });
      if (!has)
        await grantLicence(tx, this.crypto.keyring, {
          organizationId: a.organizationId,
          portalAccountId: a.portalAccountId,
          productId: a.productId,
          period: IB_FREE_PERIOD,
          source: 'ib',
          accountLogin: a.login,
          tradingAccountId: a.id,
        });
    }
    const licenceId = await this.entitlement(tx, a, a.productId);
    if (!licenceId) {
      const note =
        a.ibStatus === 'pending' && product?.ibFree
          ? 'Waiting for us to confirm the account was opened through our IB link.'
          : 'Waiting for an active licence for this EA.';
      await tx.tradingAccount.update({
        where: { id: a.id },
        data: {
          setupStatus: ACTIVE_SETUP.includes(a.setupStatus as SetupStatus) ? 'stopping' : 'none',
          setupNote: note,
          licenceId: null,
        },
      });
      return;
    }
    // Tie a purchased licence to this account now, so it cannot run on a second one too.
    await tx.licence.updateMany({
      where: { id: licenceId, accountLogin: null },
      data: { accountLogin: a.login },
    });
    const restart =
      a.licenceId !== licenceId || !ACTIVE_SETUP.includes(a.setupStatus as SetupStatus);
    if (restart)
      await tx.tradingAccount.update({
        where: { id: a.id },
        data: { setupStatus: 'queued', setupNote: 'Setting up on our server.', licenceId },
      });
  }

  // ───────────── Clients ─────────────

  async mine(client: PortalActor): Promise<TradingAccountView[]> {
    const waiting = await this.prisma.db.tradingAccount.findMany({
      where: {
        portalAccountId: client.portalAccountId,
        deletedAt: null,
        productId: { not: null },
        setupStatus: 'none',
      },
      select: { id: true },
    });
    for (const w of waiting) await this.prisma.db.$transaction((tx) => this.reconcile(tx, w.id));
    const rows = await this.prisma.db.tradingAccount.findMany({
      where: { portalAccountId: client.portalAccountId, deletedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    const products = await this.products(rows.map((r) => r.productId));
    return rows.map((r) =>
      accountView(r, r.productId ? (products.get(r.productId) ?? null) : null),
    );
  }

  async add(
    client: PortalActor,
    input: {
      broker: string;
      server: string;
      login: string;
      password: string;
      productId: string | null;
      viaIb: boolean;
    },
  ): Promise<TradingAccountView> {
    if (input.productId) await this.assertProduct(client.organizationId, input.productId);
    try {
      const id = await this.prisma.db.$transaction(async (tx) => {
        const a = await tx.tradingAccount.create({
          data: {
            organizationId: client.organizationId,
            portalAccountId: client.portalAccountId,
            broker: input.broker,
            server: input.server,
            login: input.login,
            passwordEnc: this.crypto.encrypt(input.password, MT5_PASSWORD_CONTEXT),
            ibStatus: input.viaIb ? 'pending' : 'not_ib',
            productId: input.productId,
          },
        });
        await this.reconcile(tx, a.id);
        await this.audit.recordIn(tx, {
          organizationId: client.organizationId,
          action: 'store.trading_account_added',
          actorType: 'client',
          actorId: client.portalAccountId,
          entityType: 'trading_account',
          entityId: a.id,
          diff: {
            broker: input.broker,
            server: input.server,
            login: input.login,
            viaIb: input.viaIb,
            productId: input.productId,
          },
        });
        return a.id;
      });
      return await this.one(client, id);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
        throw Problem.conflict('This MT5 account is already linked.');
      throw e;
    }
  }

  async update(
    client: PortalActor,
    id: string,
    input: {
      productId?: string | null | undefined;
      password?: string | undefined;
      running?: boolean | undefined;
    },
  ): Promise<TradingAccountView> {
    const a = await this.prisma.db.tradingAccount.findFirst({
      where: { id, portalAccountId: client.portalAccountId, deletedAt: null },
    });
    if (!a) throw Problem.notFound();
    if (input.productId) await this.assertProduct(client.organizationId, input.productId);
    await this.prisma.db.$transaction(async (tx) => {
      const data: Prisma.TradingAccountUpdateInput = {};
      if (input.productId !== undefined) data.productId = input.productId;
      if (input.password) {
        data.passwordEnc = this.crypto.encrypt(input.password, MT5_PASSWORD_CONTEXT);
        // A new password means the terminal must log in again.
        if (ACTIVE_SETUP.includes(a.setupStatus as SetupStatus)) data.setupStatus = 'queued';
      }
      if (input.running === false) {
        data.setupStatus = ACTIVE_SETUP.includes(a.setupStatus as SetupStatus)
          ? 'stopping'
          : 'stopped';
        data.setupNote = 'Stopped by you.';
      }
      await tx.tradingAccount.update({ where: { id }, data });
      if (input.running !== false) await this.reconcile(tx, id);
      await this.audit.recordIn(tx, {
        organizationId: client.organizationId,
        action: 'store.trading_account_updated',
        actorType: 'client',
        actorId: client.portalAccountId,
        entityType: 'trading_account',
        entityId: id,
        diff: {
          ...(input.productId !== undefined ? { productId: input.productId } : {}),
          ...(input.password ? { password: 'changed' } : {}),
          ...(input.running !== undefined ? { running: input.running } : {}),
        },
      });
    });
    return this.one(client, id);
  }

  async remove(client: PortalActor, id: string): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      const a = await tx.tradingAccount.findFirst({
        where: { id, portalAccountId: client.portalAccountId, deletedAt: null },
      });
      if (!a) throw Problem.notFound();
      const live = ACTIVE_SETUP.includes(a.setupStatus as SetupStatus);
      await tx.tradingAccount.update({
        where: { id },
        // The agent still stops a running EA; the login moves aside so it can be linked again.
        data: {
          deletedAt: new Date(),
          login: `${a.login}#removed-${a.id}`,
          setupStatus: live ? 'stopping' : 'stopped',
        },
      });
      await this.audit.recordIn(tx, {
        organizationId: client.organizationId,
        action: 'store.trading_account_removed',
        actorType: 'client',
        actorId: client.portalAccountId,
        entityType: 'trading_account',
        entityId: id,
        diff: { login: a.login, server: a.server },
      });
    });
  }

  private async one(client: PortalActor, id: string): Promise<TradingAccountView> {
    const a = await this.prisma.db.tradingAccount.findFirstOrThrow({
      where: { id, portalAccountId: client.portalAccountId },
    });
    const products = await this.products([a.productId]);
    return accountView(a, a.productId ? (products.get(a.productId) ?? null) : null);
  }

  private async assertProduct(organizationId: string, productId: string): Promise<void> {
    const p = await this.prisma.db.product.findFirst({
      where: { id: productId, organizationId, status: 'active', deletedAt: null },
    });
    if (!p)
      throw Problem.validation([{ path: 'productId', message: 'Choose an EA from the list.' }]);
  }

  /** Licences change (paid, revoked, expired): re-check every account of that client. */
  async reconcileClient(portalAccountId: string): Promise<void> {
    const rows = await this.prisma.db.tradingAccount.findMany({
      where: { portalAccountId, deletedAt: null },
      select: { id: true },
    });
    for (const r of rows) await this.prisma.db.$transaction((tx) => this.reconcile(tx, r.id));
  }

  /** Accounts waiting for a licence: a payment the chain checker confirmed may have arrived. */
  async reconcileWaiting(organizationId: string): Promise<void> {
    const rows = await this.prisma.db.tradingAccount.findMany({
      where: { organizationId, deletedAt: null, productId: { not: null }, setupStatus: 'none' },
      select: { id: true },
      take: 200,
    });
    for (const r of rows) await this.prisma.db.$transaction((tx) => this.reconcile(tx, r.id));
  }

  // ───────────── Staff ─────────────

  async list(actor: StaffActor, ib: IbStatus | 'all'): Promise<StaffTradingAccountView[]> {
    const clients = await this.scope.where(actor, 'trading_account.read');
    const rows = await this.prisma.db.tradingAccount.findMany({
      where: {
        organizationId: actor.organizationId,
        deletedAt: null,
        portalAccount: clients,
        ...(ib === 'all' ? {} : { ibStatus: ib }),
      },
      include: { portalAccount: true },
      orderBy: { createdAt: ib === 'pending' ? 'asc' : 'desc' },
      take: 300,
    });
    const products = await this.products(rows.map((r) => r.productId));
    return rows.map((r) => ({
      ...accountView(r, r.productId ? (products.get(r.productId) ?? null) : null),
      client: clientRef(r.portalAccount),
    }));
  }

  /** Staff confirm (or not) with the broker that the account was opened through our IB link. */
  async decideIb(
    actor: StaffActor,
    id: string,
    input: { verified: boolean; note: string | null },
  ): Promise<void> {
    const a = await this.prisma.db.tradingAccount.findFirst({
      where: { id, organizationId: actor.organizationId, deletedAt: null },
    });
    if (!a) throw Problem.notFound();
    await this.scope.assert(actor, 'trading_account.manage', a.portalAccountId);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.tradingAccount.update({
        where: { id },
        data: {
          ibStatus: input.verified ? 'verified' : 'rejected',
          ibNote: input.note,
          ibCheckedAt: new Date(),
          ibCheckedById: actor.userId,
        },
      });
      if (!input.verified)
        // Free IB licences for this account end with the IB status.
        await tx.licence.updateMany({
          where: { tradingAccountId: id, source: 'ib', status: 'active' },
          data: {
            status: 'revoked',
            revokedAt: new Date(),
            revokedById: actor.userId,
            revokeReason: 'Not opened through our IB link.',
          },
        });
      await this.reconcile(tx, id);
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'store.ib_decided',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'trading_account',
        entityId: id,
        diff: { verified: input.verified, note: input.note },
      });
    });
  }
}
