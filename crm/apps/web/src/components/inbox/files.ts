import { baseMime, mediaKindFor, type MediaCheck, WA_MEDIA_RULES } from '@flydesk/shared';

/** Where the API streams a stored chat file. */
export function fileUrl(id: string, download = false): string {
  return `/api/v1/inbox/files/${id}${download ? '?download=1' : ''}`;
}

export function formatSize(bytes: number | null | undefined, locale: string): string {
  if (!bytes) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: v < 10 && i > 0 ? 1 : 0 }).format(v)} ${units[i] ?? ''}`;
}

const MAX_SIDE = 2560;

/**
 * Photos WhatsApp would refuse (HEIC-free formats like WebP or GIF, or over 5 MB) are redrawn as
 * JPEG in the browser, the way WhatsApp itself compresses photos. Others pass unchanged.
 */
export async function prepareImage(file: File): Promise<File> {
  const mime = baseMime(file.type);
  const ok = (WA_MEDIA_RULES.image.mimes as readonly string[]).includes(mime);
  if (ok && file.size <= WA_MEDIA_RULES.image.maxBytes) return file;
  if (!mime.startsWith('image/')) return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file;
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return file;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const quality of [0.85, 0.7, 0.55]) {
    const blob = await new Promise<Blob | null>((r) => {
      canvas.toBlob(r, 'image/jpeg', quality);
    });
    if (blob && blob.size <= WA_MEDIA_RULES.image.maxBytes) {
      const name = file.name.replace(/\.[^.]+$/, '') || 'photo';
      return new File([blob], `${name}.jpg`, { type: 'image/jpeg' });
    }
  }
  return file;
}

/** Browsers sometimes leave `type` empty; guess common ones from the extension. */
export function mimeOf(file: File): string {
  if (file.type) return file.type;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const byExt: Record<string, string> = {
    pdf: 'application/pdf',
    txt: 'text/plain',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    amr: 'audio/amr',
    ogg: 'audio/ogg',
    mp4: 'video/mp4',
    '3gp': 'video/3gpp',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
  };
  return byExt[ext] ?? 'application/octet-stream';
}

export function checkFile(file: File): MediaCheck {
  return mediaKindFor(mimeOf(file), file.size);
}

export const ACCEPT = {
  media: 'image/jpeg,image/png,image/webp,image/gif,video/mp4,video/3gpp',
  document: [...WA_MEDIA_RULES.document.mimes, '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt'].join(
    ',',
  ),
  audio: [...WA_MEDIA_RULES.audio.mimes, '.mp3,.m4a,.aac,.amr,.ogg'].join(','),
};
