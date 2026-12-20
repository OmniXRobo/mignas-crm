import { describe, expect, it } from 'vitest';
import { youtube, youtubeDescription, youtubeTitle } from './adapters/youtube.js';
import type { AdapterContext } from './adapters/types.js';
import type { SocialDeps } from './types.js';

/** YouTube uploads (ADR 0068) against videos.insert's resumable protocol, with a recorded fetch. */
type Seen = { url: string; init: RequestInit | undefined };

function ctx(f: typeof fetch): AdapterContext {
  return {
    deps: {} as SocialDeps,
    fetch: f,
    account: {
      id: 'a1',
      organizationId: 'o',
      platform: 'youtube',
      externalId: 'UC1',
      name: 'Channel',
      handle: null,
      parentId: null,
      settings: {},
      pollState: {},
    },
    parent: null,
    token: 'T',
  };
}

function google(seen: Seen[], privacy = 'public'): typeof fetch {
  return ((url: string, init?: RequestInit) => {
    seen.push({ url, init });
    if (seen.length === 1)
      return Promise.resolve(
        new Response('', { status: 200, headers: { location: 'https://upload.test/session-1' } }),
      );
    return Promise.resolve(
      new Response(JSON.stringify({ id: 'VID1', status: { privacyStatus: privacy } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }) as typeof fetch;
}

function publish(...args: Parameters<NonNullable<typeof youtube.publish>>) {
  if (!youtube.publish) throw new Error('YouTube has no publish');
  return youtube.publish(...args);
}

const video = { bytes: new Uint8Array([1, 2, 3, 4]), mimeType: 'video/mp4', publicUrl: null };
const header = (s: Seen | undefined, name: string) =>
  (s?.init?.headers as Record<string, string> | undefined)?.[name];

describe('YouTube uploads', () => {
  it('starts a resumable upload with the metadata, then sends the file', async () => {
    const seen: Seen[] = [];
    const r = await publish(ctx(google(seen)), {
      caption: 'Open a company in Dubai <today>\nCall us.',
      title: 'Company setup',
      image: null,
      video,
      postType: 'video',
    });
    expect(seen[0]?.url).toBe(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    );
    expect(header(seen[0], 'X-Upload-Content-Length')).toBe('4');
    expect(header(seen[0], 'X-Upload-Content-Type')).toBe('video/mp4');
    expect(JSON.parse(seen[0]?.init?.body as string)).toEqual({
      snippet: { title: 'Company setup', description: 'Open a company in Dubai today\nCall us.' },
      status: { privacyStatus: 'public', selfDeclaredMadeForKids: false },
    });
    expect(seen[1]?.url).toBe('https://upload.test/session-1');
    expect(seen[1]?.init?.method).toBe('PUT');
    expect(seen[1]?.init?.body).toBe(video.bytes);
    expect(r).toEqual({
      externalId: 'VID1',
      url: 'https://www.youtube.com/watch?v=VID1',
      note: null,
    });
  });

  it('links Shorts as Shorts and says when YouTube kept the video private', async () => {
    const seen: Seen[] = [];
    const r = await publish(ctx(google(seen, 'private')), {
      caption: 'Short',
      image: null,
      video,
      postType: 'short',
    });
    expect(r.url).toBe('https://www.youtube.com/shorts/VID1');
    expect(r.note).toContain('kept this video private');
  });

  it('refuses posts without a video', async () => {
    await expect(
      publish(ctx(google([])), { caption: 'x', image: null, video: null }),
    ).rejects.toThrow('videos only');
  });

  it('keeps titles and descriptions inside YouTube limits', () => {
    expect(youtubeTitle(null, '\n<b>Hello</b> world\nmore')).toBe('bHello/b world');
    expect(youtubeTitle('ع'.repeat(150), '')).toBe('ع'.repeat(100));
    expect(youtubeTitle('', '')).toBe('Video');
    const d = youtubeDescription('ع'.repeat(4000));
    expect(new TextEncoder().encode(d).length).toBeLessThanOrEqual(5000);
    expect(d.length).toBe(2500);
  });
});
