/**
 * Ogg Opus helpers for WhatsApp voice notes. WhatsApp on phones refuses some Opus files that
 * other players accept ("This audio is no longer available"); its own voice notes carry the
 * vendor string "WhatsApp" and no comments in the OpusTags header, so ours do too.
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

/** The Ogg page checksum (CRC-32, polynomial 0x04c11db7, no reflection, initial value 0). */
export function oggCrc(bytes: Uint8Array): number {
  let crc = 0;
  for (const b of bytes) crc = ((crc << 8) ^ (CRC_TABLE[((crc >>> 24) ^ b) & 0xff] ?? 0)) >>> 0;
  return crc;
}

const ascii = (s: string): Uint8Array => new TextEncoder().encode(s);
const startsWith = (b: Uint8Array, at: number, s: string): boolean =>
  ascii(s).every((c, i) => b[at + i] === c);

/** One Ogg page: header, segment table and body, with where it starts and ends. */
function pageAt(b: Uint8Array, at: number): { end: number; headerLen: number; bodyLen: number } {
  if (at + 27 > b.length || !startsWith(b, at, 'OggS')) throw new Error('Not an Ogg page.');
  const segments = b[at + 26] ?? 0;
  const headerLen = 27 + segments;
  let bodyLen = 0;
  for (let i = 0; i < segments; i++) bodyLen += b[at + 27 + i] ?? 0;
  const end = at + headerLen + bodyLen;
  if (end > b.length) throw new Error('Truncated Ogg page.');
  return { end, headerLen, bodyLen };
}

/**
 * Replaces the OpusTags header (second page) with vendor "WhatsApp" and no comments, and
 * recomputes that page's checksum. Every other page is copied unchanged; anything that is not a
 * plain Ogg Opus stream comes back as it was.
 */
export function setOpusVendor(input: Uint8Array, vendor = 'WhatsApp'): Uint8Array {
  let first: ReturnType<typeof pageAt>;
  let second: ReturnType<typeof pageAt>;
  try {
    first = pageAt(input, 0);
    second = pageAt(input, first.end);
  } catch {
    return input;
  }
  const at = first.end;
  const body = at + second.headerLen;
  const segments = input[at + 26] ?? 0;
  // OpusTags must sit alone on its page and end there (RFC 7845 §3); anything else is left as is.
  const continues = (input[at + 5] ?? 0) & 0x01;
  const lastLacing = input[at + 27 + segments - 1] ?? 255;
  if (!startsWith(input, body, 'OpusTags') || continues || lastLacing === 255) return input;

  const v = ascii(vendor);
  const tags = new Uint8Array(8 + 4 + v.length + 4);
  tags.set(ascii('OpusTags'), 0);
  const view = new DataView(tags.buffer);
  view.setUint32(8, v.length, true);
  tags.set(v, 12);
  view.setUint32(12 + v.length, 0, true);

  const lacing: number[] = [];
  for (let n = tags.length; ; n -= 255) {
    lacing.push(Math.min(n, 255));
    if (n < 255) break;
  }
  const page = new Uint8Array(27 + lacing.length + tags.length);
  page.set(input.subarray(at, at + 26), 0);
  page[26] = lacing.length;
  page.set(lacing, 27);
  page.set(tags, 27 + lacing.length);
  new DataView(page.buffer).setUint32(22, 0, true);
  new DataView(page.buffer).setUint32(22, oggCrc(page), true);

  const out = new Uint8Array(input.length - (second.end - at) + page.length);
  out.set(input.subarray(0, at), 0);
  out.set(page, at);
  out.set(input.subarray(second.end), at + page.length);
  return out;
}
