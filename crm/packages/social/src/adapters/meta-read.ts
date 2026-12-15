import { call, SocialApiError } from '../http.js';
import type { InboundEvent } from '../types.js';
import type { AdapterContext, PollResult } from './types.js';

/**
 * Reads the latest Facebook and Instagram DMs and comments through the Graph API, so the social
 * inbox fills even when a webhook never arrives (the app was not subscribed to the Page, it is
 * still in development mode, or the Page was connected after the messages were sent). Webhooks
 * stay the fast path; every message is kept once by its platform id, so the two never double up.
 *
 * - Messenger: GET /{page-id}/conversations?platform=messenger&fields=participants,messages{…}
 * - Instagram DMs: GET /{page-id}/conversations?platform=instagram (the linked Page)
 * - Page comments: GET /{page-id}/posts?fields=comments{…,comments{…}}
 * - Instagram comments: GET /{ig-user-id}/media?fields=comments{…,replies{…}}
 */

const CONVERSATIONS = 25;
const MESSAGES = 20;
const POSTS = 10;
const COMMENTS = 25;

interface Person {
  id?: string | number;
  name?: string;
  username?: string;
}

interface GraphMessage {
  id: string;
  message?: string;
  created_time?: string;
  from?: Person;
  attachments?: {
    data?: { mime_type?: string; file_url?: string; image_data?: { url?: string } }[];
  };
}

interface Conversation {
  id: string;
  participants?: { data?: Person[] };
  messages?: { data?: GraphMessage[] };
}

interface FbComment {
  id: string;
  message?: string;
  created_time?: string;
  from?: Person;
  attachment?: { media?: { image?: { src?: string } } };
  comments?: { data?: FbComment[] };
}

interface FbPost {
  id: string;
  message?: string;
  permalink_url?: string;
  comments?: { data?: FbComment[] };
}

interface IgComment {
  id: string;
  text?: string;
  timestamp?: string;
  username?: string;
  from?: Person;
  replies?: { data?: IgComment[] };
}

interface IgMedia {
  id: string;
  caption?: string;
  permalink?: string;
  comments?: { data?: IgComment[] };
}

function url(ctx: AdapterContext, path: string, params: Record<string, string>): string {
  const q = new URLSearchParams(params);
  return `${ctx.deps.graphBase.replace(/\/$/, '')}/${ctx.deps.graphVersion}/${path}?${q.toString()}`;
}

async function get<T>(ctx: AdapterContext, path: string, params: Record<string, string>) {
  const r = await call<{ data?: T[] }>(ctx.fetch, 'Meta', url(ctx, path, params), {
    headers: { Authorization: `Bearer ${ctx.token}` },
  });
  return r.data.data ?? [];
}

const str = (v: string | number | undefined): string | null =>
  v === undefined || v === '' ? null : String(v);

const at = (v: string | undefined): Date => {
  const d = v ? new Date(v) : new Date();
  return Number.isNaN(d.getTime()) ? new Date() : d;
};

const preview = (text: string | undefined): string | null =>
  text?.trim() ? text.trim().slice(0, 140) : null;

/** Messenger or Instagram DMs; `me` is the Page id (Messenger) or the Instagram account id. */
export async function readConversations(
  ctx: AdapterContext,
  pageId: string,
  platform: 'messenger' | 'instagram',
  me: string,
): Promise<InboundEvent[]> {
  const ig = platform === 'instagram';
  const person = ig ? '{id,username,name}' : '{id,name}';
  const conversations = await get<Conversation>(ctx, `${pageId}/conversations`, {
    platform,
    fields: `participants,updated_time,messages.limit(${String(MESSAGES)}){id,message,created_time,from${person},attachments{mime_type,file_url,image_data}}`,
    limit: String(CONVERSATIONS),
  });
  const out: InboundEvent[] = [];
  for (const c of conversations) {
    const people = c.participants?.data ?? [];
    // Instagram lists the business account by its Instagram id; Messenger by the Page id.
    const other = people.find((p) => str(p.id) !== me && str(p.id) !== pageId);
    const otherId = str(other?.id);
    if (!otherId) continue;
    const handle = other?.username ? `@${other.username}` : null;
    for (const m of c.messages?.data ?? []) {
      const from = str(m.from?.id);
      const outbound = from !== otherId;
      out.push({
        kind: 'dm',
        threadExternalId: otherId,
        externalId: m.id,
        direction: outbound ? 'outbound' : 'inbound',
        text: m.message ?? '',
        media: (m.attachments?.data ?? [])
          .map((a) => ({
            type: a.mime_type?.split('/')[0] ?? 'file',
            url: a.image_data?.url ?? a.file_url ?? '',
          }))
          .filter((a) => a.url),
        at: at(m.created_time),
        participantId: otherId,
        participantName: other?.name ?? handle,
        participantHandle: handle,
      });
    }
  }
  return out;
}

/** Comments and their replies on the Page's latest posts. */
export async function readPageComments(
  ctx: AdapterContext,
  pageId: string,
): Promise<InboundEvent[]> {
  const comment = 'id,message,created_time,from,attachment';
  const posts = await get<FbPost>(ctx, `${pageId}/posts`, {
    fields: `id,message,permalink_url,comments.order(reverse_chronological).limit(${String(COMMENTS)}){${comment},comments.limit(${String(COMMENTS)}){${comment}}}`,
    limit: String(POSTS),
  });
  const out: InboundEvent[] = [];
  for (const p of posts) {
    const postUrl = p.permalink_url ?? `https://www.facebook.com/${p.id}`;
    for (const top of p.comments?.data ?? []) {
      const starter = str(top.from?.id);
      const starterIsPage = starter === pageId;
      for (const c of [top, ...(top.comments?.data ?? [])]) {
        const fromPage = str(c.from?.id) === pageId;
        const photo = c.attachment?.media?.image?.src;
        out.push({
          kind: 'comment',
          threadExternalId: top.id,
          externalId: c.id,
          direction: fromPage ? 'outbound' : 'inbound',
          text: c.message ?? '',
          media: photo ? [{ type: 'image', url: photo }] : [],
          at: at(c.created_time),
          participantId: starterIsPage ? null : starter,
          participantName: starterIsPage ? null : (top.from?.name ?? null),
          authorName: c.from?.name ?? null,
          postExternalId: p.id,
          postUrl,
          postPreview: preview(p.message),
        });
      }
    }
  }
  return out;
}

/** Comments and their replies on the Instagram account's latest posts. */
export async function readInstagramComments(
  ctx: AdapterContext,
  igId: string,
): Promise<InboundEvent[]> {
  const comment = 'id,text,timestamp,username,from';
  const media = await get<IgMedia>(ctx, `${igId}/media`, {
    fields: `id,caption,permalink,comments.limit(${String(COMMENTS)}){${comment},replies{${comment}}}`,
    limit: String(POSTS),
  });
  const out: InboundEvent[] = [];
  for (const m of media) {
    for (const top of m.comments?.data ?? []) {
      const starterId = str(top.from?.id);
      const starterIsMe = starterId === igId;
      const starterName = top.username ?? top.from?.username;
      const starterHandle = starterName ? `@${starterName}` : null;
      for (const c of [top, ...(top.replies?.data ?? [])]) {
        const name = c.username ?? c.from?.username;
        out.push({
          kind: 'comment',
          threadExternalId: top.id,
          externalId: c.id,
          direction: str(c.from?.id) === igId ? 'outbound' : 'inbound',
          text: c.text ?? '',
          media: [],
          at: at(c.timestamp),
          participantId: starterIsMe ? null : starterId,
          participantName: starterIsMe ? null : starterHandle,
          participantHandle: starterIsMe ? null : starterHandle,
          authorName: name ? `@${name}` : null,
          postExternalId: m.id,
          postUrl: m.permalink ?? null,
          postPreview: preview(m.caption),
        });
      }
    }
  }
  return out;
}

/**
 * Reads each part on its own, so one missing permission (say Instagram messages) does not stop
 * the others; the first failure is reported after what could be read has been kept.
 */
export async function readAll(
  parts: (() => Promise<InboundEvent[]>)[],
): Promise<PollResult & { error: Error | null }> {
  const events: InboundEvent[] = [];
  let error: Error | null = null;
  for (const part of parts) {
    try {
      events.push(...(await part()));
    } catch (e) {
      error ??= e instanceof Error ? e : new SocialApiError('Meta could not be read.');
    }
  }
  return { events, state: {}, error };
}

/** The reason a part of the read failed, as kept on the account for the settings screen. */
export function problemText(e: Error | null): string | null {
  return e ? e.message.slice(0, 300) : null;
}
