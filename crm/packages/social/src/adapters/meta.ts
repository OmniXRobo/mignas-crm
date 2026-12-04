import { call, SocialApiError } from '../http.js';
import type { ThreadRow } from '../types.js';
import type { AdapterContext, PublishInput, PublishResult, SocialAdapter } from './types.js';

/**
 * Facebook Pages and Instagram professional accounts through the business's own Meta app and a
 * Page access token (Messenger Platform, Pages API, Instagram API with Facebook Login; Graph
 * version pinned in META_GRAPH_VERSION). docs/integrations/social-media.md.
 */

const WINDOW_MS = 24 * 60 * 60_000;

function graph(ctx: AdapterContext, path: string): string {
  return `${ctx.deps.graphBase.replace(/\/$/, '')}/${ctx.deps.graphVersion}/${path}`;
}

const auth = (ctx: AdapterContext) => ({ Authorization: `Bearer ${ctx.token}` });

/** Messenger and Instagram DMs: replies only within 24 hours of the person's last message. */
function dmBlocked(thread: ThreadRow, now: Date): string | null {
  if (!thread.lastInboundAt)
    return 'The person has not written yet, so Meta does not allow a message.';
  if (now.getTime() - thread.lastInboundAt.getTime() > WINDOW_MS)
    return 'More than 24 hours have passed since their last message, so Meta does not allow a reply. It opens again when they write.';
  return null;
}

/** Send API: POST /{page-id}/messages (Messenger, and Instagram through the linked Page). */
async function sendDm(ctx: AdapterContext, pageId: string, recipient: string, text: string) {
  const r = await call<{ message_id?: string }>(
    ctx.fetch,
    'Meta',
    graph(ctx, `${pageId}/messages`),
    {
      headers: auth(ctx),
      json: { recipient: { id: recipient }, messaging_type: 'RESPONSE', message: { text } },
    },
  );
  if (!r.data.message_id) throw new SocialApiError('Meta did not confirm the message.');
  return { externalId: r.data.message_id };
}

export const facebook: SocialAdapter = {
  dmBlocked,

  replyDm(ctx, thread, text) {
    return sendDm(ctx, ctx.account.externalId, thread.externalId, text);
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
  async publish(ctx, input: PublishInput): Promise<PublishResult> {
    const page = ctx.account.externalId;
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

export const instagram: SocialAdapter = {
  dmBlocked,

  replyDm(ctx, thread, text) {
    if (!ctx.parent) throw new SocialApiError('This Instagram account has lost its Facebook Page.');
    return sendDm(ctx, ctx.parent.externalId, thread.externalId, text);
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
  async publish(ctx, input: PublishInput): Promise<PublishResult> {
    if (!input.image) throw new SocialApiError('Instagram posts need an image.');
    if (!input.image.publicUrl)
      throw new SocialApiError(
        'Instagram needs the image at a public address: set PUBLIC_API_URL on the server.',
      );
    const ig = ctx.account.externalId;
    const container = await call<{ id?: string }>(
      ctx.fetch,
      'Instagram',
      graph(ctx, `${ig}/media`),
      {
        headers: auth(ctx),
        json: { image_url: input.image.publicUrl, caption: input.caption },
        timeoutMs: 120_000,
      },
    );
    const creationId = container.data.id;
    if (!creationId) throw new SocialApiError('Instagram did not return a media container.');
    for (let i = 0; i < CONTAINER_TRIES; i++) {
      const s = await call<{ status_code?: string; status?: string }>(
        ctx.fetch,
        'Instagram',
        graph(ctx, `${creationId}?fields=status_code,status`),
        { headers: auth(ctx) },
      );
      if (s.data.status_code === 'FINISHED') break;
      if (s.data.status_code === 'ERROR' || s.data.status_code === 'EXPIRED')
        throw new SocialApiError(`Instagram could not use the image: ${s.data.status ?? 'error'}`);
      await new Promise((r) => setTimeout(r, CONTAINER_WAIT_MS));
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
