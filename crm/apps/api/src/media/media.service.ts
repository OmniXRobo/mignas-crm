import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

  /** Runs a tool to completion; rejects with its error output. ENOENT means it is not installed. */
  private run(cmd: string, args: string[], timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
      p.stdout.on('data', (c: Buffer) => out.push(c));
      p.stderr.on('data', (c: Buffer) => err.push(c));
      p.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      p.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(Buffer.concat(out).toString());
        else
          reject(
            new Error(Buffer.concat(err).toString().trim().slice(0, 300) || `code ${String(code)}`),
          );
      });
    });
  }

  /**
   * A video every publishing platform takes (ADR 0061): H.264 video and AAC sound in an MP4 file
   * that starts playing before it has fully downloaded. Phone videos (iPhone MOV, HEVC, WebM…)
   * are converted; a file that already fits is kept as it is. Null when the server has no ffmpeg,
   * so the caller can fall back to accepting MP4 files only.
   */
  async webVideo(input: Uint8Array): Promise<{ bytes: Uint8Array; converted: boolean } | null> {
    const ffprobe = this.env.FFMPEG_PATH.replace(/ffmpeg(\.exe)?$/, 'ffprobe$1');
    const dir = await mkdtemp(join(tmpdir(), 'fd-video-'));
    const src = join(dir, 'in');
    const out = join(dir, 'out.mp4');
    try {
      await writeFile(src, input);
      let info: { streams?: { codec_type?: string; codec_name?: string }[] };
      try {
        info = JSON.parse(
          await this.run(
            ffprobe,
            ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'json', src],
            60_000,
          ),
        ) as typeof info;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        // An MP4 that ffprobe cannot read is kept as before (the platform judges it); any other
        // unreadable video is refused with a clear reason.
        const ftyp = Buffer.from(input.subarray(4, 8)).toString('latin1') === 'ftyp';
        const qt = Buffer.from(input.subarray(8, 12)).toString('latin1') === 'qt  ';
        if (ftyp && !qt) return { bytes: input, converted: false };
        throw Problem.validation([
          {
            path: 'file',
            message:
              'This video could not be read. It may be damaged; upload an MP4 or iPhone MOV video.',
          },
        ]);
      }
      const streams = info.streams ?? [];
      const video = streams.find((x) => x.codec_type === 'video');
      const audio = streams.find((x) => x.codec_type === 'audio');
      if (!video)
        throw Problem.validation([{ path: 'file', message: 'This file has no video in it.' }]);
      const brand = Buffer.from(input.subarray(8, 12)).toString('latin1');
      const fits =
        video.codec_name === 'h264' &&
        (!audio || audio.codec_name === 'aac') &&
        brand !== 'qt  ' &&
        Buffer.from(input.subarray(4, 8)).toString('latin1') === 'ftyp';
      if (fits) return { bytes: input, converted: false };
      try {
        await this.run(
          this.env.FFMPEG_PATH,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-i',
            src,
            '-map',
            '0:v:0',
            '-map',
            '0:a:0?',
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '23',
            '-pix_fmt',
            'yuv420p',
            '-vf',
            'scale=trunc(iw/2)*2:trunc(ih/2)*2',
            '-c:a',
            'aac',
            '-b:a',
            '128k',
            '-movflags',
            '+faststart',
            '-y',
            out,
          ],
          15 * 60_000,
        );
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw Problem.validation([
          {
            path: 'file',
            message: `This video could not be converted to MP4 (${(e as Error).message.slice(0, 160)}).`,
          },
        ]);
      }
      return { bytes: new Uint8Array(await readFile(out)), converted: true };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** A photo sharp cannot read (iPhone HEIC) as a JPEG, through ffmpeg; null when it cannot. */
  async photoToJpeg(input: Uint8Array): Promise<Uint8Array | null> {
    const dir = await mkdtemp(join(tmpdir(), 'fd-photo-'));
    const src = join(dir, 'in');
    const out = join(dir, 'out.jpg');
    try {
      await writeFile(src, input);
      await this.run(
        this.env.FFMPEG_PATH,
        ['-hide_banner', '-loglevel', 'error', '-i', src, '-frames:v', '1', '-q:v', '2', '-y', out],
        120_000,
      );
      return new Uint8Array(await readFile(out));
    } catch {
      return null;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
