import {
  appendAudit,
  encryptField,
  type Keyring,
  type Prisma,
  type PrismaClient,
} from '@flydesk/db';
import {
  licenceKeyHash,
  licenceKeyPrefix,
  newLicenceKey,
  type Period,
  periodEnd,
} from './licence.js';

export const LICENCE_KEY_CONTEXT = 'licence.key';

export interface IssueInput {
  organizationId: string;
  portalAccountId: string;
  productId: string;
  period: Period;
  source: 'purchase' | 'ib' | 'manual';
  issuedById?: string | null;
  accountLogin?: string | null;
  tradingAccountId?: string | null;
  now?: Date;
}

/**
 * Gives the client a licence for `period`: a renewal extends their current licence for this EA
 * (same key, so nothing changes in MT5); otherwise a new key is made. IB licences are always
 * their own, tied to the one MT5 account.
 */
export async function grantLicence(
  tx: Prisma.TransactionClient,
  keyring: Keyring,
  input: IssueInput,
): Promise<{ licenceId: string; extended: boolean }> {
  const now = input.now ?? new Date();
  const existing =
    input.source === 'ib'
      ? null
      : await tx.licence.findFirst({
          where: {
            portalAccountId: input.portalAccountId,
            productId: input.productId,
            legacy: false,
            source: { in: ['purchase', 'manual'] },
            status: { in: ['active', 'expired'] },
          },
          orderBy: { createdAt: 'desc' },
        });
  if (existing) {
    const lifetime = input.period === 'lifetime' || existing.period === 'lifetime';
    const expiresAt = lifetime ? null : periodEnd(input.period, existing.expiresAt, now);
    await tx.licence.update({
      where: { id: existing.id },
      data: {
        status: 'active',
        period: lifetime ? 'lifetime' : input.period,
        expiresAt,
        ...(existing.status === 'expired' ? { startsAt: now } : {}),
      },
    });
    return { licenceId: existing.id, extended: true };
  }
  const key = newLicenceKey();
  const licence = await tx.licence.create({
    data: {
      organizationId: input.organizationId,
      portalAccountId: input.portalAccountId,
      productId: input.productId,
      keyEnc: new Uint8Array(encryptField(keyring, key, LICENCE_KEY_CONTEXT)),
      keyHash: licenceKeyHash(key),
      keyPrefix: licenceKeyPrefix(key),
      period: input.period,
      source: input.source,
      startsAt: now,
      expiresAt: periodEnd(input.period, null, now),
      accountLogin: input.accountLogin ?? null,
      tradingAccountId: input.tradingAccountId ?? null,
      issuedById: input.issuedById ?? null,
    },
  });
  return { licenceId: licence.id, extended: false };
}

export interface SettleInput {
  paymentId: string;
  by: 'chain' | 'staff';
  staffId?: string | null;
  receivedMinor?: number | null;
  chainData?: Prisma.InputJsonValue | null;
  now?: Date;
}

export type SettleResult =
  | { settled: true; orderId: string; licenceId: string; extended: boolean }
  | { settled: false; reason: 'not_found' | 'not_checking' | 'order_closed' };

/**
 * Confirms a payment and delivers what was bought, once: the payment row is locked, so the chain
 * checker and a staff member confirming at the same moment cannot issue two licences.
 */
export async function settlePayment(
  prisma: PrismaClient,
  keyring: Keyring,
  input: SettleInput,
): Promise<SettleResult> {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM payments WHERE id = ${input.paymentId}::uuid FOR UPDATE`;
    if (!locked.length) return { settled: false, reason: 'not_found' } as const;
    const payment = await tx.payment.findUniqueOrThrow({
      where: { id: input.paymentId },
      include: { order: true },
    });
    if (payment.status !== 'checking') return { settled: false, reason: 'not_checking' } as const;
    const order = payment.order;
    if (order.status !== 'awaiting_payment' && order.status !== 'verifying')
      return { settled: false, reason: 'order_closed' } as const;
    const now = input.now ?? new Date();

    const granted = await grantLicence(tx, keyring, {
      organizationId: order.organizationId,
      portalAccountId: order.portalAccountId,
      productId: order.productId,
      period: order.period,
      source: 'purchase',
      issuedById: input.by === 'staff' ? (input.staffId ?? null) : null,
      now,
    });
    await tx.payment.update({
      where: { id: payment.id },
      data: {
        status: 'confirmed',
        verifiedBy: input.by,
        verifiedById: input.by === 'staff' ? (input.staffId ?? null) : null,
        verifiedAt: now,
        nextCheckAt: null,
        checkNote: null,
        ...(input.receivedMinor != null ? { receivedMinor: input.receivedMinor } : {}),
        ...(input.chainData != null ? { chainData: input.chainData } : {}),
      },
    });
    await tx.order.update({
      where: { id: order.id },
      data: { status: 'paid', paidAt: now, licenceId: granted.licenceId },
    });
    // Other payments sent for the same order stay for staff to refund or reject.
    await appendAudit(tx, {
      organizationId: order.organizationId,
      action: 'store.payment_confirmed',
      actorType: input.by === 'staff' ? 'user' : 'system',
      actorId: input.by === 'staff' ? (input.staffId ?? null) : null,
      entityType: 'payment',
      entityId: payment.id,
      diff: {
        orderId: order.id,
        licenceId: granted.licenceId,
        extended: granted.extended,
        by: input.by,
        network: payment.network,
        txHash: payment.txHash,
        amountMinor: order.amountMinor,
        receivedMinor: input.receivedMinor ?? null,
      },
    });
    return {
      settled: true,
      orderId: order.id,
      licenceId: granted.licenceId,
      extended: granted.extended,
    } as const;
  });
}
