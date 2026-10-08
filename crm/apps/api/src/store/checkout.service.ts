import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@flydesk/db';
import type {
  OrderView,
  PlanPeriod,
  StaffPaymentView,
  WalletInput,
  WalletView,
  CryptoNetwork,
} from '@flydesk/shared';
import {
  addressValid,
  type ChainConfig,
  checkPayment,
  normalizeTxHash,
  settlePayment,
} from '@flydesk/store';
import { uuidv7 } from 'uuidv7';
import { AuditService } from '../audit/audit.service.js';
import type { PortalActor, StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { ENV, type Env } from '../config/env.js';
import { MediaService } from '../media/media.service.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { UploadedStoreFile } from './catalog.service.js';
import { ClientScope } from './client-scope.js';
import { clientRef, orderView, paymentView } from './views.js';

export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

const RECEIPT_TYPES: Record<string, string> = {
  'image/jpeg': 'image/jpeg',
  'image/png': 'image/png',
  'image/webp': 'image/webp',
  'application/pdf': 'application/pdf',
};

export type PaymentQueue = 'review' | 'checking' | 'confirmed' | 'rejected' | 'all';

const priceFor = (
  p: { priceMonthly: number | null; priceYearly: number | null; priceLifetime: number | null },
  period: PlanPeriod,
): number | null =>
  period === 'monthly' ? p.priceMonthly : period === 'yearly' ? p.priceYearly : p.priceLifetime;

/**
 * Crypto checkout (ADR 0031): the client picks a plan, pays a listed wallet, and gives the
 * transaction id (and/or a receipt). The chain check confirms most payments in seconds; the rest
 * wait for staff with the reason shown.
 */
@Injectable()
export class CheckoutService {
  private readonly logger = new Logger('CheckoutService');
  private readonly chain: ChainConfig;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly media: MediaService,
    private readonly crypto: FieldCrypto,
    private readonly scope: ClientScope,
    @Inject(ENV) env: Env,
  ) {
    this.chain = {
      tronApiUrl: env.TRON_API_URL,
      tronApiKey: env.TRON_API_KEY,
      bscRpcUrl: env.BSC_RPC_URL,
      ethRpcUrl: env.ETH_RPC_URL,
    };
  }

  // ───────────── Wallets ─────────────

  private walletView(w: {
    id: string;
    network: string;
    asset: string;
    address: string;
    label: string | null;
    enabled: boolean;
    sortOrder: number;
  }): WalletView {
    return { ...w, network: w.network as CryptoNetwork };
  }

  async wallets(organizationId: string, enabledOnly: boolean): Promise<WalletView[]> {
    const rows = await this.prisma.db.cryptoWallet.findMany({
      where: { organizationId, ...(enabledOnly ? { enabled: true } : {}) },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((w) => this.walletView(w));
  }

  async saveWallet(actor: StaffActor, id: string | null, input: WalletInput): Promise<WalletView> {
    if (!addressValid(input.network, input.address))
      throw Problem.validation([
        {
          path: 'address',
          message:
            input.network === 'TRC20'
              ? 'This is not a valid Tron address (it starts with T).'
              : 'This is not a valid address for this network (it starts with 0x).',
        },
      ]);
    return this.prisma.db.$transaction(async (tx) => {
      let row;
      if (id) {
        const old = await tx.cryptoWallet.findFirst({
          where: { id, organizationId: actor.organizationId },
        });
        if (!old) throw Problem.notFound();
        row = await tx.cryptoWallet.update({
          where: { id },
          data: { ...input, updatedBy: actor.userId },
        });
      } else {
        row = await tx.cryptoWallet.create({
          data: { organizationId: actor.organizationId, ...input, updatedBy: actor.userId },
        });
      }
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: id ? 'store.wallet_updated' : 'store.wallet_added',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'crypto_wallet',
        entityId: row.id,
        diff: { ...input },
      });
      return this.walletView(row);
    });
  }

  // ───────────── Client orders ─────────────

  private readonly orderInclude = { product: true, payments: true } as const;

  async myOrders(client: PortalActor): Promise<OrderView[]> {
    const rows = await this.prisma.db.order.findMany({
      where: { portalAccountId: client.portalAccountId },
      include: this.orderInclude,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map(orderView);
  }

  async myOrder(client: PortalActor, id: string): Promise<OrderView> {
    const o = await this.prisma.db.order.findFirst({
      where: { id, portalAccountId: client.portalAccountId },
      include: this.orderInclude,
    });
    if (!o) throw Problem.notFound();
    return orderView(o);
  }

  /** An unpaid order for the same plan is reused, so going back and forth never piles up orders. */
  async createOrder(
    client: PortalActor,
    input: { productId: string; period: PlanPeriod },
  ): Promise<OrderView> {
    const product = await this.prisma.db.product.findFirst({
      where: {
        id: input.productId,
        organizationId: client.organizationId,
        status: 'active',
        deletedAt: null,
      },
    });
    if (!product) throw Problem.notFound();
    const amount = priceFor(product, input.period);
    if (amount === null)
      throw Problem.validation([
        { path: 'period', message: 'This plan is not offered for this EA.' },
      ]);
    const lifetime = await this.prisma.db.licence.findFirst({
      where: {
        portalAccountId: client.portalAccountId,
        productId: product.id,
        status: 'active',
        expiresAt: null,
        legacy: false,
      },
    });
    if (lifetime) throw Problem.conflict('You already have a lifetime licence for this EA.');

    const open = await this.prisma.db.order.findFirst({
      where: {
        portalAccountId: client.portalAccountId,
        productId: product.id,
        period: input.period,
        status: 'awaiting_payment',
        amountMinor: amount,
        payments: { none: {} },
      },
      include: this.orderInclude,
      orderBy: { createdAt: 'desc' },
    });
    if (open) return orderView(open);

    return this.prisma.db.$transaction(async (tx) => {
      const o = await tx.order.create({
        data: {
          organizationId: client.organizationId,
          portalAccountId: client.portalAccountId,
          productId: product.id,
          period: input.period,
          amountMinor: amount,
          currency: product.currency,
        },
        include: this.orderInclude,
      });
      await this.audit.recordIn(tx, {
        organizationId: client.organizationId,
        action: 'store.order_created',
        actorType: 'client',
        actorId: client.portalAccountId,
        entityType: 'order',
        entityId: o.id,
        diff: { productId: product.id, period: input.period, amountMinor: amount },
      });
      return orderView(o);
    });
  }

  async cancelOrder(client: PortalActor, id: string): Promise<void> {
    await this.prisma.db.$transaction(async (tx) => {
      const r = await tx.order.updateMany({
        where: {
          id,
          portalAccountId: client.portalAccountId,
          status: 'awaiting_payment',
          payments: { none: { status: { in: ['checking', 'confirmed'] } } },
        },
        data: { status: 'cancelled' },
      });
      if (r.count === 0)
        throw Problem.conflict('This order cannot be cancelled now that a payment was sent.');
      await this.audit.recordIn(tx, {
        organizationId: client.organizationId,
        action: 'store.order_cancelled',
        actorType: 'client',
        actorId: client.portalAccountId,
        entityType: 'order',
        entityId: id,
      });
    });
  }

  /**
   * The client says they paid: a transaction id (checked on the chain at once) and/or a receipt
   * picture (staff look at it). At least one of the two is needed.
   */
  async submitPayment(
    client: PortalActor,
    orderId: string,
    fields: { walletId: string; txHash?: string | undefined },
    receipt: UploadedStoreFile | undefined,
  ): Promise<OrderView> {
    const order = await this.prisma.db.order.findFirst({
      where: { id: orderId, portalAccountId: client.portalAccountId },
    });
    if (!order) throw Problem.notFound();
    if (order.status !== 'awaiting_payment' && order.status !== 'verifying')
      throw Problem.conflict('This order is already closed.');
    const wallet = await this.prisma.db.cryptoWallet.findFirst({
      where: { id: fields.walletId, organizationId: client.organizationId, enabled: true },
    });
    if (!wallet)
      throw Problem.validation([{ path: 'walletId', message: 'Choose where you paid.' }]);
    const network = wallet.network as CryptoNetwork;
    let txHash: string | null = null;
    if (fields.txHash) {
      txHash = normalizeTxHash(network, fields.txHash);
      if (!txHash)
        throw Problem.validation([
          {
            path: 'txHash',
            message: `This does not look like a ${network} transaction ID. Copy it from your wallet's transaction details.`,
          },
        ]);
    }
    if (!txHash && !receipt?.size)
      throw Problem.validation([
        { path: 'txHash', message: 'Paste the transaction ID or add a screenshot of the payment.' },
      ]);

    let receiptKey: string | null = null;
    let receiptMime: string | null = null;
    let receiptName: string | null = null;
    if (receipt?.size) {
      receiptMime = RECEIPT_TYPES[receipt.mimetype] ?? null;
      if (!receiptMime)
        throw Problem.validation([
          {
            path: 'receipt',
            message: 'Add the receipt as a picture (JPEG, PNG or WebP) or a PDF.',
          },
        ]);
      const bytes = new Uint8Array(receipt.buffer);
      await this.media.scan(bytes);
      receiptKey = `store/receipts/${order.id}/${uuidv7()}`;
      receiptName = receipt.originalname
        .normalize('NFC')
        .replace(/[\\/\0]/g, '_')
        .slice(0, 200);
      await this.media.storage().put(receiptKey, bytes, receiptMime);
    }

    let paymentId: string;
    try {
      paymentId = await this.prisma.db.$transaction(async (tx) => {
        const p = await tx.payment.create({
          data: {
            organizationId: client.organizationId,
            orderId: order.id,
            portalAccountId: client.portalAccountId,
            walletId: wallet.id,
            network,
            asset: wallet.asset,
            address: wallet.address,
            txHash,
            amountMinor: order.amountMinor,
            receiptKey,
            receiptName,
            receiptMime,
            nextCheckAt: txHash ? new Date() : null,
            checkNote: txHash
              ? 'Checking the network.'
              : 'Waiting for our team to check the receipt.',
          },
        });
        if (!txHash)
          await tx.order.update({ where: { id: order.id }, data: { status: 'verifying' } });
        await this.audit.recordIn(tx, {
          organizationId: client.organizationId,
          action: 'store.payment_submitted',
          actorType: 'client',
          actorId: client.portalAccountId,
          entityType: 'payment',
          entityId: p.id,
          diff: { orderId: order.id, network, txHash, receipt: Boolean(receiptKey) },
        });
        return p.id;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
        throw Problem.conflict('This transaction was already used for a payment.');
      throw e;
    }
    if (txHash) await this.checkNow(paymentId);
    return this.myOrder(client, order.id);
  }

  /** One chain check right away; a failure here only means the worker's sweep picks it up. */
  private async checkNow(paymentId: string): Promise<void> {
    try {
      await checkPayment(
        { prisma: this.prisma.db, keyring: this.crypto.keyring, chain: this.chain },
        paymentId,
      );
    } catch (e) {
      this.logger.warn(`payment check deferred: ${(e as Error).message}`);
    }
  }

  async clientReceipt(client: PortalActor, paymentId: string) {
    const p = await this.prisma.db.payment.findFirst({
      where: { id: paymentId, portalAccountId: client.portalAccountId },
    });
    return this.receiptOf(p);
  }

  private async receiptOf(
    p: { receiptKey: string | null; receiptName: string | null; receiptMime: string | null } | null,
  ) {
    if (!p?.receiptKey) throw Problem.notFound();
    const object = await this.media.storage().get(p.receiptKey);
    return {
      body: object.body,
      contentLength: object.contentLength,
      fileName: p.receiptName ?? 'receipt',
      mimeType: p.receiptMime ?? 'application/octet-stream',
    };
  }

  // ───────────── Staff ─────────────

  async payments(actor: StaffActor, queue: PaymentQueue): Promise<StaffPaymentView[]> {
    const clients = await this.scope.where(actor, 'payment.read');
    const where: Prisma.PaymentWhereInput = {
      organizationId: actor.organizationId,
      order: { portalAccount: clients },
      ...(queue === 'review'
        ? { status: 'checking', nextCheckAt: null }
        : queue === 'checking'
          ? { status: 'checking', nextCheckAt: { not: null } }
          : queue === 'all'
            ? {}
            : { status: queue }),
    };
    const rows = await this.prisma.db.payment.findMany({
      where,
      include: { order: { include: { product: true, portalAccount: true } } },
      orderBy: { createdAt: queue === 'review' ? 'asc' : 'desc' },
      take: 200,
    });
    const staffIds = [...new Set(rows.map((r) => r.verifiedById).filter((x): x is string => !!x))];
    const names = await this.names(actor, staffIds);
    return rows.map((r) => ({
      ...paymentView(r),
      orderId: r.orderId,
      orderStatus: r.order.status,
      period: r.order.period,
      product: { id: r.order.product.id, name: r.order.product.name },
      client: clientRef(r.order.portalAccount),
      verifiedByName: r.verifiedById ? (names.get(r.verifiedById) ?? 'Management') : null,
    }));
  }

  /** Display names; the Founder appears as "Management" to everyone else (ADR 0015). */
  private async names(actor: StaffActor, ids: string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const users = await this.prisma.db.user.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        displayName: true,
        roles: { select: { role: { select: { level: true } } } },
      },
    });
    const viewerIsFounder = actor.level === 0;
    return new Map(
      users.map((u) => [
        u.id,
        !viewerIsFounder && u.roles.some((r) => r.role.level === 0) ? 'Management' : u.displayName,
      ]),
    );
  }

  async staffReceipt(actor: StaffActor, paymentId: string) {
    const p = await this.prisma.db.payment.findFirst({
      where: { id: paymentId, organizationId: actor.organizationId },
    });
    if (!p) throw Problem.notFound();
    await this.scope.assert(actor, 'payment.read', p.portalAccountId);
    return this.receiptOf(p);
  }

  async decide(
    actor: StaffActor,
    paymentId: string,
    decision: { action: 'confirm' } | { action: 'reject'; reason: string } | { action: 'recheck' },
  ): Promise<void> {
    const p = await this.prisma.db.payment.findFirst({
      where: { id: paymentId, organizationId: actor.organizationId },
    });
    if (!p) throw Problem.notFound();
    await this.scope.assert(actor, 'payment.verify', p.portalAccountId);
    if (p.status !== 'checking') throw Problem.conflict('This payment was already decided.');

    if (decision.action === 'confirm') {
      const r = await settlePayment(this.prisma.db, this.crypto.keyring, {
        paymentId,
        by: 'staff',
        staffId: actor.userId,
      });
      if (!r.settled)
        throw Problem.conflict(
          r.reason === 'order_closed'
            ? 'This order is already paid or closed. Reject this payment instead.'
            : 'This payment was already decided.',
        );
      return;
    }
    if (decision.action === 'recheck') {
      if (!p.txHash)
        throw Problem.validation([
          { path: 'action', message: 'There is no transaction ID to check. Look at the receipt.' },
        ]);
      await this.prisma.db.payment.update({
        where: { id: p.id },
        data: {
          nextCheckAt: new Date(),
          checkAttempts: 0,
          checkNote: 'Checking the network again.',
        },
      });
      await this.checkNow(p.id);
      return;
    }
    await this.prisma.db.$transaction(async (tx) => {
      const r = await tx.payment.updateMany({
        where: { id: p.id, status: 'checking' },
        data: {
          status: 'rejected',
          rejectReason: decision.reason,
          nextCheckAt: null,
          verifiedBy: 'staff',
          verifiedById: actor.userId,
          verifiedAt: new Date(),
        },
      });
      if (r.count === 0) throw Problem.conflict('This payment was already decided.');
      // The client can pay again on the same order unless another payment is still being looked at.
      const others = await tx.payment.count({ where: { orderId: p.orderId, status: 'checking' } });
      if (!others)
        await tx.order.updateMany({
          where: { id: p.orderId, status: 'verifying' },
          data: { status: 'awaiting_payment' },
        });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'store.payment_rejected',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'payment',
        entityId: p.id,
        diff: { reason: decision.reason },
      });
    });
  }
}
