import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptField, encryptField, keyIdOf, parseKeyring } from './crypto.js';

const k1 = randomBytes(32).toString('base64');
const k2 = randomBytes(32).toString('base64');

describe('field encryption', () => {
  const ring = parseKeyring(`1:${k1}`, 1);

  it('round-trips and never repeats ciphertext', () => {
    const a = encryptField(ring, 'P1234567', 'passport.number:abc');
    const b = encryptField(ring, 'P1234567', 'passport.number:abc');
    expect(a.equals(b)).toBe(false);
    expect(decryptField(ring, a, 'passport.number:abc')).toBe('P1234567');
  });

  it('rejects a ciphertext moved to another row (context mismatch)', () => {
    const c = encryptField(ring, 'secret', 'mfa_totp.secret:user-1');
    expect(() => decryptField(ring, c, 'mfa_totp.secret:user-2')).toThrow();
  });

  it('rejects tampering', () => {
    const c = encryptField(ring, 'secret', 'ctx');
    c[c.length - 1] = (c[c.length - 1] ?? 0) ^ 1;
    expect(() => decryptField(ring, c, 'ctx')).toThrow();
  });

  it('supports key rotation: old ciphertexts stay readable', () => {
    const old = encryptField(ring, 'v1', 'ctx');
    const rotated = parseKeyring(`1:${k1},2:${k2}`, 2);
    const fresh = encryptField(rotated, 'v2', 'ctx');
    expect(keyIdOf(old)).toBe(1);
    expect(keyIdOf(fresh)).toBe(2);
    expect(decryptField(rotated, old, 'ctx')).toBe('v1');
    expect(decryptField(rotated, fresh, 'ctx')).toBe('v2');
  });

  it('validates the keyring', () => {
    expect(() => parseKeyring('1:c2hvcnQ=', 1)).toThrow(/32 bytes/);
    expect(() => parseKeyring(`1:${k1}`, 2)).toThrow(/Active key/);
  });
});
