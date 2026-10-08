import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Meta signs every webhook with HMAC-SHA256 of the raw body, keyed with the App Secret, and sends
 * it as `X-Hub-Signature-256: sha256=<hex>`. Must be checked against the exact bytes received.
 */
export function verifyMetaSignature(
  rawBody: Uint8Array,
  header: string | undefined,
  appSecret: string,
): boolean {
  if (!header?.startsWith('sha256=')) return false;
  const given = Buffer.from(header.slice('sha256='.length), 'hex');
  const expected = createHmac('sha256', appSecret).update(rawBody).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function signMetaPayload(rawBody: Uint8Array | string, appSecret: string): string {
  return `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
}
