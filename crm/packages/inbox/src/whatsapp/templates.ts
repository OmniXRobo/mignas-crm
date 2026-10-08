import type { z } from 'zod';
import type { Tx } from './contacts.js';
import type { waTemplateStatusSchema } from './payload.js';

type TemplateStatusValue = z.output<typeof waTemplateStatusSchema>;

/**
 * Files a template status change (ADR 0019). A template FlyDesk has not copied yet (just made in
 * WhatsApp Manager) marks the list as old, so the next look at it copies it again from Meta.
 */
export async function ingestTemplateStatus(
  tx: Tx,
  wabaId: string,
  v: TemplateStatusValue,
): Promise<boolean> {
  const reason =
    v.rejection_info?.reason ?? (v.reason && v.reason.toUpperCase() !== 'NONE' ? v.reason : null);
  const updated = await tx.messageTemplate.updateMany({
    where: { wabaId, externalId: v.message_template_id },
    data: { status: v.event.toUpperCase(), reason },
  });
  if (updated.count === 0)
    await tx.channelAccount.updateMany({ where: { wabaId }, data: { templatesSyncedAt: null } });
  return updated.count > 0;
}
