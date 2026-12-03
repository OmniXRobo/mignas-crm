import type { MediaKind, MessageContent } from '@flydesk/shared';
import type { WaMessage } from './payload.js';

export interface MediaRef {
  kind: MediaKind;
  mediaId: string;
  mimeType?: string;
  sha256?: string;
  fileName?: string;
  url?: string;
}

export interface NormalizedMessage {
  content: MessageContent;
  media: MediaRef | null;
  /** Provider message this one replies to (quoted reply). */
  replyToExternalId: string | null;
}

const MEDIA_KINDS: readonly MediaKind[] = ['image', 'video', 'audio', 'document', 'sticker'];

function isMediaKind(t: string): t is MediaKind {
  return (MEDIA_KINDS as readonly string[]).includes(t);
}

/** Turns one WhatsApp message into our channel-neutral content. Unknown types stay visible. */
export function normalizeWaMessage(m: WaMessage): NormalizedMessage {
  const replyToExternalId = m.context?.id ?? null;
  const base = { media: null, replyToExternalId };

  if (m.type === 'text' && m.text) return { ...base, content: { kind: 'text', body: m.text.body } };

  if (isMediaKind(m.type)) {
    const obj = m[m.type];
    if (obj) {
      return {
        replyToExternalId,
        content: {
          kind: m.type,
          ...(obj.caption ? { caption: obj.caption } : {}),
          ...(obj.filename ? { fileName: obj.filename } : {}),
          ...(obj.mime_type ? { mimeType: obj.mime_type } : {}),
          ...(m.type === 'audio' && obj.voice !== undefined ? { voice: obj.voice } : {}),
        },
        media: {
          kind: m.type,
          mediaId: obj.id,
          ...(obj.mime_type ? { mimeType: obj.mime_type } : {}),
          ...(obj.sha256 ? { sha256: obj.sha256 } : {}),
          ...(obj.filename ? { fileName: obj.filename } : {}),
          ...(obj.url ? { url: obj.url } : {}),
        },
      };
    }
  }

  if (m.type === 'location' && m.location) {
    const l = m.location;
    return {
      ...base,
      content: {
        kind: 'location',
        latitude: l.latitude,
        longitude: l.longitude,
        ...(l.name ? { name: l.name } : {}),
        ...(l.address ? { address: l.address } : {}),
      },
    };
  }

  if (m.type === 'contacts' && m.contacts) {
    return {
      ...base,
      content: {
        kind: 'contacts',
        contacts: m.contacts.map((c) => ({
          name: c.name?.formatted_name ?? '',
          phones: (c.phones ?? []).flatMap((p) => (p.phone ? [p.phone] : [])),
        })),
      },
    };
  }

  if (m.type === 'reaction' && m.reaction) {
    return {
      ...base,
      content: {
        kind: 'reaction',
        emoji: m.reaction.emoji ?? '',
        targetExternalId: m.reaction.message_id,
      },
    };
  }

  if (m.type === 'interactive' && m.interactive) {
    const r = m.interactive.button_reply ?? m.interactive.list_reply;
    if (r) return { ...base, content: { kind: 'reply', title: r.title, id: r.id } };
    const call = m.interactive.call_permission_reply;
    if (call) {
      const allowed = call.response === 'accept';
      return {
        ...base,
        content: {
          kind: 'reply',
          title: allowed ? 'Allowed calls' : 'Did not allow calls',
          id: allowed ? 'call_permission:accept' : 'call_permission:reject',
        },
      };
    }
  }

  if (m.type === 'order' && m.order) {
    const o = m.order;
    return {
      ...base,
      content: {
        kind: 'order',
        ...(o.catalog_id ? { catalogId: o.catalog_id } : {}),
        ...(o.text ? { text: o.text } : {}),
        items: o.product_items.map((i) => ({
          retailerId: i.product_retailer_id,
          quantity: i.quantity,
          ...(i.item_price !== undefined ? { itemPrice: i.item_price } : {}),
          ...(i.currency ? { currency: i.currency } : {}),
        })),
      },
    };
  }

  if (m.type === 'button' && m.button) {
    return {
      ...base,
      content: {
        kind: 'reply',
        title: m.button.text,
        ...(m.button.payload ? { id: m.button.payload } : {}),
      },
    };
  }

  if (m.type === 'system' && m.system) {
    return { ...base, content: { kind: 'system', body: m.system.body ?? m.system.type } };
  }

  return {
    ...base,
    content: {
      kind: 'unsupported',
      ...(m.unsupported?.type ? { providerType: m.unsupported.type } : { providerType: m.type }),
    },
  };
}

/** One-line preview for the chat list. */
export function previewOf(content: MessageContent): string {
  switch (content.kind) {
    case 'text':
      return content.body.slice(0, 200);
    case 'image':
    case 'video':
    case 'document':
    case 'sticker':
      return (content.caption ?? content.fileName ?? '').slice(0, 200);
    case 'audio':
      return '';
    case 'location':
      return content.name ?? content.address ?? '';
    case 'contacts':
      return content.contacts.map((c) => c.name).join(', ');
    case 'reaction':
      return content.emoji;
    case 'reply':
      return content.title;
    case 'template':
      return (content.body ?? content.name).slice(0, 200);
    case 'system':
      return content.body;
    case 'products':
      return (content.header ?? content.items[0]?.name ?? content.body ?? '').slice(0, 200);
    case 'catalog':
      return content.body.slice(0, 200);
    case 'order':
      return (content.text ?? '').slice(0, 200);
    case 'unsupported':
    case 'call':
      return '';
  }
}
