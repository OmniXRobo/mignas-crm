import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, hotp, otpauthUrl, timeStep, verifyTotp } from './totp.js';

// RFC 6238 Appendix B test vectors (SHA1, secret "12345678901234567890"), truncated to 6 digits.
const SECRET = Buffer.from('12345678901234567890');
const VECTORS: [number, string][] = [
  [59, '287082'],
  [1111111109, '081804'],
  [1111111111, '050471'],
  [1234567890, '005924'],
  [2000000000, '279037'],
];

describe('TOTP', () => {
  it.each(VECTORS)('matches RFC 6238 at T=%i', (t, code) => {
    expect(hotp(SECRET, timeStep(t * 1000))).toBe(code);
  });

  it('round-trips base32', () => {
    expect(base32Decode(base32Encode(SECRET)).equals(SECRET)).toBe(true);
  });

  it('accepts ±1 step drift and rejects replay of the same step', () => {
    const b32 = base32Encode(SECRET);
    const now = 1234567890 * 1000;
    const step = verifyTotp(b32, '005924', { nowMs: now + 30_000 });
    expect(step).toBe(timeStep(now));
    expect(verifyTotp(b32, '005924', { nowMs: now, lastUsedStep: step })).toBeNull();
    expect(verifyTotp(b32, '005924', { nowMs: now + 120_000 })).toBeNull();
    expect(verifyTotp(b32, 'abc123', { nowMs: now })).toBeNull();
  });

  it('builds an otpauth URL authenticator apps accept', () => {
    const url = otpauthUrl('JBSWY3DPEHPK3PXP', 'sara@example.com', 'Test CRM');
    expect(url).toMatch(
      /^otpauth:\/\/totp\/Test%20CRM%3Asara%40example\.com\?secret=JBSWY3DPEHPK3PXP&issuer=Test\+CRM/,
    );
  });
});
