import type { PrismaClient } from '@flydesk/db';
import { processWebhookInbox } from '@flydesk/inbox';

/** Stop retrying a payload after this many failed attempts; it stays stored for a human to look at. */
export const MAX_WEBHOOK_ATTEMPTS = 10;

/**
 * Safety net for webhooks whose queue job was lost or failed: every stored payload that is still
 * unprocessed after a minute is processed again (processing is idempotent).
 */
export async function sweepWebhooks(
  prisma: PrismaClient,
  olderThanMs = 60_000,
): Promise<{ processed: number; failed: number }> {
  const rows = await prisma.webhookInbox.findMany({
    where: {
      processedAt: null,
      attempts: { lt: MAX_WEBHOOK_ATTEMPTS },
      receivedAt: { lt: new Date(Date.now() - olderThanMs) },
    },
    orderBy: { receivedAt: 'asc' },
    take: 100,
    select: { id: true },
  });
  let processed = 0;
  let failed = 0;
  for (const r of rows) {
    try {
      await processWebhookInbox(prisma, r.id);
      processed++;
    } catch {
      failed++;
    }
  }
  return { processed, failed };
}
