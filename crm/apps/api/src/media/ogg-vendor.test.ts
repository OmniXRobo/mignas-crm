import { describe, expect, it } from 'vitest';
import { oggCrc, setOpusVendor } from './ogg-vendor.js';

const ascii = (s: string): Uint8Array => new TextEncoder().encode(s);

/** One Ogg page holding one packet, with a valid checksum. */
function page(seq: number, packet: Uint8Array, headerType = 0): Uint8Array {
  const lacing: number[] = [];
  for (let n = packet.length; ; n -= 255) {
    lacing.push(Math.min(n, 255));
    if (n < 255) break;
  }
  const p = new Uint8Array(27 + lacing.length + packet.length);
  p.set(ascii('OggS'), 0);
  p[5] = headerType;
  const v = new DataView(p.buffer);
  v.setUint32(14, 0x1234, true);
  v.setUint32(18, seq, true);
  p[26] = lacing.length;
  p.set(lacing, 27);
  p.set(packet, 27 + lacing.length);
  v.setUint32(22, oggCrc(p), true);
  return p;
}

function opusTags(vendor: string, comments: string[]): Uint8Array {
  const parts = [ascii('OpusTags')];
  const u32 = (n: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n, true);
    return b;
  };
  parts.push(u32(vendor.length), ascii(vendor), u32(comments.length));
  for (const c of comments) parts.push(u32(c.length), ascii(c));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const concat = (...xs: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(xs.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of xs) {
    out.set(x, at);
    at += x.length;
  }
  return out;
};

/** Splits a stream into pages and checks every checksum. */
function pages(b: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let at = 0; at < b.length;) {
    const segs = b[at + 26] ?? 0;
    let len = 27 + segs;
    for (let i = 0; i < segs; i++) len += b[at + 27 + i] ?? 0;
    const p = b.slice(at, at + len);
    const stored = new DataView(p.buffer).getUint32(22, true);
    new DataView(p.buffer).setUint32(22, 0, true);
    expect(oggCrc(p)).toBe(stored);
    out.push(b.subarray(at, at + len));
    at += len;
  }
  return out;
}

describe('setOpusVendor', () => {
  const head = page(
    0,
    concat(ascii('OpusHead'), new Uint8Array([1, 1, 0x38, 1, 0x80, 0x3e, 0, 0, 0, 0, 0])),
    2,
  );
  const audio = page(2, new Uint8Array(300).fill(7));

  it('writes vendor "WhatsApp" with no comments and keeps the other pages', () => {
    const tags = page(
      1,
      opusTags('Lavf61.7.100', ['encoder=Lavc61 libopus', 'title=x'.repeat(60)]),
    );
    const out = setOpusVendor(concat(head, tags, audio));
    const [p0, p1, p2] = pages(out);
    expect(p0).toEqual(head);
    expect(p2).toEqual(audio);
    expect(p1?.subarray(27 + (p1[26] ?? 0))).toEqual(opusTags('WhatsApp', []));
    expect(p1?.subarray(4, 22)).toEqual(tags.subarray(4, 22));
  });

  it('leaves files it does not understand unchanged', () => {
    const notTags = page(1, ascii('Something'));
    const input = concat(head, notTags, audio);
    expect(setOpusVendor(input)).toBe(input);
    const riff = ascii('RIFF....');
    expect(setOpusVendor(riff)).toBe(riff);
  });
});
