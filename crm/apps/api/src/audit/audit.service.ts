import { Injectable } from '@nestjs/common';
import { appendAudit, type AuditEntry, type Prisma } from '@flydesk/db';
import { requestContext } from '../common/request-context.js';
import { PrismaService } from '../prisma/prisma.service.js';

export type { AuditEntry };

/** Append-only, hash-chained audit log (see packages/db/src/audit-append.ts). */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /** Record inside an existing transaction (preferred: the audit row commits with the change). */
  async recordIn(tx: Prisma.TransactionClient, entry: AuditEntry): Promise<void> {
    const ctx = requestContext.get();
    // Work done by a connected app is logged as the person it acts as, plus the key (ADR 0072).
    const logged = ctx?.apiKeyId
      ? {
          ...entry,
          metadata: { ...(entry.metadata as Prisma.InputJsonObject), apiKeyId: ctx.apiKeyId },
        }
      : entry;
    await appendAudit(tx, logged, {
      ip: ctx?.ip ?? null,
      userAgent: ctx?.userAgent ?? null,
      requestId: ctx?.requestId ?? null,
    });
  }

  /** Record in its own transaction (for events with no accompanying data change, e.g. logins). */
  async record(entry: AuditEntry): Promise<void> {
    await this.prisma.db.$transaction((tx) => this.recordIn(tx, entry));
  }
}
