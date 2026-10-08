import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * AES-256-GCM envelope encryption for sensitive fields (TOTP secrets, passport numbers, tokens, pay).
 *
 * Each value gets a fresh 256-bit data key (DEK). The DEK is wrapped with a key-encryption key
 * (KEK) from the keyring, which lives outside the database (env / sops file on the host).
 * Rotation: add a new KEK id, make it active; old ids stay readable until re-encrypted.
 *
 * Layout: [format=1][kekId u16][dekIv 12][dekTag 16][wrappedDek 32][iv 12][tag 16][ciphertext...]
 * `context` is bound as AAD so a ciphertext copied to another row or column fails to decrypt.
 */
const FORMAT = 1;
const IV = 12;
const TAG = 16;
const KEY = 32;

export interface Keyring {
  activeId: number;
  keys: ReadonlyMap<number, Buffer>;
}

/** Parse `1:base64,2:base64` plus the active id. Throws on anything malformed. */
export function parseKeyring(spec: string, activeId: number): Keyring {
  const keys = new Map<number, Buffer>();
  for (const part of spec
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const idx = part.indexOf(':');
    const id = Number(part.slice(0, idx));
    const key = Buffer.from(part.slice(idx + 1), 'base64');
    if (!Number.isInteger(id) || id < 1 || id > 65535)
      throw new Error(`Invalid key id in keyring: ${part.slice(0, idx)}`);
    if (key.length !== KEY)
      throw new Error(`Key ${id} must be 32 bytes (base64), got ${key.length}`);
    keys.set(id, key);
  }
  if (!keys.has(activeId)) throw new Error(`Active key id ${activeId} is not in the keyring`);
  return { activeId, keys };
}

function gcmEncrypt(
  key: Buffer,
  plaintext: Buffer,
  aad: Buffer,
): { iv: Buffer; tag: Buffer; ct: Buffer } {
  const iv = randomBytes(IV);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), ct };
}

function gcmDecrypt(key: Buffer, iv: Buffer, tag: Buffer, ct: Buffer, aad: Buffer): Buffer {
  // The tag is always 16 bytes; fixing its length stops a shortened tag from being accepted.
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

export function encryptField(keyring: Keyring, plaintext: string, context: string): Buffer {
  const kek = keyring.keys.get(keyring.activeId);
  if (!kek) throw new Error('Active key missing');
  const aad = Buffer.from(context, 'utf8');
  const dek = randomBytes(KEY);
  const wrapped = gcmEncrypt(kek, dek, aad);
  const body = gcmEncrypt(dek, Buffer.from(plaintext, 'utf8'), aad);
  const header = Buffer.alloc(3);
  header.writeUInt8(FORMAT, 0);
  header.writeUInt16BE(keyring.activeId, 1);
  return Buffer.concat([header, wrapped.iv, wrapped.tag, wrapped.ct, body.iv, body.tag, body.ct]);
}

export function decryptField(keyring: Keyring, blob: Uint8Array, context: string): string {
  const buf = Buffer.from(blob);
  if (buf.length < 3 + IV + TAG + KEY + IV + TAG) throw new Error('Ciphertext too short');
  if (buf.readUInt8(0) !== FORMAT) throw new Error('Unknown ciphertext format');
  const kek = keyring.keys.get(buf.readUInt16BE(1));
  if (!kek) throw new Error(`Key ${buf.readUInt16BE(1)} not in keyring`);
  const aad = Buffer.from(context, 'utf8');
  let o = 3;
  const take = (n: number): Buffer => buf.subarray(o, (o += n));
  const dek = gcmDecrypt(kek, take(IV), take(TAG), take(KEY), aad);
  const iv = take(IV);
  const tag = take(TAG);
  return gcmDecrypt(dek, iv, tag, buf.subarray(o), aad).toString('utf8');
}

/** Key id a ciphertext was wrapped with; used by the re-encryption job during rotation. */
export function keyIdOf(blob: Uint8Array): number {
  return Buffer.from(blob).readUInt16BE(1);
}
