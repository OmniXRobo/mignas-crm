import { connect } from 'node:net';

export type ScanResult = { clean: true } | { clean: false; signature: string };

/**
 * Scans bytes with ClamAV's clamd over TCP (INSTREAM). Throws when clamd cannot be reached or
 * answers something unexpected, so the caller can retry instead of treating the file as clean.
 */
export function scanWithClamd(
  host: string,
  port: number,
  data: Uint8Array,
  timeoutMs = 60_000,
): Promise<ScanResult> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    const chunks: Buffer[] = [];
    socket.setTimeout(timeoutMs, () => {
      socket.destroy(new Error('clamd timed out'));
    });
    socket.on('error', reject);
    socket.on('data', (c: Buffer) => chunks.push(c));
    socket.on('end', () => {
      const reply = Buffer.concat(chunks).toString('utf8').replace(/\0/g, '').trim();
      if (reply.endsWith('OK')) resolve({ clean: true });
      else if (reply.endsWith('FOUND'))
        resolve({
          clean: false,
          signature: reply.replace(/^stream:\s*/, '').replace(/\s*FOUND$/, ''),
        });
      else reject(new Error(`clamd: ${reply || 'no answer'}`));
    });
    socket.on('connect', () => {
      socket.write('zINSTREAM\0');
      const CHUNK = 64 * 1024;
      for (let i = 0; i < data.byteLength; i += CHUNK) {
        const part = data.subarray(i, Math.min(i + CHUNK, data.byteLength));
        const len = Buffer.alloc(4);
        len.writeUInt32BE(part.byteLength);
        socket.write(len);
        socket.write(part);
      }
      socket.end(Buffer.alloc(4));
    });
  });
}
