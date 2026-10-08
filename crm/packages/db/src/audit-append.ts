import { uuidv7 } from 'uuidv7';
import type { Prisma } from '../generated/prisma/client.js';
import { auditHash, GENESIS_HASH } from './audit-chain.js';

export interface AuditEntry {
  organizationId: string;
  action: string;
  actorType?: 'user' | 'client' | 'system' | 'anonymous';
  actorId?: string | null;
  impersonatorId?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  outcome?: 'success' | 'failure' | 'denied';
  diff?: Prisma.InputJsonValue | null;
  metadata?: Prisma.InputJsonValue | null;
}

export interface AuditRequestInfo {
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

/**
 * Append one row to the organization's hash-chained audit log inside `tx`. The chain head row is
 * locked for the rest of the transaction, so sequence numbers are gap-free and ordered.
 */
export async function appendAudit(
  tx: Prisma.TransactionClient,
  entry: AuditEntry,
  request: AuditRequestInfo = {},
): Promise<void> {
  await tx.$executeRaw`INSERT INTO audit_chain_heads (organization_id, seq, hash, updated_at)
    VALUES (${entry.organizationId}::uuid, 0, ${GENESIS_HASH}, now()) ON CONFLICT DO NOTHING`;
  const heads = await tx.$queryRaw<{ seq: bigint; hash: Uint8Array }[]>`
    SELECT seq, hash FROM audit_chain_heads WHERE organization_id = ${entry.organizationId}::uuid FOR UPDATE`;
  const head = heads[0];
  if (!head) throw new Error('Audit chain head missing');

  const row = {
    id: uuidv7(),
    createdAt: new Date(),
    organizationId: entry.organizationId,
    seq: head.seq + 1n,
    actorType: entry.actorType ?? 'user',
    actorId: entry.actorId ?? null,
    impersonatorId: entry.impersonatorId ?? null,
    action: entry.action,
    entityType: entry.entityType ?? null,
    entityId: entry.entityId ?? null,
    outcome: entry.outcome ?? 'success',
    diff: entry.diff ?? null,
    metadata: entry.metadata ?? null,
    ip: request.ip ?? null,
    userAgent: request.userAgent ?? null,
    requestId: request.requestId ?? null,
  };
  const hash = auditHash(head.hash, row);
  await tx.auditLog.create({
    data: {
      ...row,
      diff: row.diff ?? undefined,
      metadata: row.metadata ?? undefined,
      prevHash: new Uint8Array(head.hash),
      hash: new Uint8Array(hash),
    },
  });
  await tx.auditChainHead.update({
    where: { organizationId: entry.organizationId },
    data: { seq: row.seq, hash: new Uint8Array(hash) },
  });
}
