import {
  SIGNATURE_IMAGE_SHOW_MAX_WIDTH,
  type SIGNATURE_IMAGE_TYPES,
  type SignatureImageView,
} from '@flydesk/shared';

export interface ImageInfo {
  contentType: (typeof SIGNATURE_IMAGE_TYPES)[number];
  width: number;
  height: number;
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** JPEG start-of-frame markers: each carries the height and width. */
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

/**
 * What a signature picture really is, from its bytes (never from the name or the type the browser
 * sent): a PNG or JPEG and its size in pixels, or null for anything else.
 */
export function readImageInfo(buf: Buffer): ImageInfo | null {
  if (
    buf.length >= 24 &&
    buf.subarray(0, 8).equals(PNG) &&
    buf.toString('latin1', 12, 16) === 'IHDR'
  )
    return { contentType: 'image/png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1] ?? 0;
    // Fill bytes, and markers that stand alone without a length.
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return null;
    if (SOF.has(marker)) {
      if (i + 9 > buf.length) return null;
      return {
        contentType: 'image/jpeg',
        height: buf.readUInt16BE(i + 5),
        width: buf.readUInt16BE(i + 7),
      };
    }
    i += 2 + len;
  }
  return null;
}

/** The size it is shown at in mail: at most SIGNATURE_IMAGE_SHOW_MAX_WIDTH wide, in proportion. */
export function showSize(width: number, height: number): { showWidth: number; showHeight: number } {
  const showWidth = Math.min(width, SIGNATURE_IMAGE_SHOW_MAX_WIDTH);
  return { showWidth, showHeight: Math.max(1, Math.round((height * showWidth) / width)) };
}

export function signatureImageView(row: {
  signatureImageSize: number | null;
  signatureImageType: string | null;
  signatureImageWidth: number | null;
  signatureImageHeight: number | null;
  signatureImageUpdatedAt: Date | null;
}): SignatureImageView | null {
  if (
    !row.signatureImageSize ||
    !row.signatureImageType ||
    !row.signatureImageWidth ||
    !row.signatureImageHeight ||
    !row.signatureImageUpdatedAt
  )
    return null;
  return {
    contentType: row.signatureImageType as ImageInfo['contentType'],
    width: row.signatureImageWidth,
    height: row.signatureImageHeight,
    ...showSize(row.signatureImageWidth, row.signatureImageHeight),
    size: row.signatureImageSize,
    updatedAt: row.signatureImageUpdatedAt.toISOString(),
  };
}

/** The message body as HTML with the picture under the signature text, or at the end without it. */
export function bodyWithSignatureImage(
  body: string,
  signature: string,
  img: string,
  textToHtml: (text: string) => string,
): string {
  const block = signature ? `-- \n${signature}` : '';
  const at = block ? body.indexOf(block) : -1;
  if (at < 0) return `${textToHtml(body)}${img}`;
  const end = at + block.length;
  const after = body.slice(end).replace(/^\n/, '');
  return `${textToHtml(body.slice(0, end))}${img}${after ? textToHtml(after) : ''}`;
}
