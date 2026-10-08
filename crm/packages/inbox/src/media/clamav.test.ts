import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { scanWithClamd } from './clamav.js';

let server: Server | undefined;

/** A stand-in clamd: reads the INSTREAM framing and answers like the real one. */
function fakeClamd(answer: (payload: Buffer) => string): Promise<number> {
  server = createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on('data', (c: Buffer) => {
      buf = Buffer.concat([buf, c]);
      const cmd = 'zINSTREAM\0';
      if (buf.length < cmd.length) return;
      let off = cmd.length;
      const parts: Buffer[] = [];
      for (;;) {
        if (buf.length < off + 4) return;
        const len = buf.readUInt32BE(off);
        if (len === 0) break;
        if (buf.length < off + 4 + len) return;
        parts.push(buf.subarray(off + 4, off + 4 + len));
        off += 4 + len;
      }
      socket.end(`${answer(Buffer.concat(parts))}\0`);
    });
  });
  return new Promise((resolve) => {
    server?.listen(0, '127.0.0.1', () => {
      resolve((server?.address() as AddressInfo).port);
    });
  });
}

afterEach(() => {
  server?.close();
});

describe('scanWithClamd', () => {
  it('sends the whole file in chunks and reads a clean answer', async () => {
    const data = Buffer.alloc(200_000, 7);
    let seen = 0;
    const port = await fakeClamd((p) => {
      seen = p.length;
      return 'stream: OK';
    });
    await expect(scanWithClamd('127.0.0.1', port, data)).resolves.toEqual({ clean: true });
    expect(seen).toBe(200_000);
  });

  it('reports the signature of an infected file', async () => {
    const port = await fakeClamd(() => 'stream: Eicar-Test-Signature FOUND');
    await expect(scanWithClamd('127.0.0.1', port, Buffer.from('x'))).resolves.toEqual({
      clean: false,
      signature: 'Eicar-Test-Signature',
    });
  });

  it('throws when clamd is not there, so the caller never treats the file as clean', async () => {
    await expect(scanWithClamd('127.0.0.1', 1, Buffer.from('x'))).rejects.toThrow();
  });
});
