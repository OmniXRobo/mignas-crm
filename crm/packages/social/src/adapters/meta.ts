import { call, SocialApiError } from '../http.js';
import type { SocialReplyNote } from '@flydesk/shared';
import type { ThreadRow } from '../types.js';
import {
  problemText,
  readAll,
  readConversations,
  readInstagramComments,
  readPageComments,
} from './meta-read.js';
import type { AdapterContext, PublishInput, PublishResult, SocialAdapter } from './types.js';

/**
 * Facebook Pages and Instagram professional accounts through the business's own Meta app and a
 * Page access token (Messenger Platform, Pages API, Instagram API with Facebook Login; Graph
 * version pinned in META_GRAPH_VERSION). docs/integrations/social-media.md.
 */

const WINDOW_MS = 24 * 60 * 60_000;
/** Meta's HUMAN_AGENT tag: a person may answer for 7 days after the customer's last message. */
const HUMAN_AGENT_MS = 7 * WINDOW_MS;

function graph(ctx: AdapterContext, path: string): string {
  return `${ctx.deps.graphBase.replace(/\/$/, '')}/${ctx.deps.graphVersion}/${path}`;
}

const auth = (ctx: AdapterContext) => ({ Authorization: `Bearer ${ctx.token}` });

/** Outside the 24-hour window a reply goes with Meta's HUMAN_AGENT tag (ADR 0060). */
function outsideWindow(thread: ThreadRow, now: Date): boolean {
  return !thread.lastInboundAt || now.getTime() - thread.lastInboundAt.getTime() > WINDOW_MS;
}

/**
 * The CRM does not block Messenger and Instagram replies itself: Meta accepts or refuses them
 * (ADR 0060, as ADR 0055 for WhatsApp). This only says what will happen.
 */
function dmNote(thread: ThreadRow, now: Date): SocialReplyNote | null {
  if (!outsideWindow(thread, now)) return null;
  if (!thread.lastInboundAt) return 'not_written';
  if (now.getTime() - thread.lastInboundAt.getTime() > HUMAN_AGENT_MS) return 'human_agent_expired';
  return 'human_agent';
}

/**
 * Send API: POST /{page-id}/messages (Messenger, and Instagram through the linked Page). Inside
 * 24 hours `messaging_type: RESPONSE`; after that `MESSAGE_TAG` with `tag: HUMAN_AGENT`.
 */
async function sendDm(
  ctx: AdapterContext,
  pageId: string,
  thread: ThreadRow,
  text: string,
  now = new Date(),
) {
  const tagged = outsideWindow(thread, now);
  let r;
  try {
    r = await call<{ message_id?: string }>(ctx.fetch, 'Meta', graph(ctx, `${pageId}/messages`), {
      headers: auth(ctx),
      json: {
        recipient: { id: thread.externalId },
        ...(tagged
          ? { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' }
          : { messaging_type: 'RESPONSE' }),
        message: { text },
      },
    });
  } catch (e) {
    if (!tagged || !(e instanceof SocialApiError)) throw e;
    throw new SocialApiError(
      `Meta refused this reply: ${e.message} More than 24 hours have passed since their last message. Meta allows a reply then only as a human agent reply, within 7 days of their message, and only when the Meta app has the Human Agent permission. It opens again when they write.`,
      e.status,
      e.authExpired,
      e.meta,
      e.body,
    );
  }
  if (!r.data.message_id) throw new SocialApiError('Meta did not confirm the message.');
  return { externalId: r.data.message_id };
}

/** Minutes between reads of Facebook and Instagram; webhooks bring messages sooner. */
const META_POLL_MIN = 10;

export const facebook: SocialAdapter = {
  dmNote,

  pollEveryMin: META_POLL_MIN,

  /** Latest Messenger conversations and Page comments (meta-read.ts). */
  async poll(ctx) {
    const page = ctx.account.externalId;
    const r = await readAll([
      () => readConversations(ctx, page, 'messenger', page),
      () => readPageComments(ctx, page),
    ]);
    if (r.error && !r.events.length) throw r.error;
    return { events: r.events, state: {}, problem: problemText(r.error) };
  },

  replyDm(ctx, thread, text) {
    return sendDm(ctx, ctx.account.externalId, thread, text);
  },

  /** POST /{comment-id}/comments: a reply under the person's comment. */
  async replyComment(ctx, thread, _last, text) {
    const r = await call<{ id?: string }>(
      ctx.fetch,
      'Meta',
      graph(ctx, `${thread.externalId}/comments`),
      { headers: auth(ctx), json: { message: text } },
    );
    if (!r.data.id) throw new SocialApiError('Meta did not confirm the reply.');
    return { externalId: r.data.id };
  },

  /** POST /{page-id}/photos (image with message) or /{page-id}/feed (text only). */
  publishesVideo: true,

  async publish(ctx, input: PublishInput): Promise<PublishResult> {
    const page = ctx.account.externalId;
    if (input.video) {
      // Pages API, Video API: POST /{page-id}/videos with the file (multipart `source`).
      const form = new FormData();
      form.set('description', input.caption);
      form.set(
        'source',
        new Blob([input.video.bytes], { type: input.video.mimeType }),
        'video.mp4',
      );
      const r = await call<{ id?: string }>(ctx.fetch, 'Meta', graph(ctx, `${page}/videos`), {
        headers: auth(ctx),
        body: form,
        timeoutMs: 600_000,
      });
      if (!r.data.id) throw new SocialApiError('Meta did not return the video id.');
      return { externalId: r.data.id, url: `https://www.facebook.com/${page}/videos/${r.data.id}` };
    }
    if (input.image) {
      const form = new FormData();
      form.set('message', input.caption);
      form.set('source', new Blob([input.image.bytes], { type: 'image/jpeg' }), 'post.jpg');
      const r = await call<{ id?: string; post_id?: string }>(
        ctx.fetch,
        'Meta',
        graph(ctx, `${page}/photos`),
        { headers: auth(ctx), body: form, timeoutMs: 120_000 },
      );
      const id = r.data.post_id ?? r.data.id;
      if (!id) throw new SocialApiError('Meta did not return the post id.');
      return { externalId: id, url: `https://www.facebook.com/${id}` };
    }
    const r = await call<{ id?: string }>(ctx.fetch, 'Meta', graph(ctx, `${page}/feed`), {
      headers: auth(ctx),
      json: { message: input.caption },
    });
    if (!r.data.id) throw new SocialApiError('Meta did not return the post id.');
    return { externalId: r.data.id, url: `https://www.facebook.com/${r.data.id}` };
  },
};

const CONTAINER_WAIT_MS = 3000;
const CONTAINER_TRIES = 10;
/** Reels take longer to process than photos (up to about five minutes here). */
const VIDEO_CONTAINER_TRIES = 60;
const VIDEO_CONTAINER_WAIT_MS = 5000;

export const instagram: SocialAdapter = {
  dmNote,

  pollEveryMin: META_POLL_MIN,

  /** Latest Instagram DMs (through the linked Page) and comments (meta-read.ts). */
  async poll(ctx) {
    const ig = ctx.account.externalId;
    const page = ctx.parent?.externalId;
    const r = await readAll([
      ...(page ? [() => readConversations(ctx, page, 'instagram', ig)] : []),
      () => readInstagramComments(ctx, ig),
    ]);
    if (r.error && !r.events.length) throw r.error;
    return { events: r.events, state: {}, problem: problemText(r.error) };
  },

  replyDm(ctx, thread, text) {
    if (!ctx.parent) throw new SocialApiError('This Instagram account has lost its Facebook Page.');
    return sendDm(ctx, ctx.parent.externalId, thread, text);
  },

  /** POST /{ig-comment-id}/replies. */
  async replyComment(ctx, thread, _last, text) {
    const r = await call<{ id?: string }>(
      ctx.fetch,
      'Meta',
      graph(ctx, `${thread.externalId}/replies`),
      { headers: auth(ctx), json: { message: text } },
    );
    if (!r.data.id) throw new SocialApiError('Meta did not confirm the reply.');
    return { externalId: r.data.id };
  },

  /**
   * Content publishing: POST /{ig-user-id}/media (image_url, caption) → wait for the container →
   * POST /{ig-user-id}/media_publish. Instagram fetches the JPEG from our public address.
   */
  publishesVideo: true,

  async publish(ctx, input: PublishInput): Promise<PublishResult> {
    const media = input.video ?? input.image;
    if (!media) throw new SocialApiError('Instagram posts need a photo or a video.');
    if (!media.publicUrl)
      throw new SocialApiError(
        'Instagram needs the file at a public address: set PUBLIC_API_URL on the server.',
      );
    const ig = ctx.account.externalId;
    // Content publishing: a video goes out as a Reel (media_type REELS, video_url).
    const body = input.video
      ? { media_type: 'REELS', video_url: media.publicUrl, caption: input.caption }
      : { image_url: media.publicUrl, caption: input.caption };
    const container = await call<{ id?: string }>(
      ctx.fetch,
      'Instagram',
      graph(ctx, `${ig}/media`),
      { headers: auth(ctx), json: body, timeoutMs: 120_000 },
    );
    const creationId = container.data.id;
    if (!creationId) throw new SocialApiError('Instagram did not return a media container.');
    const tries = input.video ? VIDEO_CONTAINER_TRIES : CONTAINER_TRIES;
    const wait = input.video ? VIDEO_CONTAINER_WAIT_MS : CONTAINER_WAIT_MS;
    for (let i = 0; i < tries; i++) {
      const s = await call<{ status_code?: string; status?: string }>(
        ctx.fetch,
        'Instagram',
        graph(ctx, `${creationId}?fields=status_code,status`),
        { headers: auth(ctx) },
      );
      if (s.data.status_code === 'FINISHED') break;
      if (s.data.status_code === 'ERROR' || s.data.status_code === 'EXPIRED')
        throw new SocialApiError(`Instagram could not use the file: ${s.data.status ?? 'error'}`);
      await new Promise((r) => setTimeout(r, wait));
    }
    const pub = await call<{ id?: string }>(
      ctx.fetch,
      'Instagram',
      graph(ctx, `${ig}/media_publish`),
      { headers: auth(ctx), json: { creation_id: creationId } },
    );
    const id = pub.data.id;
    if (!id) throw new SocialApiError('Instagram did not return the post id.');
    let url: string | null = null;
    try {
      const p = await call<{ permalink?: string }>(
        ctx.fetch,
        'Instagram',
        graph(ctx, `${id}?fields=permalink`),
        { headers: auth(ctx) },
      );
      url = p.data.permalink ?? null;
    } catch {
      // The post is live; only its link is missing.
    }
    return { externalId: id, url };
  },
};
