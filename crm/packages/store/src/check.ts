import { createHash } from 'node:crypto';
import type { PrismaClient } from '@flydesk/db';
import { licenceKeyHash } from './licence.js';

export type LicenceCheck =
  | { valid: true; product: string; model: string; expiresAt: string | null }
  | {
      valid: false;
      reason: 'unknown' | 'expired' | 'revoked' | 'other_account' | 'wrong_product';
      message: string;
    };

/**
 * The online check our EAs make on start and every few hours. A licence is tied to the first MT5
 * account that uses it (IB licences from the start); staff can release it to move it.
 * Keys carried over from CRM_2 are found by the hash CRM_2 kept (`legacy`).
 */
export async function checkLicence(
  prisma: PrismaClient,
  input: { key: string; account: string; product?: string | undefined },
  now = new Date(),
): Promise<LicenceCheck> {
  const hashes = [
    licenceKeyHash(input.key),
    createHash('sha256').update(input.key.trim()).digest('hex'),
  ];
  const lic = await prisma.licence.findFirst({
    where: { keyHash: { in: hashes } },
    include: { product: { select: { slug: true, name: true, model: true } } },
  });
  if (!lic) return { valid: false, reason: 'unknown', message: 'This licence key is not valid.' };
  if (input.product && input.product !== lic.product.slug)
    return {
      valid: false,
      reason: 'wrong_product',
      message: `This licence is for ${lic.product.name}.`,
    };
  if (lic.status === 'revoked')
    return { valid: false, reason: 'revoked', message: 'This licence has been cancelled.' };
  if (lic.status === 'expired' || (lic.expiresAt && lic.expiresAt <= now))
    return {
      valid: false,
      reason: 'expired',
      message: 'This licence has expired. Renew it in the client portal.',
    };
  const account = input.account.trim();
  if (lic.accountLogin && lic.accountLogin !== account)
    return {
      valid: false,
      reason: 'other_account',
      message: 'This licence is in use on another MT5 account. Contact support to move it.',
    };
  // Tie on first use; the condition keeps two terminals racing from both claiming it.
  const tied = await prisma.licence.updateMany({
    where: { id: lic.id, OR: [{ accountLogin: null }, { accountLogin: account }] },
    data: { accountLogin: account, lastCheckAt: now, lastCheckAccount: account },
  });
  if (tied.count === 0)
    return {
      valid: false,
      reason: 'other_account',
      message: 'This licence is in use on another MT5 account. Contact support to move it.',
    };
  return {
    valid: true,
    product: lic.product.name,
    model: lic.product.model,
    expiresAt: lic.expiresAt?.toISOString() ?? null,
  };
}
