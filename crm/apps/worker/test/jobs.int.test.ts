import { appendAudit, createPrismaClient, type PrismaClient } from '@flydesk/db';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { relayOutbox } from '../src/jobs/outbox-relay.js';
import { ensureAuditPartitions } from '../src/jobs/partitions.js';
import { verifyAuditChains } from '../src/jobs/verify-audit.js';

let prisma: PrismaClient;
let organizationId: string;

beforeAll(async () => {
  prisma = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  organizationId = (await prisma.organization.findFirstOrThrow()).id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('monthly partitions', () => {
  it('creates future audit and message partitions and is safe to run again', async () => {
    await ensureAuditPartitions(prisma, 14);
    await ensureAuditPartitions(prisma, 14);
    const now = new Date();
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 14, 1));
    const suffix = `${d.getUTCFullYear()}_${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    for (const table of ['audit_logs', 'messages']) {
      const name = `${table}_${suffix}`;
      const rows = await prisma.$queryRaw<
        { ok: boolean }[]
      >`SELECT to_regclass(${name}) IS NOT NULL AS ok`;
      expect(rows[0]?.ok, name).toBe(true);
    }
  });
});

describe('outbox relay', () => {
  it('publishes each event once, keeps failures for retry, and never duplicates jobs', async () => {
    const redis = new Redis(inject('redisUrl'), { maxRetriesPerRequest: null });
    const queue = new Queue('domain-events-test', { connection: redis });
    try {
      await prisma.outboxEvent.createMany({
        data: [
          { topic: 'contact.created', payload: { n: 1 } },
          { topic: 'contact.created', payload: { n: 2 } },
          { topic: 'poison', payload: { n: 3 } },
        ],
      });
      const publisher = {
        publish: async (topic: string, id: string, payload: unknown) => {
          if (topic === 'poison') throw new Error('broker refused');
          await queue.add(topic, payload, { jobId: id });
        },
      };
      expect(await relayOutbox(prisma, publisher)).toEqual({ published: 2, failed: 1 });
      // Second run: only the failed one is retried.
      expect(await relayOutbox(prisma, publisher)).toEqual({ published: 0, failed: 1 });
      const poison = await prisma.outboxEvent.findFirstOrThrow({ where: { topic: 'poison' } });
      expect(poison.attempts).toBe(2);
      expect(poison.lastError).toBe('broker refused');
      expect(poison.publishedAt).toBeNull();

      // A re-send after a crash (same id) does not create a second job.
      const sent = await prisma.outboxEvent.findFirstOrThrow({
        where: { topic: 'contact.created' },
      });
      await queue.add('contact.created', {}, { jobId: sent.id });
      expect(await queue.getJobCountByTypes('waiting')).toBe(2);
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
      redis.disconnect();
    }
  });
});

describe('nightly audit verification', () => {
  it('records a pass, then detects tampering', async () => {
    for (let i = 0; i < 3; i++)
      await prisma.$transaction((tx) =>
        appendAudit(tx, {
          organizationId,
          action: 'test.event',
          actorType: 'system',
          metadata: { i },
        }),
      );
    const [first] = await verifyAuditChains(prisma);
    expect(first?.report.ok).toBe(true);
    const logged = await prisma.auditLog.findFirst({
      where: { action: 'audit.chain_verified' },
      orderBy: { seq: 'desc' },
    });
    expect(logged?.outcome).toBe('success');

    // Simulate someone with database access editing history behind the app's back.
    await prisma.$executeRawUnsafe('ALTER TABLE audit_logs DISABLE TRIGGER USER');
    await prisma.$executeRawUnsafe(
      `UPDATE audit_logs SET action = 'test.edited' WHERE action = 'test.event' AND metadata->>'i' = '1'`,
    );
    await prisma.$executeRawUnsafe('ALTER TABLE audit_logs ENABLE TRIGGER USER');

    const [second] = await verifyAuditChains(prisma);
    expect(second?.report.ok).toBe(false);
    expect(second?.report.reason).toBe('hash_mismatch');
    const failure = await prisma.auditLog.findFirst({
      where: { action: 'audit.chain_verified' },
      orderBy: { seq: 'desc' },
    });
    expect(failure?.outcome).toBe('failure');
  });
});
