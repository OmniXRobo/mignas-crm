import type { PrismaClient } from '@flydesk/db';

/** Keeps monthly audit_logs and messages partitions created three months ahead (idempotent). */
export async function ensureAuditPartitions(prisma: PrismaClient, monthsAhead = 3): Promise<void> {
  await prisma.$executeRaw`SELECT app.ensure_audit_partitions(${monthsAhead}::integer)`;
  await prisma.$executeRaw`SELECT app.ensure_message_partitions(${monthsAhead}::integer)`;
}
