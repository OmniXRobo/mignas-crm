import type { PrismaClient } from '@flydesk/db';
import { z } from 'zod';
import { fileEvent } from './ingest.js';
import type { InboundEvent } from './types.js';

/**
 * Facebook Page and Instagram webhooks for the social inbox (ADR 0047): Messenger and Instagram
 * DMs (`entry[].messaging[]`), Page comments (`changes[]` field `feed`, item `comment`) and
 * Instagram comments (field `comments`). Our own app's sends come back as echoes or as comments
 * from the Page itself and are filed as outbound, once.
 */

const id = z.union([z.string(), z.number()]).transform(String);

const messagingSchema = z.looseObject({
  sender: z.looseObject({ id }),
  recipient: z.looseObject({ id }),
  timestamp: z.number().optional(),
  message: z
    .looseObject({
      mid: z.string(),
      text: z.string().optional(),
      is_echo: z.boolean().optional(),
      is_deleted: z.boolean().optional(),
      attachments: z
        .array(
          z.looseObject({
            type: z.string(),
            payload: z.looseObject({ url: z.string().optional() }).nullish(),
          }),
        )
        .optional(),
    })
    .optional(),
});

const feedValueSchema = z.looseObject({
  item: z.string(),
  verb: z.string(),
  comment_id: z.string().optional(),
  post_id: z.string().optional(),
  parent_id: z.string().optional(),
  message: z.string().optional(),
  created_time: z.union([z.number(), z.string()]).optional(),
  from: z.looseObject({ id, name: z.string().optional() }).optional(),
  post: z.looseObject({ permalink_url: z.string().optional() }).optional(),
  photo: z.string().optional(),
});

const igCommentSchema = z.looseObject({
  id: z.string(),
  text: z.string().optional(),
  parent_id: z.string().optional(),
  from: z.looseObject({ id, username: z.string().optional() }).optional(),
  media: z.looseObject({ id: z.string() }).optional(),
});

const webhookSchema = z.looseObject({
  object: z.string(),
  entry: z.array(
    z.looseObject({
      id,
      time: z.number().optional(),
      messaging: z.array(z.unknown()).optional(),
      changes: z.array(z.looseObject({ field: z.string(), value: z.unknown() })).optional(),
    }),
  ),
});

function when(v: number | string | undefined, fallback: number | undefined): Date {
  if (typeof v === 'number') return new Date(v < 1e12 ? v * 1000 : v);
  if (typeof v === 'string' && v) return new Date(v);
  return fallback ? new Date(fallback < 1e12 ? fallback * 1000 : fallback) : new Date();
}

/** The events in one Page or Instagram webhook entry, for the account whose id is `entry.id`. */
export function metaEvents(
  object: 'page' | 'instagram',
  entry: {
    id: string;
    time?: number;
    messaging?: unknown[];
    changes?: { field: string; value: unknown }[];
  },
): InboundEvent[] {
  const me = entry.id;
  const out: InboundEvent[] = [];
  for (const raw of entry.messaging ?? []) {
    const m = messagingSchema.safeParse(raw);
    if (!m.success || !m.data.message || m.data.message.is_deleted) continue;
    const echo = m.data.message.is_echo === true || m.data.sender.id === me;
    const other = echo ? m.data.recipient.id : m.data.sender.id;
    out.push({
      kind: 'dm',
      threadExternalId: other,
      externalId: m.data.message.mid,
      direction: echo ? 'outbound' : 'inbound',
      text: m.data.message.text ?? '',
      media: (m.data.message.attachments ?? [])
        .filter((a) => a.payload?.url)
        .map((a) => ({ type: a.type, url: a.payload?.url ?? '' })),
      at: when(m.data.timestamp, entry.time),
      participantId: other,
    });
  }
  for (const change of entry.changes ?? []) {
    if (object === 'page' && change.field === 'feed') {
      const v = feedValueSchema.safeParse(change.value);
      if (!v.success || v.data.item !== 'comment' || v.data.verb !== 'add' || !v.data.comment_id)
        continue;
      const top =
        v.data.parent_id && v.data.parent_id !== v.data.post_id
          ? v.data.parent_id
          : v.data.comment_id;
      const fromPage = v.data.from?.id === me;
      out.push({
        kind: 'comment',
        threadExternalId: top,
        externalId: v.data.comment_id,
        direction: fromPage ? 'outbound' : 'inbound',
        text: v.data.message ?? '',
        media: v.data.photo ? [{ type: 'image', url: v.data.photo }] : [],
        at: when(v.data.created_time, entry.time),
        participantId: top === v.data.comment_id && !fromPage ? (v.data.from?.id ?? null) : null,
        participantName:
          top === v.data.comment_id && !fromPage ? (v.data.from?.name ?? null) : null,
        authorName: v.data.from?.name ?? null,
        postExternalId: v.data.post_id ?? null,
        postUrl:
          v.data.post?.permalink_url ??
          (v.data.post_id ? `https://www.facebook.com/${v.data.post_id}` : null),
      });
    }
    if (object === 'instagram' && change.field === 'comments') {
      const v = igCommentSchema.safeParse(change.value);
      if (!v.success) continue;
      const top = v.data.parent_id ?? v.data.id;
      const fromMe = v.data.from?.id === me;
      const handle = v.data.from?.username ? `@${v.data.from.username}` : null;
      out.push({
        kind: 'comment',
        threadExternalId: top,
        externalId: v.data.id,
        direction: fromMe ? 'outbound' : 'inbound',
        text: v.data.text ?? '',
        media: [],
        at: when(undefined, entry.time),
        participantId: top === v.data.id && !fromMe ? (v.data.from?.id ?? null) : null,
        participantName: top === v.data.id && !fromMe ? handle : null,
        participantHandle: top === v.data.id && !fromMe ? handle : null,
        authorName: handle,
        postExternalId: v.data.media?.id ?? null,
      });
    }
  }
  return out;
}

/** Fields this module files; the lead forms code ignores them quietly. */
export const SOCIAL_PAGE_FIELDS: ReadonlySet<string> = new Set(['feed']);

/**
 * Files a Page or Instagram webhook into the social inbox. Accounts not connected for social are
 * skipped (a Page may be connected only for lead forms).
 */
export async function ingestSocialWebhook(
  prisma: PrismaClient,
  payload: unknown,
): Promise<{ messages: number; skipped: string[] }> {
  const out = { messages: 0, skipped: [] as string[] };
  const parsed = webhookSchema.safeParse(payload);
  if (!parsed.success || (parsed.data.object !== 'page' && parsed.data.object !== 'instagram')) {
    out.skipped.push('not a Page or Instagram webhook');
    return out;
  }
  const object = parsed.data.object;
  const platform = object === 'page' ? 'facebook' : 'instagram';
  for (const entry of parsed.data.entry) {
    const events = metaEvents(object, entry);
    if (!events.length) continue;
    const accounts = await prisma.socialAccount.findMany({
      where: { platform, externalId: entry.id, enabled: true },
      select: { id: true, organizationId: true },
    });
    if (!accounts.length) {
      out.skipped.push(`${platform} account ${entry.id} is not connected to the social inbox`);
      continue;
    }
    for (const account of accounts) {
      for (const e of events) {
        if (await fileEvent(prisma, account, e)) out.messages++;
      }
    }
  }
  return out;
}
