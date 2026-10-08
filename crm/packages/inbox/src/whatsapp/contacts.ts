import type { Prisma } from '@flydesk/db';

export type Tx = Prisma.TransactionClient;

export interface Account {
  id: string;
  organizationId: string;
  branchId: string;
  departmentId: string | null;
  /** People new chats are shared among (ADR 0027); empty or missing means none. */
  autoAssignUserIds?: string[];
}

export function waTime(ts: string): Date {
  const n = Number(ts);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : new Date();
}

export interface IdentityHints {
  bsuid: string | undefined;
  parentBsuid: string | undefined;
  waId: string | undefined;
  username: string | undefined;
  profileName: string | undefined;
}

/** BSUID first, then phone; never a phone-only match against a different BSUID (ADR 0016). */
export async function resolveContact(tx: Tx, account: Account, h: IdentityHints): Promise<string> {
  const org = account.organizationId;
  let identity = h.bsuid
    ? await tx.contactIdentity.findUnique({
        where: {
          organizationId_channel_bsuid: {
            organizationId: org,
            channel: 'whatsapp',
            bsuid: h.bsuid,
          },
        },
      })
    : null;
  if (!identity && h.waId) {
    const byPhone = await tx.contactIdentity.findFirst({
      where: { organizationId: org, channel: 'whatsapp', waId: h.waId },
      orderBy: { createdAt: 'asc' },
    });
    // A different BSUID on the same phone is a different WhatsApp user (e.g. a recycled number).
    if (byPhone && !(h.bsuid && byPhone.bsuid && byPhone.bsuid !== h.bsuid)) identity = byPhone;
  }
  const fields = {
    ...(h.bsuid ? { bsuid: h.bsuid } : {}),
    ...(h.parentBsuid ? { parentBsuid: h.parentBsuid } : {}),
    ...(h.waId ? { waId: h.waId, phoneE164: `+${h.waId}` } : {}),
    ...(h.username ? { username: h.username } : {}),
    ...(h.profileName ? { profileName: h.profileName } : {}),
  };
  if (identity) {
    if (Object.keys(fields).length)
      await tx.contactIdentity.update({ where: { id: identity.id }, data: fields });
    return identity.contactId;
  }
  const contact = await tx.contact.create({
    data: {
      organizationId: org,
      branchId: account.branchId,
      displayName:
        h.profileName ?? (h.waId ? `+${h.waId}` : undefined) ?? h.username ?? 'WhatsApp contact',
      identities: { create: { organizationId: org, channel: 'whatsapp', ...fields } },
    },
  });
  return contact.id;
}
