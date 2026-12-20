import { call, SocialApiError } from '../http.js';
import type { InboundEvent } from '../types.js';
import type { AdapterContext, PollResult, SocialAdapter } from './types.js';

/**
 * YouTube Data API v3 (scope youtube.force-ssl, which also covers videos.insert). Comments on the
 * channel's videos come in and can be answered, and library videos are uploaded (ADR 0068).
 * YouTube has no private messages, and its API uploads videos only, so text and photo posts are
 * not published here.
 */
const API = 'https://www.googleapis.com/youtube/v3';
const UPLOAD = 'https://www.googleapis.com/upload/youtube/v3/videos';

/** YouTube takes any UTF-8 except `<` and `>` in titles and descriptions. */
const clean = (s: string) => s.replace(/[<>]/g, '').trim();

/** The video's title: the content's title, else the caption's first line; at most 100 characters. */
export function youtubeTitle(title: string | null | undefined, caption: string): string {
  const firstLine = caption.split('\n').find((l) => clean(l)) ?? '';
  const t = clean(title ?? '') || clean(firstLine) || 'Video';
  const chars = Array.from(new Intl.Segmenter().segment(t), (g) => g.segment);
  return chars.slice(0, 100).join('').trim();
}

/** The description: the caption, cut to YouTube's 5,000 bytes on a character boundary. */
export function youtubeDescription(caption: string): string {
  const text = clean(caption);
  const enc = new TextEncoder();
  if (enc.encode(text).length <= 5000) return text;
  let out = '';
  let bytes = 0;
  for (const { segment: ch } of new Intl.Segmenter().segment(text)) {
    const n = enc.encode(ch).length;
    if (bytes + n > 5000) break;
    out += ch;
    bytes += n;
  }
  return out;
}

interface UploadedVideo {
  id?: string;
  status?: { privacyStatus?: string; uploadStatus?: string };
}

const auth = (ctx: AdapterContext) => ({ Authorization: `Bearer ${ctx.token}` });

interface CommentSnippet {
  authorDisplayName?: string;
  authorChannelId?: { value?: string };
  textOriginal?: string;
  textDisplay?: string;
  publishedAt?: string;
  videoId?: string;
}
interface Comment {
  id: string;
  snippet?: CommentSnippet;
}
interface CommentThread {
  id: string;
  snippet?: { videoId?: string; topLevelComment?: Comment };
  replies?: { comments?: Comment[] };
}

export const youtube: SocialAdapter = {
  pollEveryMin: 5,
  publishesVideo: true,

  /**
   * videos.insert with the resumable upload protocol: POST the metadata to get an upload address
   * (Location header), then PUT the file there. Uploads use YouTube's own daily upload quota.
   * Asks for public; if YouTube keeps the video private (an unverified Google app), says so.
   */
  async publish(ctx, input) {
    if (!input.video)
      throw new SocialApiError('YouTube takes videos only: add a video to this post.');
    const { bytes, mimeType } = input.video;
    const start = await call<unknown>(
      ctx.fetch,
      'YouTube',
      `${UPLOAD}?uploadType=resumable&part=snippet,status`,
      {
        headers: {
          ...auth(ctx),
          'X-Upload-Content-Type': mimeType,
          'X-Upload-Content-Length': String(bytes.byteLength),
        },
        json: {
          snippet: {
            title: youtubeTitle(input.title, input.caption),
            description: youtubeDescription(input.caption),
          },
          status: { privacyStatus: 'public', selfDeclaredMadeForKids: false },
        },
        timeoutMs: 120_000,
      },
    );
    const location = start.headers.get('location');
    if (!location) throw new SocialApiError('YouTube did not give an upload address.');
    const r = await call<UploadedVideo>(ctx.fetch, 'YouTube', location, {
      method: 'PUT',
      headers: { ...auth(ctx), 'Content-Type': mimeType },
      body: bytes,
      timeoutMs: 600_000,
    });
    const id = r.data.id;
    if (!id) throw new SocialApiError('YouTube did not confirm the upload.');
    const url =
      input.postType === 'short'
        ? `https://www.youtube.com/shorts/${id}`
        : `https://www.youtube.com/watch?v=${id}`;
    const privacy = r.data.status?.privacyStatus;
    return {
      externalId: id,
      url,
      note:
        privacy && privacy !== 'public'
          ? `YouTube kept this video ${privacy}. Google limits uploads from Google Cloud apps it has not verified; make it public in YouTube Studio if it allows, or have the app verified.`
          : null,
    };
  },

  /** POST /comments?part=snippet with the thread's id as parentId. */
  async replyComment(ctx, thread, _last, text) {
    const r = await call<{ id?: string }>(ctx.fetch, 'YouTube', `${API}/comments?part=snippet`, {
      headers: auth(ctx),
      json: { snippet: { parentId: thread.externalId, textOriginal: text } },
    });
    if (!r.data.id) throw new SocialApiError('YouTube did not confirm the reply.');
    return { externalId: r.data.id };
  },

  /** GET /commentThreads?allThreadsRelatedToChannelId=…&order=time: newest 50 threads. */
  async poll(ctx): Promise<PollResult> {
    const channel = ctx.account.externalId;
    const q = new URLSearchParams({
      part: 'snippet,replies',
      allThreadsRelatedToChannelId: channel,
      order: 'time',
      maxResults: '50',
      textFormat: 'plainText',
    });
    const r = await call<{ items?: CommentThread[] }>(
      ctx.fetch,
      'YouTube',
      `${API}/commentThreads?${q.toString()}`,
      { headers: auth(ctx) },
    );
    const events: InboundEvent[] = [];
    for (const t of r.data.items ?? []) {
      const top = t.snippet?.topLevelComment;
      if (!top) continue;
      const videoId = t.snippet?.videoId ?? top.snippet?.videoId ?? null;
      const starter = top.snippet?.authorChannelId?.value ?? null;
      const starterName = top.snippet?.authorDisplayName ?? null;
      for (const c of [top, ...(t.replies?.comments ?? [])]) {
        const author = c.snippet?.authorChannelId?.value ?? null;
        const outbound = author === channel;
        events.push({
          kind: 'comment',
          threadExternalId: t.id,
          externalId: c.id,
          direction: outbound ? 'outbound' : 'inbound',
          text: c.snippet?.textOriginal ?? c.snippet?.textDisplay ?? '',
          media: [],
          at: c.snippet?.publishedAt ? new Date(c.snippet.publishedAt) : new Date(),
          participantId: starter,
          participantName: starterName,
          authorName: c.snippet?.authorDisplayName ?? null,
          postExternalId: videoId,
          postUrl: videoId ? `https://www.youtube.com/watch?v=${videoId}` : null,
        });
      }
    }
    return { events, state: {} };
  },
};
