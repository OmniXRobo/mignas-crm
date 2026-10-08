import type { Keyring, PrismaClient } from '@flydesk/db';
import type { Network } from './address.js';
import { type ChainConfig, checkTransfer, type FetchFn, judgeTransfer } from './chain.js';
import { settlePayment } from './settle.js';

/**
 * After this many checks without the chain confirming (about 48 hours with the delays below),
 * the payment waits for staff instead. A staff "check again" starts the count over.
 */
export const GIVE_UP_AFTER_ATTEMPTS = 300;

/** Wait before the next chain check: 20 s, doubling, at most 10 minutes. */
export function nextDelayMs(attempts: number): number {
  return Math.min(20_000 * 2 ** Math.max(attempts - 1, 0), 10 * 60_000);
}

export interface SweepDeps {
  prisma: PrismaClient;
  keyring: Keyring;
  chain: ChainConfig;
  fetchFn?: FetchFn;
  now?: () => Date;
}

export interface SweepResult {
  confirmed: number;
  waiting: number;
  toStaff: number;
  errors: number;
}

/**
 * Checks one payment against the chain and settles it when it pays the order. Used by the
 * worker's sweep and right after a client submits, so most clients see their key at once.
 */
export async function checkPayment(
  deps: SweepDeps,
  paymentId: string,
): Promise<'confirmed' | 'waiting' | 'to_staff' | 'error' | 'skipped'> {
  const now = deps.now?.() ?? new Date();
  const p = await deps.prisma.payment.findUnique({
    where: { id: paymentId },
    include: { order: { select: { amountMinor: true, createdAt: true } } },
  });
  if (!p || p.status !== 'checking' || !p.txHash) return 'skipped';
  const attempts = p.checkAttempts + 1;
  const toStaff = async (note: string, receivedMinor?: number): Promise<'to_staff'> => {
    await deps.prisma.$transaction([
      deps.prisma.payment.update({
        where: { id: p.id },
        data: {
          checkAttempts: attempts,
          checkNote: note,
          nextCheckAt: null,
          ...(receivedMinor !== undefined ? { receivedMinor } : {}),
        },
      }),
      deps.prisma.order.updateMany({
        where: { id: p.orderId, status: 'awaiting_payment' },
        data: { status: 'verifying' },
      }),
    ]);
    return 'to_staff';
  };
  let result;
  try {
    result = await checkTransfer(
      deps.chain,
      { network: p.network as Network, txHash: p.txHash, address: p.address },
      deps.fetchFn,
    );
  } catch {
    await deps.prisma.payment.update({
      where: { id: p.id },
      data: {
        checkAttempts: attempts,
        checkNote: 'Could not reach the network to check. Trying again shortly.',
        nextCheckAt: new Date(now.getTime() + nextDelayMs(attempts)),
      },
    });
    return 'error';
  }
  switch (result.state) {
    case 'pending': {
      if (attempts >= GIVE_UP_AFTER_ATTEMPTS)
        return toStaff('Not found on the network after 48 hours. Our team will check it.');
      await deps.prisma.payment.update({
        where: { id: p.id },
        data: {
          checkAttempts: attempts,
          checkNote: result.note,
          nextCheckAt: new Date(now.getTime() + nextDelayMs(attempts)),
        },
      });
      return 'waiting';
    }
    case 'failed':
      return toStaff(result.note);
    case 'found': {
      const verdict = judgeTransfer(result, p.order);
      if (!verdict.ok) return toStaff(verdict.note, result.receivedMinor);
      const settled = await settlePayment(deps.prisma, deps.keyring, {
        paymentId: p.id,
        by: 'chain',
        receivedMinor: result.receivedMinor,
        chainData: { block: result.block, at: result.at.toISOString() },
        now,
      });
      return settled.settled ? 'confirmed' : 'skipped';
    }
  }
}

/** The worker's job: every payment whose next chain check is due. */
export async function sweepPayments(deps: SweepDeps, limit = 25): Promise<SweepResult> {
  const now = deps.now?.() ?? new Date();
  const due = await deps.prisma.payment.findMany({
    where: { status: 'checking', txHash: { not: null }, nextCheckAt: { lte: now } },
    orderBy: { nextCheckAt: 'asc' },
    take: limit,
    select: { id: true },
  });
  const r: SweepResult = { confirmed: 0, waiting: 0, toStaff: 0, errors: 0 };
  for (const { id } of due) {
    const outcome = await checkPayment(deps, id);
    if (outcome === 'confirmed') r.confirmed++;
    else if (outcome === 'waiting') r.waiting++;
    else if (outcome === 'to_staff') r.toStaff++;
    else if (outcome === 'error') r.errors++;
  }
  return r;
}

/** Marks licences whose time is up as expired, so lists and the EA check agree. */
export async function expireLicences(prisma: PrismaClient, now = new Date()): Promise<number> {
  const r = await prisma.licence.updateMany({
    where: { status: 'active', expiresAt: { lte: now } },
    data: { status: 'expired' },
  });
  return r.count;
}
