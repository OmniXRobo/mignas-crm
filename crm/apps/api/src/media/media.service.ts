import { spawn } from 'node:child_process';
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ObjectStore, scanWithClamd } from '@flydesk/inbox';
import { ENV, type Env } from '../config/env.js';
import { Problem } from '../common/problem.js';
import { setOpusVendor } from './ogg-vendor.js';

/**
 * Chat files: private storage (MinIO), the virus scanner, and voice-note conversion. Without
 * storage settings, file features answer "not configured" instead of pretending to work.
 */
@Injectable()
export class MediaService implements OnModuleDestroy {
  private readonly store: ObjectStore | null;

  constructor(@Inject(ENV) private readonly env: Env) {
    this.store =
      env.S3_ENDPOINT && env.S3_ACCESS_KEY && env.S3_SECRET_KEY
        ? new ObjectStore({
            endpoint: env.S3_ENDPOINT,
            region: env.S3_REGION,
            accessKey: env.S3_ACCESS_KEY,
            secretKey: env.S3_SECRET_KEY,
            bucket: env.S3_MEDIA_BUCKET,
          })
        : null;
  }

  onModuleDestroy(): void {
    this.store?.destroy();
  }

  get configured(): boolean {
    return this.store !== null;
  }

  storage(): ObjectStore {
    if (!this.store) throw Problem.notConfigured('File storage is not set up on this server.');
    return this.store;
  }

  /** Refuses infected files; when a scanner is configured and unreachable, refuses too (fail closed). */
  async scan(bytes: Uint8Array): Promise<void> {
    if (!this.env.CLAMAV_HOST) return;
    let result;
    try {
      result = await scanWithClamd(this.env.CLAMAV_HOST, this.env.CLAMAV_PORT, bytes);
    } catch {
      throw Problem.notConfigured('The virus scanner is not answering. Try again in a minute.');
    }
    if (!result.clean)
      throw Problem.validation([
        { path: 'file', message: `The virus scanner blocked this file (${result.signature}).` },
      ]);
  }

  /**
   * Browser recordings (WebM or Ogg) → mono Ogg Opus, which WhatsApp shows as a voice message
   * (Meta: "Voice messages require .ogg files encoded with the OPUS codec", mono only). Encoded
   * like WhatsApp's own voice notes (16 kHz speech Opus, vendor "WhatsApp", no tags): iPhones
   * showed "This audio is no longer available" for the 48 kHz files ffmpeg makes by default.
   */
  toVoiceNote(input: Uint8Array): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
      const ff = spawn(
        this.env.FFMPEG_PATH,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          'pipe:0',
          '-vn',
          '-map_metadata',
          '-1',
          '-ac',
          '1',
          '-ar',
          '16000',
          '-c:a',
          'libopus',
          '-application',
          'voip',
          '-b:a',
          '24k',
          '-f',
          'ogg',
          'pipe:1',
        ],
        { stdio: ['pipe', 'pipe', 'pipe'] },
      );
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      const timer = setTimeout(() => ff.kill('SIGKILL'), 60_000);
      ff.stdout.on('data', (c: Buffer) => out.push(c));
      ff.stderr.on('data', (c: Buffer) => err.push(c));
      ff.on('error', () => {
        clearTimeout(timer);
        reject(Problem.notConfigured('Voice messages need ffmpeg on the server.'));
      });
      ff.on('close', (code) => {
        clearTimeout(timer);
        const bytes = Buffer.concat(out);
        if (code === 0 && bytes.byteLength > 0) resolve(setOpusVendor(new Uint8Array(bytes)));
        else
          reject(
            Problem.validation([
              {
                path: 'file',
                message: `This recording could not be converted (${Buffer.concat(err).toString().trim().slice(0, 200) || `code ${String(code)}`}).`,
              },
            ]),
          );
      });
      ff.stdin.on('error', () => undefined);
      ff.stdin.end(Buffer.from(input));
    });
  }
}
