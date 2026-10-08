import {
  appendAudit,
  type ChainReport,
  type PrismaClient,
  verifyOrganizationChain,
} from '@flydesk/db';

/**
 * Nightly tamper check: re-computes every organization's audit hash chain and records the result
 * in the audit log itself (so the Audit log page shows when it last passed).
 */
export async function verifyAuditChains(
  prisma: PrismaClient,
): Promise<{ organizationId: string; report: ChainReport }[]> {
  const orgs = await prisma.organization.findMany({ select: { id: true } });
  const results: { organizationId: string; report: ChainReport }[] = [];
  for (const { id } of orgs) {
    const report = await verifyOrganizationChain(prisma, id);
    await prisma.$transaction((tx) =>
      appendAudit(tx, {
        organizationId: id,
        action: 'audit.chain_verified',
        actorType: 'system',
        outcome: report.ok ? 'success' : 'failure',
        metadata: {
          checked: report.checked,
          brokenAt: report.brokenAt,
          reason: report.reason,
        },
      }),
    );
    results.push({ organizationId: id, report });
  }
  return results;
}
