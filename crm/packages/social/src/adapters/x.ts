import { call, SocialApiError } from '../http.js';
import type { InboundEvent } from '../types.js';
import type { AdapterContext, PollResult, SocialAdapter } from './types.js';

/**
 * X API v2 with the account's OAuth 2.0 user token (docs.x.com, read 2026-12-04). X bills every
 * call (pay per use), so mentions and DMs are read every 15 minutes, and only what is new.
 */
const API = 'https://api.x.com/2';

const auth = (ctx: AdapterContext) => ({ Authorization: `Bearer ${ctx.token}` });

interface XUser {
  id: string;
  name?: string;
  username?: string;
}
interface Tweet {
  id: string;
  text: string;
  author_id?: string;
  conversation_id?: string;
  created_at?: string;
}
interface DmEvent {
  id: string;
  text?: string;
  sender_id?: string;
  created_at?: string;
  dm_conversation_id?: string;
}

function names(users: XUser[] | undefined): Map<string, XUser> {
  return new Map((users ?? []).map((u) => [u.id, u]));
}

async function postTweet(
  ctx: AdapterContext,
  body: Record<string, unknown>,
): Promise<{ externalId: string }> {
  const r = await call<{ data?: { id?: string } }>(ctx.fetch, 'X', `${API}/tweets`, {
    headers: auth(ctx),
    json: body,
  });
  const id = r.data.data?.id;
  if (!id) throw new SocialApiError('X did not return the post id.');
  return { externalId: id };
}

export const x: SocialAdapter = {
  pollEveryMin: 15,

  /** POST /2/dm_conversations/with/{participant_id}/messages. */
  async replyDm(ctx, thread, text) {
    const r = await call<{ data?: { dm_event_id?: string } }>(
      ctx.fetch,
      'X',
      `${API}/dm_conversations/with/${encodeURIComponent(thread.externalId)}/messages`,
      { headers: auth(ctx), json: { text } },
    );
    const id = r.data.data?.dm_event_id;
    if (!id) throw new SocialApiError('X did not confirm the message.');
    return { externalId: id };
  },

  /** A reply to the person's latest post in the conversation. */
  replyComment(ctx, thread, lastInbound, text) {
    const to = lastInbound ?? thread.externalId;
    return postTweet(ctx, { text, reply: { in_reply_to_tweet_id: to } });
  },

  /** POST /2/media/upload for each photo (up to four), then POST /2/tweets with their ids. */
  async publish(ctx, input) {
    const photos =
      input.postType === 'text'
        ? []
        : [
            ...(input.image ? [input.image] : []),
            ...(input.postType === 'multi_photo' ? (input.extraImages ?? []) : []),
          ].slice(0, 4);
    let mediaIds: string[] | undefined;
    for (const photo of photos) {
      const form = new FormData();
      form.set('media', new Blob([photo.bytes], { type: 'image/jpeg' }), 'post.jpg');
      form.set('media_category', 'tweet_image');
      const up = await call<{ data?: { id?: string } }>(ctx.fetch, 'X', `${API}/media/upload`, {
        headers: auth(ctx),
        body: form,
        timeoutMs: 120_000,
      });
      const id = up.data.data?.id;
      if (!id) throw new SocialApiError('X did not accept the image.');
      mediaIds = [...(mediaIds ?? []), id];
    }
    const { externalId } = await postTweet(ctx, {
      text: input.caption,
      ...(mediaIds ? { media: { media_ids: mediaIds } } : {}),
    });
    const handle = ctx.account.handle ?? 'i';
    return { externalId, url: `https://x.com/${handle}/status/${externalId}` };
  },

  /** GET /2/users/{id}/mentions (since the last one seen) and GET /2/dm_events (newest first). */
  async poll(ctx): Promise<PollResult> {
    const me = ctx.account.externalId;
    const state = (ctx.account.pollState ?? {}) as { sinceId?: string; lastDmId?: string };
    const events: InboundEvent[] = [];

    const q = new URLSearchParams({
      max_results: '50',
      'tweet.fields': 'created_at,conversation_id,author_id',
      expansions: 'author_id',
      'user.fields': 'name,username',
    });
    if (state.sinceId) q.set('since_id', state.sinceId);
    const m = await call<{
      data?: Tweet[];
      includes?: { users?: XUser[] };
      meta?: { newest_id?: string };
    }>(ctx.fetch, 'X', `${API}/users/${me}/mentions?${q.toString()}`, { headers: auth(ctx) });
    const users = names(m.data.includes?.users);
    for (const t of m.data.data ?? []) {
      if (!t.author_id || t.author_id === me) continue;
      const u = users.get(t.author_id);
      events.push({
        kind: 'comment',
        threadExternalId: `${t.conversation_id ?? t.id}:${t.author_id}`,
        externalId: t.id,
        direction: 'inbound',
        text: t.text,
        media: [],
        at: t.created_at ? new Date(t.created_at) : new Date(),
        participantId: t.author_id,
        participantName: u?.name ?? null,
        participantHandle: u?.username ? `@${u.username}` : null,
        authorName: u?.name ?? null,
        postExternalId: t.conversation_id ?? null,
        postUrl: u?.username ? `https://x.com/${u.username}/status/${t.id}` : null,
      });
    }

    const dq = new URLSearchParams({
      max_results: '50',
      event_types: 'MessageCreate',
      'dm_event.fields': 'id,text,sender_id,created_at,dm_conversation_id',
      expansions: 'sender_id',
      'user.fields': 'name,username',
    });
    const d = await call<{ data?: DmEvent[]; includes?: { users?: XUser[] } }>(
      ctx.fetch,
      'X',
      `${API}/dm_events?${dq.toString()}`,
      { headers: auth(ctx) },
    );
    const dmUsers = names(d.data.includes?.users);
    let newestDm: string | undefined;
    for (const e of d.data.data ?? []) {
      newestDm ??= e.id;
      if (state.lastDmId && e.id === state.lastDmId) break;
      if (!e.sender_id) continue;
      const outbound = e.sender_id === me;
      // 1:1 conversation ids are "<id>-<id>"; the other id is the person.
      const other = outbound
        ? (e.dm_conversation_id ?? '').split('-').find((p) => p && p !== me)
        : e.sender_id;
      if (!other) continue;
      const u = dmUsers.get(other);
      events.push({
        kind: 'dm',
        threadExternalId: other,
        externalId: e.id,
        direction: outbound ? 'outbound' : 'inbound',
        text: e.text ?? '',
        media: [],
        at: e.created_at ? new Date(e.created_at) : new Date(),
        participantId: other,
        participantName: u?.name ?? null,
        participantHandle: u?.username ? `@${u.username}` : null,
        authorName: outbound ? ctx.account.name : (u?.name ?? null),
      });
    }
    return {
      events,
      state: {
        sinceId: m.data.meta?.newest_id ?? state.sinceId,
        lastDmId: newestDm ?? state.lastDmId,
      },
    };
  },
};
