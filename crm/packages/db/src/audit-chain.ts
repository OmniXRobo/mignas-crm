import { createHash } from 'node:crypto';

/** Fields covered by the audit hash. Order-independent: serialised with sorted keys. */
export interface AuditHashInput {
  id: string;
  createdAt: Date;
  organizationId: string;
  seq: bigint;
  actorType: string;
  actorId: string | null;
  impersonatorId: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  outcome: string;
  diff: unknown;
  metadata: unknown;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
}

export const GENESIS_HASH = Buffer.alloc(32);

/** Deterministic JSON: object keys sorted, bigint and Date normalised. */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function auditHash(prevHash: Uint8Array, entry: AuditHashInput): Buffer {
  return createHash('sha256').update(prevHash).update(canonicalJson(entry)).digest();
}

export interface ChainBreak {
  seq: bigint;
  reason: 'prev_hash_mismatch' | 'hash_mismatch' | 'seq_gap';
}

/** Verify a contiguous run of audit rows ordered by seq. Returns the first break, or null. */
export function verifyChain(
  rows: readonly (AuditHashInput & { prevHash: Uint8Array; hash: Uint8Array })[],
  startPrevHash: Uint8Array,
  startSeq: bigint,
): ChainBreak | null {
  let prev: Buffer = Buffer.from(startPrevHash);
  let expectedSeq = startSeq;
  for (const row of rows) {
    if (row.seq !== expectedSeq) return { seq: row.seq, reason: 'seq_gap' };
    if (!Buffer.from(row.prevHash).equals(prev))
      return { seq: row.seq, reason: 'prev_hash_mismatch' };
    const { prevHash: _p, hash, ...entry } = row;
    const computed = auditHash(prev, entry);
    if (!computed.equals(Buffer.from(hash))) return { seq: row.seq, reason: 'hash_mismatch' };
    prev = computed;
    expectedSeq += 1n;
  }
  return null;
}
