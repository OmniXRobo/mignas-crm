import { z } from 'zod';

const MB = 1024 * 1024;

/**
 * What WhatsApp accepts per media type (Meta "Supported media types", read 2026-09-27; see
 * docs/integrations/meta-whatsapp.md). Sending checks these before anything goes to Meta.
 */
export const WA_MEDIA_RULES = {
  image: { mimes: ['image/jpeg', 'image/png'], maxBytes: 5 * MB },
  video: { mimes: ['video/mp4', 'video/3gpp'], maxBytes: 16 * MB },
  audio: {
    mimes: ['audio/aac', 'audio/amr', 'audio/mpeg', 'audio/mp4', 'audio/ogg'],
    maxBytes: 16 * MB,
  },
  document: {
    mimes: [
      'text/plain',
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-powerpoint',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    ],
    maxBytes: 100 * MB,
  },
  sticker: { mimes: ['image/webp'], maxBytes: 500 * 1024 },
} as const;

export type SendableMediaKind = 'image' | 'video' | 'audio' | 'document';

/** Largest file we accept from Meta or from staff. */
export const MAX_MEDIA_BYTES = 100 * MB;

/** Base MIME type without parameters, lower case ("audio/ogg; codecs=opus" → "audio/ogg"). */
export function baseMime(mime: string): string {
  return (mime.split(';')[0] ?? '').trim().toLowerCase();
}

export type MediaCheck =
  { ok: true; kind: SendableMediaKind } | { ok: false; reason: 'type' | 'size'; maxBytes?: number };

/** Which WhatsApp message type a file goes out as, or why it cannot be sent. */
export function mediaKindFor(
  mime: string,
  size: number,
  preferred?: SendableMediaKind,
): MediaCheck {
  const m = baseMime(mime);
  const kinds: SendableMediaKind[] = preferred
    ? [preferred]
    : ['image', 'video', 'audio', 'document'];
  for (const kind of kinds) {
    const rule = WA_MEDIA_RULES[kind];
    if (!(rule.mimes as readonly string[]).includes(m)) continue;
    if (size > rule.maxBytes) return { ok: false, reason: 'size', maxBytes: rule.maxBytes };
    return { ok: true, kind };
  }
  return { ok: false, reason: 'type' };
}

/** Everything in the file picker's "accept" list. */
export const SENDABLE_MIMES: string[] = (['image', 'video', 'audio', 'document'] as const).flatMap(
  (k) => [...WA_MEDIA_RULES[k].mimes],
);

/** Fields sent with a file (multipart form fields, all strings). */
export const sendMediaFieldsSchema = z.object({
  clientId: z.uuid(),
  caption: z.string().trim().max(1024).optional(),
  replyToMessageId: z.uuid().optional(),
  /** "document" sends a photo or video as a file, uncompressed. */
  as: z.enum(['image', 'video', 'audio', 'document']).optional(),
  /** Recorded in FlyDesk with the microphone: sent as a WhatsApp voice message. */
  voice: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});
export type SendMediaFields = z.input<typeof sendMediaFieldsSchema>;

export const sendLocationSchema = z.object({
  clientId: z.uuid(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  name: z.string().trim().max(200).optional(),
  address: z.string().trim().max(500).optional(),
  replyToMessageId: z.uuid().optional(),
});
export type SendLocationRequest = z.infer<typeof sendLocationSchema>;

/**
 * Contact cards, as WhatsApp's "Contact" attachment (Cloud API `contacts` message). A phone with
 * a WhatsApp account shows Message and Save buttons to the customer.
 */
export const sendContactsSchema = z.object({
  clientId: z.uuid(),
  contacts: z
    .array(
      z.object({
        name: z.string().trim().min(1, 'Write the contact’s name.').max(200),
        phones: z
          .array(
            z
              .string()
              .trim()
              .regex(/^\+?[\d\s().-]{6,24}$/, 'Write a phone number, e.g. +971 50 123 4567.'),
          )
          .min(1, 'Add a phone number.')
          .max(5),
      }),
    )
    .min(1)
    .max(10),
  replyToMessageId: z.uuid().optional(),
});
export type SendContactsRequest = z.infer<typeof sendContactsSchema>;

export const forwardSchema = z.object({
  /** Up to five chats, as in WhatsApp. */
  conversationIds: z.array(z.uuid()).min(1).max(5),
  /** One id per forward click, so a retry never forwards twice. */
  clientId: z.uuid(),
});
export type ForwardRequest = z.infer<typeof forwardSchema>;

export interface ForwardResult {
  results: { conversationId: string; ok: boolean; error: string | null }[];
}

export const quickReplyInputSchema = z.object({
  /** Typed after "/" in the message box. Letters, digits, - and _. */
  shortcut: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[\p{L}\p{N}_-]{1,32}$/u, 'Use letters, numbers, - or _ (no spaces)'),
  body: z.string().trim().min(1).max(4096),
});
export type QuickReplyInput = z.infer<typeof quickReplyInputSchema>;

export interface QuickReplyView {
  id: string;
  shortcut: string;
  body: string;
  updatedAt: string;
  /** Hidden for the Founder's own entries (ADR 0015). */
  createdBy: { id: string; name: string } | null;
}

export interface ChatFileView {
  id: string;
  messageId: string;
  kind: string;
  mimeType: string | null;
  fileName: string | null;
  fileSize: number | null;
  status: 'pending' | 'stored' | 'failed';
  createdAt: string;
  direction: 'inbound' | 'outbound';
}
