import { xCaptionProblem } from '@flydesk/shared';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { libraryPhoto } from './ai.js';
import { failureKind, holdKindForError, isRateLimited, retryAfter } from './failures.js';
import { SocialApiError } from './http.js';
import { signInStatus } from './sign-in.js';
import { nextFreeSlot, postFingerprint } from './slots.js';

/** The posting fixes of ADR 0074, rule by rule. */
const meta = (code: number, subcode: number | null = null, status = 400) =>
  new SocialApiError('Meta answered', status, code === 190, {
    code,
    subcode,
    type: null,
    fbtraceId: null,
  });
const MIN = 60_000;
const NOW = new Date('2026-03-10T08:00:00Z');

describe('free slots', () => {
  const at = NOW.getTime();
  it('keeps a free time and moves a taken one past the gap', () => {
    expect(nextFreeSlot(at, [], MIN)).toBe(at);
    expect(nextFreeSlot(at, [at + MIN], MIN)).toBe(at);
    expect(nextFreeSlot(at, [at + 30_000], MIN)).toBe(at + 90_000);
    expect(nextFreeSlot(at, [at - 30_000], MIN)).toBe(at + 30_000);
  });
  it('walks past a row of posts, and gives up when nothing is free', () => {
    const row = [0, 1, 2, 3].map((i) => at + i * MIN);
    expect(nextFreeSlot(at, row, MIN)).toBe(at + 4 * MIN);
    expect(nextFreeSlot(at, row, MIN, at + 2 * MIN)).toBeNull();
  });
});

describe('the same post', () => {
  it('ignores spacing, case and file order, and not a changed file', () => {
    const a = postFingerprint('New villas  in Dubai', ['a', 'b']);
    expect(postFingerprint(' new villas in dubai\n', ['b', 'a'])).toBe(a);
    expect(postFingerprint('New villas in Dubai', ['a', 'c'])).not.toBe(a);
    expect(postFingerprint('New flats in Dubai', ['a', 'b'])).not.toBe(a);
  });
});

describe('failures', () => {
  it('tells a passing problem from a bad post and a blocked account', () => {
    expect(failureKind(meta(9007))).toBe('transient');
    expect(failureKind(meta(2, null, 500))).toBe('transient');
    expect(failureKind(meta(100))).toBe('content');
    expect(failureKind(meta(368))).toBe('account');
    expect(holdKindForError(meta(9007))).toBeNull();
    expect(holdKindForError(meta(190))).toBe('token_expired');
    expect(holdKindForError(meta(10))).toBe('permission');
    expect(isRateLimited(meta(9))).toBe(true);
  });
  it('tries a passing problem longer than an unclear one', () => {
    const busy = meta(2, null, 500);
    expect(retryAfter(busy, 1, NOW)?.getTime()).toBe(NOW.getTime() + MIN);
    expect(retryAfter(busy, 5, NOW)?.getTime()).toBe(NOW.getTime() + 30 * MIN);
    expect(retryAfter(busy, 6, NOW)).toBeNull();
    expect(retryAfter(new SocialApiError('Could not reach Meta: x'), 3, NOW)).toBeNull();
  });
});

describe('X length', () => {
  it('allows 280, blocks 281 and says by how much', () => {
    expect(xCaptionProblem('a'.repeat(280), { threads: false })).toBeNull();
    expect(xCaptionProblem('a'.repeat(281), { threads: false })).toContain('Shorten it by 1');
  });
  it('counts a link as 23 and an emoji as 2', () => {
    const link = `https://example.com/${'x'.repeat(100)}`;
    expect(xCaptionProblem(`${'a'.repeat(256)} ${link}`, { threads: false })).toBeNull();
    expect(xCaptionProblem(`${'a'.repeat(257)} ${link}`, { threads: false })).not.toBeNull();
    expect(xCaptionProblem(`${'a'.repeat(278)}🏙️`, { threads: false })).toBeNull();
    expect(xCaptionProblem(`${'a'.repeat(279)}🏙️`, { threads: false })).not.toBeNull();
  });
  it('lets a chosen thread be longer', () => {
    expect(xCaptionProblem('word '.repeat(100), { threads: true })).toBeNull();
  });
});

describe('sign-in warnings', () => {
  const row = {
    enabled: true,
    credentialsEnc: new Uint8Array([1]),
    tokenExpiresAt: new Date(NOW.getTime() + 30 * MIN),
    signInExpiresAt: null as Date | null,
    lastError: null,
  };
  it('does not take YouTube’s hourly token for the end of the sign-in', () => {
    expect(signInStatus({ ...row, platform: 'youtube' }, NOW).state).toBe('unknown');
  });
  it('warns before a known end and says when it has passed', () => {
    const end = (days: number) => new Date(NOW.getTime() + days * 86_400_000);
    const at = (days: number) =>
      signInStatus({ ...row, platform: 'youtube', signInExpiresAt: end(days) }, NOW).state;
    expect(at(5)).toBe('ok');
    expect(at(1)).toBe('expiring');
    expect(at(-1)).toBe('expired');
  });
});

describe('photo uploads', () => {
  const image = () =>
    sharp({ create: { width: 40, height: 30, channels: 3, background: '#336699' } });
  it('accepts JPEG, WebP and AVIF, and turns each into a JPEG', async () => {
    for (const bytes of [
      await image().jpeg({ progressive: true }).toBuffer(),
      await image().webp().toBuffer(),
      await image().webp({ lossless: true }).toBuffer(),
      await image().avif().toBuffer(),
    ]) {
      const out = await libraryPhoto(bytes);
      expect((await sharp(out.bytes).metadata()).format).toBe('jpeg');
    }
  });
  it('accepts a JPEG with extra bytes after its end, as some phones write', async () => {
    const jpeg = await image().jpeg().toBuffer();
    await expect(libraryPhoto(Buffer.concat([jpeg, Buffer.alloc(64, 7)]))).resolves.toBeTruthy();
  });
  it('says what is wrong with a file that is cut off or not a photo', async () => {
    const jpeg = await sharp({
      create: {
        width: 800,
        height: 800,
        channels: 3,
        background: '#fff',
        noise: { type: 'gaussian', mean: 120, sigma: 40 },
      },
    })
      .jpeg()
      .toBuffer();
    await expect(libraryPhoto(jpeg.subarray(0, jpeg.length / 3))).rejects.toThrow(/damaged/i);
    await expect(libraryPhoto(Buffer.from('not a photo'))).rejects.toThrow(/photo|JPEG/i);
  });
});
