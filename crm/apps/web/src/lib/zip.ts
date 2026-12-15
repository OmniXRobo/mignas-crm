/**
 * Reads chosen text files out of a ZIP archive in the browser, without uploading it and without a
 * library: the central directory is read from the end of the file, and only the wanted entries
 * are read and inflated (with the browser's own DecompressionStream). Platform data exports
 * (Facebook "Download your information", LinkedIn "Get a copy of your data") arrive as ZIP files
 * that can be several gigabytes with photos, so only the small text files are ever read.
 */
export interface ZipText {
  name: string;
  text: string;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

async function bytes(file: Blob, from: number, to: number): Promise<DataView> {
  const buf = await file.slice(Math.max(0, from), Math.max(0, to)).arrayBuffer();
  return new DataView(buf);
}

async function inflate(data: Blob): Promise<Uint8Array> {
  const stream = data.stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** True when the file starts like a ZIP archive. */
export async function isZip(file: Blob): Promise<boolean> {
  if (file.size < 22) return false;
  const v = await bytes(file, 0, 4);
  return v.getUint32(0, true) === LOCAL;
}

/**
 * The text of every entry whose path `want` accepts, up to `maxEach` bytes each. Throws a plain
 * Error when the archive cannot be read (damaged, ZIP64 or encrypted).
 */
export async function readZipTexts(
  file: Blob,
  want: (path: string) => boolean,
  maxEach = 20 * 1024 * 1024,
): Promise<ZipText[]> {
  // End of central directory: in the last 64 KiB + 22 bytes.
  const tailFrom = Math.max(0, file.size - 65_557);
  const tail = await bytes(file, tailFrom, file.size);
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip');
  const count = tail.getUint16(eocd + 10, true);
  const dirSize = tail.getUint32(eocd + 12, true);
  const dirOffset = tail.getUint32(eocd + 16, true);
  if (dirOffset === 0xffffffff || count === 0xffff) throw new Error('zip64');
  const dir = await bytes(file, dirOffset, dirOffset + dirSize);
  const decoder = new TextDecoder();
  const out: ZipText[] = [];
  let p = 0;
  for (let n = 0; n < count && p + 46 <= dir.byteLength; n++) {
    if (dir.getUint32(p, true) !== CENTRAL) throw new Error('damaged');
    const flags = dir.getUint16(p + 8, true);
    const method = dir.getUint16(p + 10, true);
    const compressed = dir.getUint32(p + 20, true);
    const size = dir.getUint32(p + 24, true);
    const nameLen = dir.getUint16(p + 28, true);
    const extraLen = dir.getUint16(p + 30, true);
    const commentLen = dir.getUint16(p + 32, true);
    const local = dir.getUint32(p + 42, true);
    const name = decoder.decode(new Uint8Array(dir.buffer, dir.byteOffset + p + 46, nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/') || !want(name) || size > maxEach || flags & 1) continue;
    const head = await bytes(file, local, local + 30);
    if (head.getUint32(0, true) !== LOCAL) continue;
    const start = local + 30 + head.getUint16(26, true) + head.getUint16(28, true);
    const raw = file.slice(start, start + compressed);
    let data: Uint8Array;
    if (method === 0) data = new Uint8Array(await raw.arrayBuffer());
    else if (method === 8) data = await inflate(raw);
    else continue;
    out.push({ name, text: decoder.decode(data) });
  }
  return out;
}
