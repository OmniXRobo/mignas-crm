import { createHash, randomBytes } from 'node:crypto';

/** Crockford base32: no I, L, O or U, so keys read back over the phone without mistakes. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A new licence key: OMX- and 4 groups of 5 characters (100 random bits). */
export function newLicenceKey(): string {
  const bytes = randomBytes(20);
  let s = '';
  for (const b of bytes) s += ALPHABET.charAt(b & 31);
  return `OMX-${s.slice(0, 5)}-${s.slice(5, 10)}-${s.slice(10, 15)}-${s.slice(15, 20)}`;
}

/** Keys are compared without case, spaces or look-alike letters. */
export function normalizeLicenceKey(key: string): string {
  return key
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O(?!MX-)/g, '0');
}

export function licenceKeyHash(key: string): string {
  return createHash('sha256').update(normalizeLicenceKey(key)).digest('hex');
}

/** The part shown in staff lists, so a key can be recognised without being revealed. */
export function licenceKeyPrefix(key: string): string {
  return normalizeLicenceKey(key).slice(0, 9);
}

export type Period = 'monthly' | 'yearly' | 'lifetime';

/** Adds whole calendar months, keeping to the last day when the month is shorter. */
function addMonths(from: Date, months: number): Date {
  const d = new Date(from.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

/**
 * When a licence ends after paying for `period`. A renewal adds to the remaining time when the
 * licence has not run out yet; lifetime has no end.
 */
export function periodEnd(period: Period, currentEnd: Date | null, now: Date): Date | null {
  if (period === 'lifetime') return null;
  const from = currentEnd && currentEnd > now ? currentEnd : now;
  return addMonths(from, period === 'monthly' ? 1 : 12);
}
