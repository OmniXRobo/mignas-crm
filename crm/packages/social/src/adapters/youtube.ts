import { call, SocialApiError } from '../http.js';
import type { InboundEvent } from '../types.js';
import type { AdapterContext, PollResult, SocialAdapter } from './types.js';

/**
 * YouTube Data API v3 (scope youtube.force-ssl). Comments on the channel's videos come in and can
 * be answered. YouTube has no private messages, and its API uploads videos only, so AI image
 * posts are not published here.
 */
const API = 'https://www.googleapis.com/youtube/v3';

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
