import { describe, expect, it } from 'vitest';
import {
  aiImageSizeSchema,
  formatSpec,
  formatsFor,
  mediaProblem,
  parseImageSize,
  PLATFORM_FORMATS,
  resolvePostType,
} from './social-formats.js';
import { socialContentPatchSchema } from './social-library.js';
import { taskUpdateSchema } from './workspace.js';
import { poolPatchSchema } from './lead-routing.js';

describe('post formats per platform (ADR 0062)', () => {
  it('offers only what each platform supports', () => {
    expect(formatSpec('linkedin', 'story')).toBeNull();
    expect(formatSpec('linkedin', 'reel')).toBeNull();
    expect(formatSpec('instagram', 'text')).toBeNull();
    expect(formatSpec('facebook', 'reel')?.support).toBe('auto');
    expect(formatSpec('instagram', 'carousel')?.maxPhotos).toBe(10);
    expect(formatSpec('x', 'multi_photo')?.maxPhotos).toBe(4);
    expect(formatSpec('youtube', 'short')?.support).toBe('auto');
  });

  it('lists the formats of the connected platforms only', () => {
    expect(formatsFor(['linkedin'])).not.toContain('story');
    expect(formatsFor(['instagram'])).toEqual(['photo', 'carousel', 'reel', 'story']);
    expect(formatsFor(['facebook', 'instagram'])).toContain('multi_photo');
  });

  it('gives every photo format a recommended size', () => {
    for (const formats of Object.values(PLATFORM_FORMATS))
      for (const [type, spec] of Object.entries(formats))
        if (type !== 'text') expect(spec.width * spec.height).toBeGreaterThan(0);
  });

  it('keeps the old behaviour for automatic posts', () => {
    expect(resolvePostType('auto', 'instagram', { photos: 0, videos: 1 })).toBe('reel');
    expect(resolvePostType('auto', 'facebook', { photos: 0, videos: 1 })).toBe('video');
    expect(resolvePostType('auto', 'facebook', { photos: 3, videos: 0 })).toBe('multi_photo');
    expect(resolvePostType('auto', 'instagram', { photos: 3, videos: 0 })).toBe('carousel');
    expect(resolvePostType('auto', 'linkedin', { photos: 1, videos: 0 })).toBe('photo');
    expect(resolvePostType('auto', 'x', { photos: 0, videos: 0 })).toBe('text');
    expect(resolvePostType('story', 'facebook', { photos: 1, videos: 0 })).toBe('story');
  });

  it("sends a chosen video format as the platform's own video format", () => {
    expect(resolvePostType('video', 'instagram', { photos: 0, videos: 1 })).toBe('reel');
    expect(resolvePostType('video', 'facebook', { photos: 0, videos: 1 })).toBe('video');
    expect(resolvePostType('reel', 'youtube', { photos: 0, videos: 1 })).toBe('short');
    expect(resolvePostType('short', 'facebook', { photos: 0, videos: 1 })).toBe('reel');
    expect(resolvePostType('video', 'linkedin', { photos: 0, videos: 1 })).toBe('video');
    expect(resolvePostType('story', 'linkedin', { photos: 1, videos: 0 })).toBe('story');
  });

  it('publishes TikTok and Pinterest formats through Buffer, and nowhere else (ADR 0071)', () => {
    expect(formatSpec('tiktok', 'photo')?.support).toBe('assisted');
    for (const t of ['photo', 'multi_photo', 'video'] as const)
      expect(formatSpec('tiktok', t, 'buffer')?.support).toBe('auto');
    expect(formatSpec('pinterest', 'pin', 'buffer')?.support).toBe('auto');
    expect(formatSpec('facebook', 'photo', 'buffer')?.support).toBe('auto');
    expect(formatSpec('snapchat', 'story', 'buffer')?.support).toBe('assisted');
    expect(resolvePostType('auto', 'pinterest', { photos: 3, videos: 0 })).toBe('pin');
    expect(resolvePostType('photo', 'pinterest', { photos: 1, videos: 0 })).toBe('pin');
    expect(resolvePostType('reel', 'pinterest', { photos: 0, videos: 1 })).toBe('video');
    expect(resolvePostType('auto', 'tiktok', { photos: 3, videos: 0 })).toBe('multi_photo');
  });

  it('says what files are missing', () => {
    expect(mediaProblem('photo', { photos: 0, videos: 0 })).toBe('Add a photo.');
    expect(mediaProblem('carousel', { photos: 1, videos: 0 })).toMatch(/two photos/);
    expect(mediaProblem('multi_photo', { photos: 5, videos: 0 }, 4)).toMatch(/at most 4/);
    expect(mediaProblem('reel', { photos: 2, videos: 0 })).toBe('Add a video.');
    expect(mediaProblem('story', { photos: 1, videos: 0 })).toBeNull();
    expect(mediaProblem('text', { photos: 0, videos: 0 })).toBeNull();
  });

  it('reads custom AI picture sizes', () => {
    expect(parseImageSize('1080x1920')).toEqual({ width: 1080, height: 1920 });
    expect(parseImageSize('100x100')).toBeNull();
    expect(parseImageSize('5000x1000')).toBeNull();
    expect(aiImageSizeSchema.safeParse('1080 by 1920').success).toBe(false);
  });
});

describe('patches change only the fields sent', () => {
  it('approving a post keeps its caption and settings', () => {
    expect(socialContentPatchSchema.parse({ version: 3, status: 'ready' })).toEqual({
      version: 3,
      status: 'ready',
    });
  });

  it('ticking a task keeps its notes, due date and owner', () => {
    expect(taskUpdateSchema.parse({ version: 2, status: 'done' })).toEqual({
      version: 2,
      status: 'done',
    });
  });

  it('turning a lead team off keeps its method', () => {
    expect(poolPatchSchema.parse({ version: 1, enabled: false })).toEqual({
      version: 1,
      enabled: false,
    });
  });
});
