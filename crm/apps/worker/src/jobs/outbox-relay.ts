import type { Prisma, PrismaClient } from '@flydesk/db';

export interface Publisher {
  /** Must be idempotent on `id` (BullMQ jobId), since a crash can re-send a batch. */
  publish(topic: string, id: string, payload: Prisma.JsonValue): Promise<void>;
}

/**
 * Transactional outbox relay (ADR 0003). Claims unpublished events with SKIP LOCKED so several
 * workers can run safely, publishes them, and marks them published in the same transaction.
 * A failing event is retried on the next run with its attempt count and last error recorded.
 */
export async function relayOutbox(
  prisma: PrismaClient,
  publisher: Publisher,
  batch = 100,
): Promise<{ published: number; failed: number }> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string; topic: string; payload: Prisma.JsonValue }[]>`
      SELECT id, topic, payload FROM outbox_events
      WHERE published_at IS NULL
      ORDER BY created_at
      LIMIT ${batch}
      FOR UPDATE SKIP LOCKED`;
    let published = 0;
    let failed = 0;
    for (const row of rows) {
      try {
        await publisher.publish(row.topic, row.id, row.payload);
        await tx.outboxEvent.update({
          where: { id: row.id },
          data: { publishedAt: new Date(), attempts: { increment: 1 }, lastError: null },
        });
        published++;
      } catch (e) {
        await tx.outboxEvent.update({
          where: { id: row.id },
          data: {
            attempts: { increment: 1 },
            lastError: (e instanceof Error ? e.message : String(e)).slice(0, 500),
          },
        });
        failed++;
      }
    }
    return { published, failed };
  });
}
