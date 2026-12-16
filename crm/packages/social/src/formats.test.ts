import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { cutImage } from './ai.js';
import { facebook, instagram } from './adapters/meta.js';
import type { AdapterContext } from './adapters/types.js';
import type { SocialDeps } from './types.js';

/** Post formats (ADR 0062) against Meta's documented calls, with a recorded fetch. */
type Seen = { url: string; init: RequestInit | undefined };

function recorder(answers: unknown[], seen: Seen[]): typeof fetch {
  let i = 0;
  return ((url: string, init?: RequestInit) => {
    seen.push({ url, init });
    const body = answers[Math.min(i++, answers.length - 1)] ?? {};
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }) as typeof fetch;
}

function ctx(platform: 'facebook' | 'instagram', f: typeof fetch): AdapterContext {
  const account = {
    id: 'a1',
    organizationId: 'o',
    platform,
    externalId: platform === 'instagram' ? 'IG1' : 'PAGE1',
    name: 'Biz',
    handle: null,
    parentId: null,
    settings: {},
    pollState: {},
  };
  return {
    deps: { graphBase: 'https://graph.test', graphVersion: 'v25.0' } as SocialDeps,
    fetch: f,
    account,
    parent: null,
    token: 'T',
  };
}

const photo = (n: number) => ({
  bytes: new Uint8Array([n]),
  publicUrl: `https://crm.test/api/v1/social/media/t-${String(n)}.jpg`,
});
const video = {
  bytes: new Uint8Array([1, 2, 3, 4]),
  mimeType: 'video/mp4',
  publicUrl: 'https://crm.test/api/v1/social/media/t.mp4',
};
const json = (s: Seen | undefined): unknown => {
  const body = s?.init?.body;
  return JSON.parse(typeof body === 'string' ? body : '{}');
};

describe('Facebook formats', () => {
  it('posts several photos as one post with attached_media', async () => {
    const seen: Seen[] = [];
    const r = await facebook.publish?.(
      ctx('facebook', recorder([{ id: 'P1' }, { id: 'P2' }, { id: 'PAGE1_9' }], seen)),
      { caption: 'Two', postType: 'multi_photo', image: photo(1), extraImages: [photo(2)] },
    );
    expect(seen.map((s) => s.url)).toEqual([
      'https://graph.test/v25.0/PAGE1/photos',
      'https://graph.test/v25.0/PAGE1/photos',
      'https://graph.test/v25.0/PAGE1/feed',
    ]);
    expect((seen[0]?.init?.body as FormData).get('published')).toBe('false');
    expect(json(seen[2])).toEqual({
      message: 'Two',
      attached_media: [{ media_fbid: 'P1' }, { media_fbid: 'P2' }],
    });
    expect(r?.externalId).toBe('PAGE1_9');
  });

  it('publishes a Reel in three steps: start, upload, finish', async () => {
    const seen: Seen[] = [];
    const r = await facebook.publish?.(
      ctx(
        'facebook',
        recorder(
          [
            { video_id: 'V1', upload_url: 'https://rupload.facebook.com/video-upload/v25.0/V1' },
            { success: true },
            { success: true },
          ],
          seen,
        ),
      ),
      { caption: 'Reel', postType: 'reel', image: null, video },
    );
    expect(seen.map((s) => s.url)).toEqual([
      'https://graph.test/v25.0/PAGE1/video_reels',
      'https://rupload.facebook.com/video-upload/v25.0/V1',
      'https://graph.test/v25.0/PAGE1/video_reels',
    ]);
    expect(json(seen[0])).toEqual({ upload_phase: 'start' });
    const upload = new Headers(seen[1]?.init?.headers);
    expect(upload.get('authorization')).toBe('OAuth T');
    expect(upload.get('offset')).toBe('0');
    expect(upload.get('file_size')).toBe('4');
    expect(json(seen[2])).toEqual({
      video_id: 'V1',
      upload_phase: 'finish',
      video_state: 'PUBLISHED',
      description: 'Reel',
    });
    expect(r?.url).toBe('https://www.facebook.com/reel/V1');
  });

  it('publishes a photo Story from an unpublished photo', async () => {
    const seen: Seen[] = [];
    const r = await facebook.publish?.(
      ctx('facebook', recorder([{ id: 'PH1' }, { success: true, post_id: 'ST1' }], seen)),
      { caption: '', postType: 'story', image: photo(1) },
    );
    expect(seen.map((s) => s.url)).toEqual([
      'https://graph.test/v25.0/PAGE1/photos',
      'https://graph.test/v25.0/PAGE1/photo_stories',
    ]);
    expect(json(seen[1])).toEqual({ photo_id: 'PH1' });
    expect(r?.externalId).toBe('ST1');
  });

  it('posts text only when asked, even with a photo', async () => {
    const seen: Seen[] = [];
    await facebook.publish?.(ctx('facebook', recorder([{ id: 'PAGE1_1' }], seen)), {
      caption: 'Words',
      postType: 'text',
      image: photo(1),
    });
    expect(seen.map((s) => s.url)).toEqual(['https://graph.test/v25.0/PAGE1/feed']);
  });
});

describe('Instagram formats', () => {
  it('builds a carousel from item containers', async () => {
    const seen: Seen[] = [];
    const r = await instagram.publish?.(
      ctx(
        'instagram',
        recorder(
          [
            { id: 'C1' },
            { id: 'C2' },
            { id: 'CAR' },
            { status_code: 'FINISHED' },
            { id: 'MEDIA' },
            { permalink: 'https://instagram.com/p/c' },
          ],
          seen,
        ),
      ),
      { caption: 'Carousel', postType: 'carousel', image: photo(1), extraImages: [photo(2)] },
    );
    expect(json(seen[0])).toEqual({ image_url: photo(1).publicUrl, is_carousel_item: true });
    expect(json(seen[1])).toEqual({ image_url: photo(2).publicUrl, is_carousel_item: true });
    expect(json(seen[2])).toEqual({
      media_type: 'CAROUSEL',
      children: 'C1,C2',
      caption: 'Carousel',
    });
    expect(json(seen[4])).toEqual({ creation_id: 'CAR' });
    expect(r).toEqual({ externalId: 'MEDIA', url: 'https://instagram.com/p/c' });
  });

  it('refuses a carousel of one photo', async () => {
    await expect(
      instagram.publish?.(ctx('instagram', recorder([], [])), {
        caption: '',
        postType: 'carousel',
        image: photo(1),
      }),
    ).rejects.toThrow(/two photos/);
  });

  it('publishes a Story with media_type STORIES', async () => {
    const seen: Seen[] = [];
    await instagram.publish?.(
      ctx(
        'instagram',
        recorder(
          [{ id: 'S' }, { status_code: 'FINISHED' }, { id: 'MEDIA' }, { permalink: null }],
          seen,
        ),
      ),
      { caption: 'ignored', postType: 'story', image: photo(1) },
    );
    expect(json(seen[0])).toEqual({ media_type: 'STORIES', image_url: photo(1).publicUrl });
  });
});

describe('fitting a photo to a format', () => {
  it('never stretches or crops a wide photo into a tall Story: it is shown whole', async () => {
    // A wide banner: red left half (a logo), blue right half (contact details).
    const src = await sharp({
      create: { width: 1200, height: 400, channels: 3, background: '#ff0000' },
    })
      .composite([
        {
          input: await sharp({
            create: { width: 600, height: 400, channels: 3, background: '#0000ff' },
          })
            .png()
            .toBuffer(),
          left: 600,
          top: 0,
        },
      ])
      .jpeg()
      .toBuffer();
    const out = await cutImage(new Uint8Array(src), 1080, 1920);
    const img = sharp(out);
    const meta = await img.metadata();
    expect([meta.width, meta.height]).toEqual([1080, 1920]);
    // Both ends of the banner survive in the middle band.
    const { data } = await img.raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => {
      const i = (y * 1080 + x) * 3;
      return [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
    };
    const [lr, , lb] = px(20, 960);
    const [rr, , rb] = px(1060, 960);
    expect(lr).toBeGreaterThan(200);
    expect(lb).toBeLessThan(60);
    expect(rb).toBeGreaterThan(200);
    expect(rr).toBeLessThan(60);
  });
});
