import { z } from 'zod';

/**
 * WhatsApp Cloud API webhook shapes, limited to fields confirmed in docs/integrations/meta-whatsapp.md.
 * Objects are loose: unknown fields are kept (we store the raw message too) and never rejected.
 */
const media = z.looseObject({
  id: z.string(),
  mime_type: z.string().optional(),
  sha256: z.string().optional(),
  caption: z.string().optional(),
  filename: z.string().optional(),
  url: z.string().optional(),
  voice: z.boolean().optional(),
});

export const waMessageSchema = z.looseObject({
  id: z.string(),
  timestamp: z.string(),
  type: z.string(),
  from: z.string().optional(),
  from_user_id: z.string().optional(),
  from_parent_user_id: z.string().optional(),
  text: z.looseObject({ body: z.string() }).optional(),
  image: media.optional(),
  video: media.optional(),
  audio: media.optional(),
  document: media.optional(),
  sticker: media.optional(),
  location: z
    .looseObject({
      latitude: z.number(),
      longitude: z.number(),
      name: z.string().optional(),
      address: z.string().optional(),
    })
    .optional(),
  contacts: z
    .array(
      z.looseObject({
        name: z.looseObject({ formatted_name: z.string().optional() }).optional(),
        phones: z.array(z.looseObject({ phone: z.string().optional() })).optional(),
      }),
    )
    .optional(),
  reaction: z.looseObject({ message_id: z.string(), emoji: z.string().optional() }).optional(),
  interactive: z
    .looseObject({
      type: z.string(),
      button_reply: z.looseObject({ id: z.string(), title: z.string() }).optional(),
      list_reply: z.looseObject({ id: z.string(), title: z.string() }).optional(),
      /** The customer's answer to our request to call them. */
      call_permission_reply: z.looseObject({ response: z.string() }).optional(),
    })
    .optional(),
  button: z.looseObject({ payload: z.string().optional(), text: z.string() }).optional(),
  /** A cart sent from the catalogue (webhooks reference, messages/order). */
  order: z
    .looseObject({
      catalog_id: z.string().optional(),
      text: z.string().optional(),
      product_items: z
        .array(
          z.looseObject({
            product_retailer_id: z.string(),
            quantity: z.coerce.number(),
            item_price: z.coerce.number().optional(),
            currency: z.string().optional(),
          }),
        )
        .default([]),
    })
    .optional(),
  system: z
    .looseObject({ body: z.string().optional(), wa_id: z.string().optional(), type: z.string() })
    .optional(),
  unsupported: z.looseObject({ type: z.string().optional() }).optional(),
  context: z.looseObject({ id: z.string().optional(), from: z.string().optional() }).optional(),
  /** Present when the customer tapped "Send message" on a Facebook or Instagram ad or post. */
  referral: z
    .looseObject({
      source_id: z.string().optional(),
      source_type: z.string().optional(),
      source_url: z.string().optional(),
      headline: z.string().optional(),
      body: z.string().optional(),
      media_type: z.string().optional(),
      image_url: z.string().optional(),
      video_url: z.string().optional(),
      thumbnail_url: z.string().optional(),
      ctwa_clid: z.string().optional(),
    })
    .optional(),
  errors: z.array(z.looseObject({ code: z.number().optional() })).optional(),
});
export type WaMessage = z.infer<typeof waMessageSchema>;

export const waStatusSchema = z.looseObject({
  id: z.string(),
  status: z.string(),
  timestamp: z.string(),
  recipient_id: z.string().optional(),
  recipient_user_id: z.string().optional(),
  errors: z
    .array(
      z.looseObject({
        code: z.number().optional(),
        title: z.string().optional(),
        message: z.string().optional(),
      }),
    )
    .optional(),
});
export type WaStatus = z.infer<typeof waStatusSchema>;

export const waContactSchema = z.looseObject({
  wa_id: z.string().optional(),
  user_id: z.string().optional(),
  parent_user_id: z.string().optional(),
  username: z.string().optional(),
  profile: z.looseObject({ name: z.string().optional() }).optional(),
});
export type WaContact = z.infer<typeof waContactSchema>;

export const waValueSchema = z.looseObject({
  messaging_product: z.string().optional(),
  metadata: z.looseObject({
    phone_number_id: z.string(),
    display_phone_number: z.string().optional(),
  }),
  contacts: z.array(waContactSchema).optional(),
  // Parsed item by item so one odd message never blocks the rest of the batch.
  messages: z.array(z.unknown()).optional(),
  statuses: z.array(z.unknown()).optional(),
});

export const waWebhookSchema = z.looseObject({
  object: z.string(),
  entry: z.array(
    z.looseObject({
      id: z.string(),
      changes: z.array(z.looseObject({ field: z.string(), value: z.unknown() })),
    }),
  ),
});

/** An item of `calls[]` on the `calls` webhook field (Calling API, read 2026-09-27). */
export const waCallSchema = z.looseObject({
  id: z.string(),
  from: z.string().optional(),
  to: z.string().optional(),
  from_user_id: z.string().optional(),
  from_parent_user_id: z.string().optional(),
  to_user_id: z.string().optional(),
  event: z.string(),
  timestamp: z.string(),
  direction: z.string().optional(),
  session: z.looseObject({ sdp_type: z.string(), sdp: z.string() }).optional(),
  /** On terminate: "Completed" or "Failed" (sometimes sent as a one-item list). */
  status: z.union([z.string(), z.array(z.string())]).optional(),
  start_time: z.string().optional(),
  end_time: z.string().optional(),
  duration: z.number().optional(),
});
export type WaCall = z.infer<typeof waCallSchema>;

/** `statuses[]` on the `calls` field: RINGING, ACCEPTED or REJECTED for calls we placed. */
export const waCallStatusSchema = z.looseObject({
  id: z.string(),
  type: z.literal('call'),
  status: z.string(),
  timestamp: z.string(),
});
export type WaCallStatus = z.infer<typeof waCallStatusSchema>;

export const waCallsValueSchema = z.looseObject({
  metadata: z.looseObject({ phone_number_id: z.string() }),
  contacts: z.array(waContactSchema).optional(),
  calls: z.array(z.unknown()).optional(),
  statuses: z.array(z.unknown()).optional(),
});

/**
 * The `message_template_status_update` field: a template was approved, rejected, paused…
 * (read 2026-10-05). `entry.id` is the WhatsApp Business Account.
 */
export const waTemplateStatusSchema = z.looseObject({
  event: z.string(),
  message_template_id: z.union([z.string(), z.number()]).transform(String),
  message_template_name: z.string().optional(),
  message_template_language: z.string().optional(),
  reason: z.string().nullish(),
  rejection_info: z.looseObject({ reason: z.string().optional() }).optional(),
});
