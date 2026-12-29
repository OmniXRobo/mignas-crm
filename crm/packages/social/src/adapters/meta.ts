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

  /**
   * Pages API and Video API, by format (ADR 0062): text (`/feed`), photo (`/photos`), several
   * photos (each `/photos?published=false`, then `/feed` with `attached_media`), video
   * (`/videos`), Reel (Reels Publishing API `/video_reels`) and Story (Page Stories API
   * `/photo_stories`, `/video_stories`).
   */
  publishesVideo: true,

  async publish(ctx, input: PublishInput): Promise<PublishResult> {
    const page = ctx.account.externalId;
    const type = input.postType ?? (input.video ? 'video' : input.image ? 'photo' : 'text');
    if (type === 'reel') {
      if (!input.video) throw new SocialApiError('A Facebook Reel needs a video.');
      const videoId = await uploadVideo(ctx, page, 'video_reels', input.video.bytes);
      await call(ctx.fetch, 'Meta', graph(ctx, `${page}/video_reels`), {
        headers: auth(ctx),
        json: {
          video_id: videoId,
          upload_phase: 'finish',
          video_state: 'PUBLISHED',
          description: input.caption,
        },
        timeoutMs: 120_000,
      });
      return { externalId: videoId, url: `https://www.facebook.com/reel/${videoId}` };
    }
    if (type === 'story') {
      let postId: string | undefined;
      if (input.video) {
        const videoId = await uploadVideo(ctx, page, 'video_stories', input.video.bytes);
        const r = await call<{ post_id?: string }>(
          ctx.fetch,
          'Meta',
          graph(ctx, `${page}/video_stories`),
          { headers: auth(ctx), json: { video_id: videoId, upload_phase: 'finish' } },
        );
        postId = r.data.post_id ?? videoId;
      } else if (input.image) {
        const photoId = await unpublishedPhoto(ctx, page, input.image.bytes);
        const r = await call<{ post_id?: string }>(
          ctx.fetch,
          'Meta',
          graph(ctx, `${page}/photo_stories`),
          { headers: auth(ctx), json: { photo_id: photoId } },
        );
        postId = r.data.post_id ?? photoId;
      } else throw new SocialApiError('A Facebook Story needs a photo or a video.');
      return { externalId: postId, url: `https://www.facebook.com/${page}` };
    }
    if (type === 'multi_photo' && input.image) {
      const photos = [input.image, ...(input.extraImages ?? [])].slice(0, 10);
      const ids: string[] = [];
      for (const p of photos) ids.push(await unpublishedPhoto(ctx, page, p.bytes));
      const r = await call<{ id?: string }>(ctx.fetch, 'Meta', graph(ctx, `${page}/feed`), {
        headers: auth(ctx),
        json: {
          message: input.caption,
          attached_media: ids.map((media_fbid) => ({ media_fbid })),
        },
      });
      if (!r.data.id) throw new SocialApiError('Meta did not return the post id.');
      return { externalId: r.data.id, url: `https://www.facebook.com/${r.data.id}` };
    }
    if (input.video && type !== 'text' && type !== 'photo') {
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
    if (input.image && type !== 'text') {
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

/** POST /{page-id}/photos with published=false: a photo to attach to a post or a Story. */
async function unpublishedPhoto(
  ctx: AdapterContext,
  page: string,
  bytes: Uint8Array,
): Promise<string> {
  const form = new FormData();
  form.set('published', 'false');
  form.set('source', new Blob([bytes], { type: 'image/jpeg' }), 'photo.jpg');
  const r = await call<{ id?: string }>(ctx.fetch, 'Meta', graph(ctx, `${page}/photos`), {
    headers: auth(ctx),
    body: form,
    timeoutMs: 120_000,
  });
  if (!r.data.id) throw new SocialApiError('Meta did not accept the photo.');
  return r.data.id;
}

/**
 * Reels and video Stories: `upload_phase=start` gives a video id and an upload address on
 * rupload.facebook.com; the file goes there as binary with `offset` and `file_size`.
 */
async function uploadVideo(
  ctx: AdapterContext,
  page: string,
  edge: 'video_reels' | 'video_stories',
  bytes: Uint8Array,
): Promise<string> {
  const start = await call<{ video_id?: string; upload_url?: string }>(
    ctx.fetch,
    'Meta',
    graph(ctx, `${page}/${edge}`),
    { headers: auth(ctx), json: { upload_phase: 'start' } },
  );
  const videoId = start.data.video_id;
  const uploadUrl = start.data.upload_url;
  if (!videoId || !uploadUrl) throw new SocialApiError('Meta did not give an upload address.');
  await call(ctx.fetch, 'Meta', uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: `OAuth ${ctx.token}`,
      offset: '0',
      file_size: String(bytes.byteLength),
      'Content-Type': 'application/octet-stream',
    },
    body: new Blob([bytes], { type: 'application/octet-stream' }),
    timeoutMs: 600_000,
  });
  return videoId;
}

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
    const type = input.postType ?? (input.video ? 'reel' : 'photo');
    const create = async (body: Record<string, unknown>) => {
      const c = await call<{ id?: string }>(ctx.fetch, 'Instagram', graph(ctx, `${ig}/media`), {
        headers: auth(ctx),
        json: body,
        timeoutMs: 120_000,
      });
      if (!c.data.id) throw new SocialApiError('Instagram did not return a media container.');
      return c.data.id;
    };
    let creationId: string;
    if (type === 'carousel') {
      // Each photo is a carousel item; the carousel holds up to 10 (Content Publishing).
      const photos = [input.image, ...(input.extraImages ?? [])].filter(
        (p): p is NonNullable<typeof p> => Boolean(p),
      );
      if (photos.length < 2)
        throw new SocialApiError('An Instagram carousel needs two photos or more.');
      const children: string[] = [];
      for (const p of photos.slice(0, 10)) {
        if (!p.publicUrl)
          throw new SocialApiError('Instagram needs every photo at a public address.');
        children.push(await create({ image_url: p.publicUrl, is_carousel_item: true }));
      }
      creationId = await create({
        media_type: 'CAROUSEL',
        children: children.join(','),
        caption: input.caption,
      });
    } else if (type === 'story') {
      creationId = await create(
        input.video
          ? { media_type: 'STORIES', video_url: media.publicUrl }
          : { media_type: 'STORIES', image_url: media.publicUrl },
      );
    } else if (input.video) {
      // A video goes out as a Reel (media_type REELS, video_url).
      creationId = await create({
        media_type: 'REELS',
        video_url: media.publicUrl,
        caption: input.caption,
      });
    } else {
      creationId = await create({ image_url: media.publicUrl, caption: input.caption });
    }
    const tries = input.video ? VIDEO_CONTAINER_TRIES : CONTAINER_TRIES;
    const wait = input.video ? VIDEO_CONTAINER_WAIT_MS : CONTAINER_WAIT_MS;
    let ready = false;
    for (let i = 0; i < tries; i++) {
      const s = await call<{ status_code?: string; status?: string }>(
        ctx.fetch,
        'Instagram',
        graph(ctx, `${creationId}?fields=status_code,status`),
        { headers: auth(ctx) },
      );
      if (s.data.status_code === 'FINISHED') {
        ready = true;
        break;
      }
      if (s.data.status_code === 'EXPIRED')
        throw SocialApiError.notReady('Instagram took too long to use the file.');
      if (s.data.status_code === 'ERROR')
        throw new SocialApiError(`Instagram could not use the file: ${s.data.status ?? 'error'}`);
      await new Promise((r) => setTimeout(r, wait));
    }
    // Publishing a container that is not finished is refused (code 9007) and would count as a
    // failed post: wait and try again instead (ADR 0074).
    if (!ready)
      throw SocialApiError.notReady(
        'Instagram is still preparing the file. The CRM tries again shortly.',
      );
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
