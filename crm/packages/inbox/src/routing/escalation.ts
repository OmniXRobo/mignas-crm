import { appendAudit, type PrismaClient, recordAssignment } from '@flydesk/db';
import { emptyFacts, type LeadFacts } from '@flydesk/shared';
import { inWorkingHours, loadRoutingSettings } from './engine.js';
import { pickFromPool } from './distribution.js';

/**
 * Response tracking and escalation (ADR 0052). Every minute the worker notes when consultants
 * first answered their new leads (the first message sent on the chat after it was assigned), and
 * applies the business's escalation rules to leads nobody answered in time: hand them to the next
 * available consultant in the team (never back to someone who already had it), tell supervisors,
 * or both. Every change is in the lead's history with its reason.
 */

/** Marks when each recently assigned lead was first answered. */
export async function sweepResponses(
  prisma: PrismaClient,
  now = new Date(),
): Promise<{ answered: number }> {
  const waiting = await prisma.leadIntake.findMany({
    where: {
      status: 'assigned',
      firstResponseAt: null,
      conversationId: { not: null },
      assignedAt: { gt: new Date(now.getTime() - 30 * 86_400_000) },
    },
    select: { id: true, conversationId: true, assignedAt: true },
    orderBy: { assignedAt: 'asc' },
    take: 200,
  });
  let answered = 0;
  for (const w of waiting) {
    if (!w.conversationId || !w.assignedAt) continue;
    const reply = await prisma.message.findFirst({
      where: {
        conversationId: w.conversationId,
        direction: 'outbound',
        createdAt: { gt: w.assignedAt },
      },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    if (!reply) continue;
    await prisma.leadIntake.update({
      where: { id: w.id },
      data: { firstResponseAt: reply.createdAt },
    });
    answered++;
  }
  return { answered };
}

export async function sweepEscalations(
  prisma: PrismaClient,
  now = new Date(),
): Promise<{ reassigned: number; notified: number }> {
  const result = { reassigned: 0, notified: 0 };
  const rules = await prisma.leadEscalationRule.findMany({
    where: { enabled: true, deletedAt: null },
    orderBy: { responseMinutes: 'asc' },
  });
  for (const rule of rules) {
    const org = await prisma.organization.findUnique({
      where: { id: rule.organizationId },
      select: { timezone: true },
    });
    if (!org) continue;
    const settings = await loadRoutingSettings(prisma, rule.organizationId);
    if (!settings.enabled) continue;
    if (rule.workingHoursOnly) {
      const open = await prisma.$transaction((tx) =>
        inWorkingHours(tx, rule.organizationId, settings, org.timezone, now),
      );
      if (!open) continue;
    }
    const cutoff = new Date(now.getTime() - rule.responseMinutes * 60_000);
    const late = await prisma.leadIntake.findMany({
      where: {
        organizationId: rule.organizationId,
        status: 'assigned',
        firstResponseAt: null,
        assignedAt: { lte: cutoff },
        // Leads imported from a register were chosen for their consultant by hand (ADR 0067).
        source: { not: 'import' },
        ...(rule.poolId ? { poolId: rule.poolId } : {}),
        // Once per holder: a lead escalated is not escalated again until its new holder is late.
        OR: [{ lastEscalatedAt: null }, { lastEscalatedAt: { lte: cutoff } }],
      },
      take: 50,
    });
    for (const lead of late) {
      // Someone may have answered since the last response sweep.
      if (lead.conversationId && lead.assignedAt) {
        const reply = await prisma.message.findFirst({
          where: {
            conversationId: lead.conversationId,
            direction: 'outbound',
            createdAt: { gt: lead.assignedAt },
          },
          select: { createdAt: true },
        });
        if (reply) {
          await prisma.leadIntake.update({
            where: { id: lead.id },
            data: { firstResponseAt: reply.createdAt },
          });
          continue;
        }
      }
      const reassign =
        rule.action !== 'notify' && lead.escalations < rule.maxReassignments && lead.poolId;
      const notify = rule.action !== 'reassign' || !reassign;
      await prisma.$transaction(
        async (tx) => {
          const fresh = await tx.leadIntake.findUniqueOrThrow({ where: { id: lead.id } });
          if (fresh.firstResponseAt || fresh.status !== 'assigned') return;
          let to: string | null = null;
          if (reassign && fresh.poolId) {
            const facts = { ...emptyFacts('other'), ...(fresh.facts as Partial<LeadFacts>) };
            const p = await pickFromPool(tx, {
              organizationId: fresh.organizationId,
              poolId: fresh.poolId,
              facts,
              timeZone: org.timezone,
              exclude: fresh.pastAssigneeIds,
              now,
            });
            to = p.userId;
          }
          const reason = `No reply within ${String(rule.responseMinutes)} minutes (${rule.name}).`;
          const supervisors = notify ? rule.supervisorIds : [];
          let stays = false;
          if (to) {
            const conv = fresh.conversationId
              ? await tx.conversation.findUnique({
                  where: { id: fresh.conversationId },
                  select: { assigneeId: true, channelAccount: { select: { onBusinessApp: true } } },
                })
              : null;
            // A chat on a consultant's own number stays with them; only the lead moves (ADR 0073).
            stays = Boolean(conv?.channelAccount.onBusinessApp);
            if (fresh.conversationId && !stays) {
              await tx.conversation.update({
                where: { id: fresh.conversationId },
                data: { assigneeId: to, version: { increment: 1 } },
              });
              await recordAssignment(tx, {
                organizationId: fresh.organizationId,
                conversationId: fresh.conversationId,
                from: conv?.assigneeId ?? null,
                to,
                by: null,
                method: 'escalation',
              });
            }
            if (fresh.contactId)
              await tx.contact.update({ where: { id: fresh.contactId }, data: { ownerId: to } });
          }
          await tx.leadIntake.update({
            where: { id: fresh.id },
            data: {
              escalations: { increment: to ? 1 : 0 },
              lastEscalatedAt: now,
              ...(to
                ? {
                    assigneeId: to,
                    assignedAt: now,
                    ...(stays ? { conversationId: null } : {}),
                    pastAssigneeIds: [...new Set([...fresh.pastAssigneeIds, to])],
                  }
                : {}),
              notifyUserIds: [...new Set([...(to ? [to] : []), ...supervisors])],
              notifyKind: to ? 'escalated' : 'unanswered',
              notifiedAt: to || supervisors.length ? null : now,
            },
          });
          await tx.leadAssignmentEvent.create({
            data: {
              organizationId: fresh.organizationId,
              intakeId: fresh.id,
              conversationId: fresh.conversationId,
              fromUserId: fresh.assigneeId,
              toUserId: to ?? fresh.assigneeId,
              method: to ? 'escalation' : 'escalation_notice',
              reason: to ? reason : `${reason} Supervisors told.`,
              ruleId: rule.id,
              ruleName: rule.name,
            },
          });
          await appendAudit(tx, {
            organizationId: fresh.organizationId,
            actorType: 'system',
            action: to ? 'lead.escalated' : 'lead.escalation_notice',
            entityType: 'lead_intake',
            entityId: fresh.id,
            metadata: { from: fresh.assigneeId, to, rule: rule.id },
          });
          if (to) result.reassigned++;
          if (supervisors.length) result.notified++;
        },
        { timeout: 30_000 },
      );
    }
  }
  return result;
}

/** Lead notifications not sent yet, claimed once each. */
export async function claimLeadNotifications(
  prisma: PrismaClient,
  now = new Date(),
): Promise<{ intakeId: string; kind: string; conversationId: string | null; userIds: string[] }[]> {
  const rows = await prisma.leadIntake.findMany({
    where: { notifiedAt: null },
    select: { id: true, notifyKind: true, conversationId: true, notifyUserIds: true },
    take: 100,
  });
  const out: {
    intakeId: string;
    kind: string;
    conversationId: string | null;
    userIds: string[];
  }[] = [];
  for (const r of rows) {
    const claim = await prisma.leadIntake.updateMany({
      where: { id: r.id, notifiedAt: null },
      data: { notifiedAt: now },
    });
    if (!claim.count) continue;
    out.push({
      intakeId: r.id,
      kind: r.notifyKind ?? 'new',
      conversationId: r.conversationId,
      userIds: r.notifyUserIds,
    });
  }
  return out;
}
