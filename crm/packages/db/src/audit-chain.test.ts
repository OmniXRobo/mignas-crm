import { describe, expect, it } from 'vitest';
import {
  auditHash,
  type AuditHashInput,
  canonicalJson,
  GENESIS_HASH,
  verifyChain,
} from './audit-chain.js';

function entry(seq: bigint, over: Partial<AuditHashInput> = {}): AuditHashInput {
  return {
    id: `id-${seq}`,
    createdAt: new Date('2026-09-26T10:00:00Z'),
    organizationId: 'org',
    seq,
    actorType: 'user',
    actorId: 'u1',
    impersonatorId: null,
    action: 'auth.login',
    entityType: null,
    entityId: null,
    outcome: 'success',
    diff: { b: 1, a: [2, { d: 3, c: 4 }] },
    metadata: null,
    ip: '127.0.0.1',
    userAgent: 'test',
    requestId: 'r1',
    ...over,
  };
}

function chain(n: number) {
  let prev: Buffer = GENESIS_HASH;
  return Array.from({ length: n }, (_, i) => {
    const e = entry(BigInt(i + 1));
    const hash = auditHash(prev, e);
    const row = { ...e, prevHash: prev, hash };
    prev = hash;
    return row;
  });
}

describe('audit hash chain', () => {
  it('canonical JSON ignores key order', () => {
    expect(canonicalJson({ b: 1, a: { d: 1, c: 2 } })).toBe(
      canonicalJson({ a: { c: 2, d: 1 }, b: 1 }),
    );
  });

  it('verifies an intact chain', () => {
    expect(verifyChain(chain(5), GENESIS_HASH, 1n)).toBeNull();
  });

  it('detects an edited row', () => {
    const rows = chain(5);
    const target = rows[2];
    if (!target) throw new Error('fixture too short');
    rows[2] = { ...target, action: 'auth.logout' };
    expect(verifyChain(rows, GENESIS_HASH, 1n)).toEqual({ seq: 3n, reason: 'hash_mismatch' });
  });

  it('detects a deleted row', () => {
    const rows = chain(5);
    rows.splice(1, 1);
    expect(verifyChain(rows, GENESIS_HASH, 1n)).toEqual({ seq: 3n, reason: 'seq_gap' });
  });
});
