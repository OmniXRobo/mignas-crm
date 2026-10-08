import type { PrismaClient } from '../generated/prisma/client.js';
import { GENESIS_HASH, verifyChain } from './audit-chain.js';

export interface ChainReport {
  ok: boolean;
  checked: number;
  brokenAt: string | null;
  reason: string | null;
}

/**
 * Re-computes one organization's whole audit hash chain in batches. Any edit, deletion or gap
 * shows up as the first broken sequence number.
 */
export async function verifyOrganizationChain(
  prisma: PrismaClient,
  organizationId: string,
  batch = 2000,
): Promise<ChainReport> {
  let prev: Uint8Array = GENESIS_HASH;
  let nextSeq = 1n;
  let checked = 0;
  for (;;) {
    const rows = await prisma.auditLog.findMany({
      where: { organizationId, seq: { gte: nextSeq } },
      orderBy: { seq: 'asc' },
      take: batch,
    });
    if (!rows.length) break;
    const broken = verifyChain(rows, prev, nextSeq);
    if (broken)
      return {
        ok: false,
        checked: checked + Number(broken.seq - nextSeq),
        brokenAt: broken.seq.toString(),
        reason: broken.reason,
      };
    const last = rows[rows.length - 1];
    if (!last) break;
    prev = last.hash;
    nextSeq = last.seq + 1n;
    checked += rows.length;
    if (rows.length < batch) break;
  }
  const head = await prisma.auditChainHead.findUnique({ where: { organizationId } });
  if (head && head.seq !== nextSeq - 1n)
    return { ok: false, checked, brokenAt: nextSeq.toString(), reason: 'seq_gap' };
  return { ok: true, checked, brokenAt: null, reason: null };
}
