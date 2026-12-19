import type { Readable } from 'node:stream';
import type { Response } from 'express';

/**
 * Streams a stored file. Pictures and PDFs may open in the page (PDFs in a sandbox, so they can
 * never run script against our site); everything else downloads.
 */
export function sendStoredFile(
  res: Response,
  file: {
    body: Readable;
    fileName: string;
    mimeType: string;
    contentLength?: number | undefined;
  },
  opts: { download?: boolean } = {},
): void {
  const inline =
    !opts.download && /^(image\/(jpeg|png|webp)|application\/pdf)$/.test(file.mimeType);
  const ascii = file.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  res.status(200);
  res.setHeader('Content-Type', inline ? file.mimeType : 'application/octet-stream');
  res.setHeader(
    'Content-Disposition',
    `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  if (file.contentLength !== undefined) res.setHeader('Content-Length', String(file.contentLength));
  file.body.on('error', () => res.destroy());
  file.body.pipe(res);
}

const BOM = '\uFEFF';

/** Sends generated text (e.g. "How to install") as a .txt download. */
export function sendTextFile(res: Response, fileName: string, text: string): void {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  res.status(200);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  // Windows Notepad reads UTF-8 reliably with a byte-order mark, and Arabic text needs UTF-8.
  res.send(`${BOM}${text.replace(/\r?\n/g, '\r\n')}`);
}

/** Sends a generated Excel workbook as a download. */
export function sendXlsx(res: Response, fileName: string, data: Uint8Array): void {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  res.status(200);
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Length', String(data.byteLength));
  res.end(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
}
