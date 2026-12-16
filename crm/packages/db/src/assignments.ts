import type { Prisma } from '../generated/prisma/client.js';

/** How a chat came to change hands (ADR 0032). */
export type AssignmentMethod =
  | 'manual'
  | 'claim'
  | 'bulk'
  | 'reply'
  | 'new_chat'
  | 'call'
  | 'auto_number'
  | 'auto_ad'
  /** A Meta Instant Form lead, shared by the form's or ad's list (ADR 0041). */
  | 'auto_lead'
  | 'import'
  /** The consultant who owns a WhatsApp Business app number (ADR 0034). */
  | 'business_app'
  /** Staff moved a phone-app chat to the main number to continue it in the CRM (ADR 0034). */
  | 'handover'
  /** Lead automation: a rule, mapping or team decided (ADR 0052). */
  | 'auto_rule'
  /** No reply in time: handed to the next consultant (ADR 0052). */
  | 'escalation'
  /** A manager overrode the automatic choice, with a reason (ADR 0052). */
  | 'manual_override'
  /** A consultant handed their chat or lead to a colleague, with an optional note (ADR 0062). */
  | 'transfer';

export interface AssignmentChange {
  organizationId: string;
  conversationId: string;
  from: string | null;
  to: string | null;
  /** The person who did it; null when it happened automatically. */
  by: string | null;
  method: AssignmentMethod;
  at?: Date;
}

/** Record one change of who holds a chat, inside the transaction that made it. */
export async function recordAssignment(
  tx: Prisma.TransactionClient,
  change: AssignmentChange,
): Promise<void> {
  if (change.from === change.to) return;
  await tx.conversationAssignment.create({
    data: {
      organizationId: change.organizationId,
      conversationId: change.conversationId,
      fromUserId: change.from,
      toUserId: change.to,
      byUserId: change.by,
      method: change.method,
      ...(change.at ? { createdAt: change.at } : {}),
    },
  });
}
