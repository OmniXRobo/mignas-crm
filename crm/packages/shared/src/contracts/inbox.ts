import { z } from 'zod';
import {
  dealInputSchema,
  type DealView,
  type MoneyTotal,
  PIPELINE_STAGES,
  type PipelineStage,
  stageClosed,
} from './pipeline.js';

/**
 * Normalised message content, the same for every channel. The web renders this; the raw provider
 * object is stored beside it for audit and re-parsing.
 */
export const mediaKindSchema = z.enum(['image', 'video', 'audio', 'document', 'sticker']);
export type MediaKind = z.infer<typeof mediaKindSchema>;

export const messageContentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), body: z.string() }),
  z.object({
    kind: mediaKindSchema,
    caption: z.string().optional(),
    fileName: z.string().optional(),
    mimeType: z.string().optional(),
    /** Audio recorded with the WhatsApp voice-note button. */
    voice: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('location'),
    latitude: z.number(),
    longitude: z.number(),
    name: z.string().optional(),
    address: z.string().optional(),
  }),
  z.object({
    kind: z.literal('contacts'),
    contacts: z.array(z.object({ name: z.string(), phones: z.array(z.string()) })),
  }),
  z.object({
    kind: z.literal('reaction'),
    /** Empty when the reaction was removed. */
    emoji: z.string(),
    targetExternalId: z.string(),
  }),
  /** A tapped button or list row. */
  z.object({ kind: z.literal('reply'), title: z.string(), id: z.string().optional() }),
  z.object({
    kind: z.literal('template'),
    name: z.string(),
    language: z.string(),
    /** The texts as the customer saw them, variables filled in. */
    header: z.string().optional(),
    body: z.string().optional(),
    footer: z.string().optional(),
    buttons: z.array(z.string()).optional(),
  }),
  z.object({ kind: z.literal('system'), body: z.string() }),
  /** A WhatsApp voice call, added to the chat when it ends. */
  z.object({
    kind: z.literal('call'),
    direction: z.enum(['inbound', 'outbound']),
    outcome: z.enum(['completed', 'missed', 'rejected', 'failed']),
    durationSec: z.number().int().nonnegative().optional(),
  }),
  /** One product (WhatsApp single-product message) or several (multi-product), ADR 0042. */
  z.object({
    kind: z.literal('products'),
    catalogId: z.string(),
    header: z.string().optional(),
    body: z.string().optional(),
    footer: z.string().optional(),
    items: z.array(
      z.object({
        retailerId: z.string(),
        name: z.string().optional(),
        price: z.string().optional(),
      }),
    ),
  }),
  /** The business's whole catalogue, opened from a button. */
  z.object({ kind: z.literal('catalog'), body: z.string(), footer: z.string().optional() }),
  /** A cart the customer sent from the catalogue. */
  z.object({
    kind: z.literal('order'),
    catalogId: z.string().optional(),
    text: z.string().optional(),
    items: z.array(
      z.object({
        retailerId: z.string(),
        quantity: z.number(),
        itemPrice: z.number().optional(),
        currency: z.string().optional(),
      }),
    ),
  }),
  z.object({ kind: z.literal('unsupported'), providerType: z.string().optional() }),
]);
export type MessageContent = z.infer<typeof messageContentSchema>;

export const messageStatusSchema = z.enum([
  'received',
  'queued',
  'sent',
  'delivered',
  'read',
  'played',
  'failed',
]);
export type MessageStatusValue = z.infer<typeof messageStatusSchema>;

export const attachmentViewSchema = z.object({
  id: z.uuid(),
  kind: z.string(),
  mimeType: z.string().nullable(),
  fileName: z.string().nullable(),
  fileSize: z.number().int().nullable(),
  status: z.enum(['pending', 'stored', 'failed']),
});
export type AttachmentView = z.infer<typeof attachmentViewSchema>;

export const messageViewSchema = z.object({
  id: z.uuid(),
  createdAt: z.string(),
  direction: z.enum(['inbound', 'outbound']),
  type: z.string(),
  status: messageStatusSchema,
  content: messageContentSchema,
  replyToExternalId: z.string().nullable(),
  externalId: z.string().nullable(),
  sentBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  error: z.string().nullable(),
  attachments: z.array(attachmentViewSchema),
  reactions: z.array(z.object({ emoji: z.string(), direction: z.enum(['inbound', 'outbound']) })),
  /**
   * `business_app`: sent or received on a consultant's WhatsApp Business phone app;
   * `history`: copied from that phone's past chats (ADR 0034); `export`: imported from WhatsApp's
   * "Export chat" file (ADR 0035). Null for CRM and Cloud API messages.
   */
  origin: z.enum(['business_app', 'history', 'export']).nullable(),
});
export type MessageView = z.infer<typeof messageViewSchema>;

export const LABEL_COLORS = [
  'green',
  'blue',
  'amber',
  'red',
  'teal',
  'gray',
  'purple',
  'orange',
] as const;
export type LabelColor = (typeof LABEL_COLORS)[number];

export const conversationSummarySchema = z.object({
  id: z.uuid(),
  status: z.enum(['open', 'snoozed', 'resolved']),
  contact: z.object({
    id: z.uuid(),
    displayName: z.string(),
    phone: z.string().nullable(),
    username: z.string().nullable(),
    /** lead, client, traveller, corporate or supplier. */
    type: z.string(),
    /** The business's own client status (ADR 0037). */
    status: z
      .object({ id: z.uuid(), name: z.string(), color: z.enum(LABEL_COLORS), closed: z.boolean() })
      .nullable(),
  }),
  channel: z.object({ id: z.uuid(), name: z.string(), kind: z.string() }),
  assignee: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  /** Taken by someone the viewer may not see; shown as "Management". */
  heldByManagement: z.boolean(),
  lastMessageAt: z.string().nullable(),
  lastMessagePreview: z.string().nullable(),
  lastMessageDirection: z.enum(['inbound', 'outbound']).nullable(),
  lastMessageKind: z.string().nullable(),
  unreadCount: z.number().int(),
  /** When the 24-hour customer-service window closes; null if the contact never wrote. */
  windowClosesAt: z.string().nullable(),
  labels: z.array(z.object({ id: z.uuid(), name: z.string(), color: z.enum(LABEL_COLORS) })),
  /** The Facebook or Instagram ad the customer last came from (ADR 0028). */
  ad: z
    .object({ id: z.uuid(), headline: z.string().nullable(), url: z.string().nullable() })
    .nullable(),
});
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;

export const sendTextSchema = z.object({
  body: z.string().trim().min(1).max(4096),
  /** Our id of the message being quoted. */
  replyToMessageId: z.uuid().optional(),
  /** Client-generated id so a retried send never posts twice. */
  clientId: z.uuid(),
});
export type SendTextRequest = z.infer<typeof sendTextSchema>;

export const noteSchema = z.object({ body: z.string().trim().min(1).max(4000) });

export const assignSchema = z.object({ assigneeId: z.uuid().nullable() });

/** Hand many chats to one colleague (or back to the open queue) in one go. */
export const bulkAssignSchema = z.object({
  conversationIds: z.array(z.uuid()).min(1).max(500),
  assigneeId: z.uuid().nullable(),
});
export type BulkAssignRequest = z.input<typeof bulkAssignSchema>;
export interface BulkAssignResult {
  /** Chats that changed hands. */
  assigned: number;
  /** Already with that person. */
  unchanged: number;
  /** Not found or outside what the actor may assign. */
  skipped: number;
}

/** A colleague who can be given chats, with how many open chats they hold now. */
export interface StaffOption {
  id: string;
  name: string;
  openChats: number;
}

/** The people new chats on one number are shared among (ADR 0027); empty switches it off. */
export const autoAssignInputSchema = z.object({
  userIds: z.array(z.uuid()).max(100),
});
export type AutoAssignInput = z.infer<typeof autoAssignInputSchema>;

export interface AutoAssignView {
  channelAccountId: string;
  name: string;
  phone: string | null;
  /** In the order chosen; people who left are dropped. */
  userIds: string[];
  /** Whether this viewer may change it (company-wide, or the number's own department). */
  canEdit: boolean;
}

/** A click-to-WhatsApp ad or post customers came from, and who its new chats go to (ADR 0028). */
export interface AdSourceView {
  id: string;
  channelAccountId: string;
  numberName: string;
  /** "ad" or "post". */
  sourceType: string;
  headline: string | null;
  body: string | null;
  url: string | null;
  thumbnailUrl: string | null;
  /** Chats whose latest ad this is. */
  chats: number;
  firstSeenAt: string;
  lastSeenAt: string;
  /** In the order chosen; empty means the number's own "Share new chats" setting applies. */
  userIds: string[];
  canEdit: boolean;
}

export const conversationStatusUpdateSchema = z.object({
  status: z.enum(['open', 'snoozed', 'resolved']),
});

export const channelAccountInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  wabaId: z
    .string()
    .trim()
    .regex(/^\d{5,30}$/, 'Digits only, copied from Meta'),
  phoneNumberId: z
    .string()
    .trim()
    .regex(/^\d{5,30}$/, 'Digits only, copied from Meta'),
  /** Omit to keep the stored token when editing. */
  accessToken: z.string().trim().min(20).max(1000).optional(),
  /** New chats on this number go to this department. */
  departmentKey: z.string().min(1).optional(),
});
export type ChannelAccountInput = z.infer<typeof channelAccountInputSchema>;

/** 24 hours after the contact's last inbound message (WhatsApp customer-service window). */
export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Our Meta app: App ID and App Secret from developers.facebook.com > App settings > Basic. */
export const metaAppInputSchema = z.object({
  appId: z
    .string()
    .trim()
    .regex(/^\d{5,30}$/, 'Digits only, copied from Meta'),
  /** Omit to keep the stored secret when editing. */
  appSecret: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{16,128}$/, 'Copy the App Secret exactly as Meta shows it')
    .optional(),
  /**
   * Embedded Signup configuration id (Facebook Login for Business > Configurations), needed to
   * link consultants' WhatsApp Business app numbers (ADR 0034). Empty clears it.
   */
  signupConfigId: z
    .string()
    .trim()
    .regex(/^(\d{5,30})?$/, 'Digits only, copied from Meta')
    .optional(),
});
export type MetaAppInput = z.infer<typeof metaAppInputSchema>;

export interface ChannelAccountView {
  id: string;
  name: string;
  wabaId: string | null;
  phoneNumberId: string | null;
  displayPhone: string | null;
  department: { key: string; name: string } | null;
  enabled: boolean;
  /** WhatsApp calling switched on for this number. */
  callingEnabled: boolean;
  tokenSet: boolean;
  lastWebhookAt: string | null;
  /** Set for a consultant's number that stays in the WhatsApp Business phone app (ADR 0034). */
  businessApp: BusinessAppStatus | null;
}

/** How a linked WhatsApp Business app number is doing (ADR 0034). */
export interface BusinessAppStatus {
  owner: { id: string; name: string } | null;
  linkedAt: string | null;
  /** When contacts / history were asked for; null means not yet (allowed once, within 24 hours). */
  contactsSyncAt: string | null;
  historySyncAt: string | null;
  /** 0-100; 100 means all past chats are in. */
  historyProgress: number | null;
  syncError: string | null;
  /** Meta removed the link, e.g. the phone app was not opened for about 14 days. */
  disconnectedAt: string | null;
  disconnectReason: string | null;
  /** Contacts or history can still be asked for (less than 24 hours since linking). */
  canSync: boolean;
}

/** What the Embedded Signup popup gave the browser, sent on to link the number (ADR 0034). */
export const linkBusinessAppSchema = z.object({
  /** authResponse.code from FB.login; valid for about 30 seconds. */
  code: z.string().trim().min(10).max(2000),
  wabaId: z
    .string()
    .trim()
    .regex(/^\d{5,30}$/),
  phoneNumberId: z
    .string()
    .trim()
    .regex(/^\d{5,30}$/),
  name: z.string().trim().min(1).max(80),
  /** The consultant whose phone this is; every chat on the number becomes theirs. */
  ownerUserId: z.uuid(),
});
export type LinkBusinessAppInput = z.infer<typeof linkBusinessAppSchema>;

export const businessAppOwnerSchema = z.object({ userId: z.uuid() });

/** Everything the WhatsApp connection screen shows (Founder only: integration.manage). */
export interface WhatsAppSetupView {
  app: { appId: string; secretSet: boolean; signupConfigId: string | null } | null;
  /** People a WhatsApp Business app number can belong to. */
  staff: { id: string; name: string }[];
  /** Graph API version for the Facebook SDK in the Embedded Signup popup. */
  graphVersion: string;
  /** Paste into Meta: App > WhatsApp > Configuration > Callback URL. */
  callbackUrl: string;
  /** Paste into Meta next to the callback URL; created when the app is first saved. */
  verifyToken: string | null;
  accounts: ChannelAccountView[];
  /** For the "new chats go to" picker. */
  departments: { key: string; name: string }[];
}

/** Result of checking a number against Meta. */
export interface ChannelCheck {
  ok: boolean;
  steps: { key: 'token' | 'number' | 'subscription'; ok: boolean; detail: string }[];
}

export const conversationListQuerySchema = z.object({
  /** mine: assigned to me · queue: unassigned in my departments · all: everything I may see. */
  view: z.enum(['mine', 'queue', 'all']).default('all'),
  status: z.enum(['open', 'resolved', 'all']).default('open'),
  search: z.string().trim().min(1).max(100).optional(),
  channelAccountId: z.uuid().optional(),
  /** Only chats held by this colleague. */
  assigneeId: z.uuid().optional(),
  /** Only chats with this label. */
  labelId: z.uuid().optional(),
  /** Only chats whose client has this status; `none` for clients without one (ADR 0037). */
  statusId: z.union([z.uuid(), z.literal('none')]).optional(),
  /** lastMessageAt of the last row of the previous page. */
  before: z.iso.datetime({ offset: true }).optional(),
  /** The next page: chatListCursor() of the previous page's last row. */
  cursor: z
    .string()
    .regex(/^(\d{4}-\d\d-\d\dT[\d:.]+Z|none)\|[0-9a-f-]{36}$/)
    .optional(),
  /** Only people of this kind (the Clients page). */
  contactType: z.enum(['lead', 'client', 'traveller', 'corporate', 'supplier']).optional(),
  /** unread: has unread messages · waiting: the customer wrote last (oldest first). */
  filter: z.enum(['unread', 'waiting']).optional(),
});

export interface InboxCounts {
  /** Open chats assigned to me. */
  mine: number;
  /** Open unassigned chats I can see. */
  queue: number;
  /** Open chats I can see with unread messages. */
  unread: number;
  /** Of mine and the queue, chats with unread messages: the badge and alerts. */
  alertUnread: number;
  /** Newest customer message in mine and the queue; a change means "new message". */
  latestInboundAt: string | null;
}

/** Where the chat list continues after this row (newest message first, chats without last). */
export function chatListCursor(c: { lastMessageAt: string | null; id: string }): string {
  return `${c.lastMessageAt ? new Date(c.lastMessageAt).toISOString() : 'none'}|${c.id}`;
}
export type ConversationListQuery = z.input<typeof conversationListQuerySchema>;

export interface NoteView {
  id: string;
  body: string;
  author: { id: string; name: string } | null;
  createdAt: string;
}

/**
 * One change of who holds a chat (ADR 0032). `by` is null and `system` true when it happened
 * automatically or was done by someone the viewer may not see (the Founder): "System Assign".
 */
export interface AssignmentEventView {
  id: string;
  at: string;
  method: string;
  /** Null: back to the queue, or to someone hidden (then `toManagement`). */
  to: { id: string; name: string } | null;
  toManagement: boolean;
  by: { id: string; name: string } | null;
  system: boolean;
}

export interface ConversationDetail extends ConversationSummary {
  contact: ConversationSummary['contact'] & {
    type: string;
    bsuid: string | null;
    profileName: string | null;
    preferredLanguage: string | null;
    /** Client details by field id (ADR 0044). */
    fields: Record<string, string>;
    /** The client's deal (ADR 0064). */
    deal: DealView;
  };
  department: { key: string; name: string } | null;
  /** What the viewer may do here. */
  can: { reply: boolean; assign: boolean; claim: boolean; call: boolean };
  /**
   * Why replying is blocked, if it is: the number is paused or not connected, no permission, or
   * the customer wrote STOP on a QR-linked number (ADR 0073).
   */
  replyBlockedReason: 'channel_unavailable' | 'no_permission' | 'opted_out' | null;
  /**
   * False when more than 24 hours passed since the customer last wrote. The CRM still sends
   * (ADR 0055); Meta usually refuses anything but a template then, and the chat says so.
   */
  windowOpen: boolean;
  /**
   * True for a chat on a consultant's WhatsApp Business app number (ADR 0034). Replies sent here
   * go out on that number through the Cloud API and also show on the consultant's phone (ADR 0053).
   */
  businessApp: boolean;
  /**
   * True on a number linked by QR code (ADR 0073): no templates, products or 24-hour window, but
   * a daily limit, and messages wait their turn before they go out.
   */
  qr: boolean;
  /**
   * For a chat on a consultant's phone app (ADR 0034): the main number it can be continued on in
   * the CRM, or null when there is none. Null for every other chat.
   */
  handover: { channelName: string } | null;
}

export interface MessagePage {
  messages: MessageView[];
  /** Pass as `before` to load older messages; null when there are none. */
  nextBefore: string | null;
}

// ───────────── Calls ─────────────

export type CallStatusView =
  'ringing' | 'connecting' | 'in_progress' | 'completed' | 'missed' | 'rejected' | 'failed';

export interface CallView {
  id: string;
  conversationId: string;
  direction: 'inbound' | 'outbound';
  status: CallStatusView;
  contact: { displayName: string; phone: string | null };
  /** The customer's SDP (their offer, or their answer to our call); null until known. */
  remoteSdp: string | null;
  /** Who placed or answered it; "Management" when that is someone the viewer may not see. */
  handledBy: { id: string; name: string } | null;
  createdAt: string;
  answeredAt: string | null;
  endedAt: string | null;
  durationSec: number | null;
  error: string | null;
}

/** Browser WebRTC setup for calls. */
export interface CallConfig {
  iceServers: { urls: string | string[]; username?: string; credential?: string }[];
}

/** Our SDP, sent once ICE gathering has finished (WhatsApp takes no trickled candidates). */
export const callSdpSchema = z.object({ sdp: z.string().min(10).max(20_000) });

export const startCallSchema = callSdpSchema.extend({ clientId: z.uuid() });

/** Asks the customer to allow WhatsApp calls from this number. */
export const callPermissionRequestSchema = z.object({ clientId: z.uuid() });

export const callingSettingSchema = z.object({ enabled: z.boolean() });

// ───────────── Live updates ─────────────

/** Redis channel the worker and the API publish live updates on (ADR 0020). */
export const LIVE_CHANNEL = 'flydesk:live';

/** Colleagues writing a reply in a chat right now; null names someone shown as "Management". */
export interface TypingNow {
  people: { name: string | null }[];
}

/**
 * What changed, never the data itself: the browser refetches what it shows, through the usual
 * permission checks. inbox: chats, messages or ticks changed; calls: a call rang or changed.
 */
export type LiveTopic = 'inbox' | 'calls' | 'typing' | 'social';
export interface LiveEvent {
  topics: LiveTopic[];
}

// ───────────── New chats ─────────────

/**
 * A phone number as staff type it ("+971 50 123 4567", "00971501234567") to WhatsApp's digits
 * ("971501234567"), or null when it is not a full international number.
 */
export function waDigits(input: string): string | null {
  let s = input.trim().replace(/[\s().-]/g, '');
  if (s.startsWith('+')) s = s.slice(1);
  else if (s.startsWith('00')) s = s.slice(2);
  else return null;
  return /^[1-9]\d{7,14}$/.test(s) ? s : null;
}

export const startChatSchema = z.object({
  channelAccountId: z.uuid(),
  phone: z
    .string()
    .trim()
    .max(32)
    .refine(
      (v) => waDigits(v) !== null,
      'Type the full number with the country code, like +971 50 123 4567',
    ),
  /** Used only when the person is new to FlyDesk. */
  name: z.string().trim().max(120).optional(),
});
export type StartChatRequest = z.input<typeof startChatSchema>;

export interface StartChatResult {
  conversationId: string;
  /** False when FlyDesk already had a chat with this number. */
  created: boolean;
}

/** A WhatsApp number staff can start chats from. */
export interface ChannelOption {
  id: string;
  name: string;
  displayPhone: string | null;
  /** `qr`: a consultant's number linked by QR code (ADR 0073), with daily limits. */
  link: 'meta' | 'qr';
}

// ───────────── Contact details ─────────────

export const CONTACT_TYPES = ['lead', 'client', 'traveller', 'corporate', 'supplier'] as const;
export const CONTACT_LANGUAGES = ['en', 'ar'] as const;

/** What staff can change about the person from the chat (ADR 0021). */
export const updateChatContactSchema = z
  .object({
    displayName: z.string().trim().min(1).max(120).optional(),
    type: z.enum(CONTACT_TYPES).optional(),
    preferredLanguage: z.enum(CONTACT_LANGUAGES).nullable().optional(),
    /** One of the client statuses, or null to clear it (ADR 0037). */
    statusId: z.uuid().nullable().optional(),
    /** Client details by field id (ADR 0044); null or an empty text clears one. Others are kept. */
    fields: z
      .record(z.uuid(), z.string().trim().max(500).nullable())
      .refine((v) => Object.keys(v).length <= 50, 'Too many fields')
      .optional(),
    /** The client's deal (ADR 0064); only the parts sent change. */
    deal: dealInputSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

// ───────────── Labels ─────────────

export const labelInputSchema = z.object({
  name: z.string().trim().min(1).max(40),
  color: z.enum(LABEL_COLORS),
});
export type LabelInput = z.infer<typeof labelInputSchema>;

export interface LabelView {
  id: string;
  name: string;
  color: LabelColor;
  /** Open chats with this label that the viewer can see. */
  openChats: number;
}

export const setLabelsSchema = z.object({ labelIds: z.array(z.uuid()).max(20) });

// ───────────── Client statuses (ADR 0037) ─────────────

export const clientStatusInputSchema = z
  .object({
    name: z.string().trim().min(1).max(40),
    color: z.enum(LABEL_COLORS),
    /**
     * The brokerage stage (ADR 0064). Older clients send only `closed`: then a closed status is
     * won and an open one open.
     */
    stage: z.enum(PIPELINE_STAGES).optional(),
    /** The client's journey ends here (won, lost): not counted as in progress. */
    closed: z.boolean().default(false),
  })
  .transform((v) => {
    const stage: PipelineStage = v.stage ?? (v.closed ? 'won' : 'open');
    return { name: v.name, color: v.color, stage, closed: stageClosed(stage) };
  });
export type ClientStatusInput = z.input<typeof clientStatusInputSchema>;

export interface ClientStatusView {
  id: string;
  name: string;
  color: LabelColor;
  position: number;
  closed: boolean;
  stage: PipelineStage;
  /** Clients in this status whose chats the viewer can see. */
  clients: number;
}

/** The whole list in its new order. */
export const clientStatusOrderSchema = z.object({ ids: z.array(z.uuid()).min(1).max(50) });

// ───────────── Client details and the client board (ADR 0044) ─────────────

export const CLIENT_FIELD_KINDS = ['text', 'choice'] as const;
export type ClientFieldKind = (typeof CLIENT_FIELD_KINDS)[number];

export const clientFieldInputSchema = z
  .object({
    label: z.string().trim().min(1).max(40),
    kind: z.enum(CLIENT_FIELD_KINDS).default('text'),
    /** The choices, for a choice field. */
    options: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
    /** Shown on the board's cards; every field shows in the full details. */
    onCard: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    if (v.kind !== 'choice') return;
    if (v.options.length < 2)
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'Give at least two choices.' });
    const lower = v.options.map((o) => o.toLowerCase());
    if (new Set(lower).size !== lower.length)
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'Each choice only once.' });
  });
export type ClientFieldInput = z.input<typeof clientFieldInputSchema>;

export interface ClientFieldView {
  id: string;
  label: string;
  kind: ClientFieldKind;
  options: string[];
  onCard: boolean;
  position: number;
}

export const clientFieldOrderSchema = z.object({ ids: z.array(z.uuid()).min(1).max(50) });

export const clientBoardQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  /** A consultant's id, or "none" for clients nobody holds. */
  assigneeId: z.union([z.uuid(), z.literal('none')]).optional(),
  /** Include clients whose status is closed (won or lost). */
  closed: z.enum(['true', 'false']).default('true'),
});

export interface ClientCard {
  /**
   * The client's latest chat the viewer can see; opening the card opens its details. Null for a
   * lead that has no WhatsApp chat yet (ADR 0067), which opens the lead instead.
   */
  conversationId: string | null;
  /** The lead behind a card without a chat. */
  leadId?: string | null;
  contactId: string;
  name: string;
  phone: string | null;
  status: {
    id: string;
    name: string;
    color: LabelColor;
    closed: boolean;
    stage: PipelineStage;
  } | null;
  statusChangedAt: string | null;
  /** The client's deal (ADR 0064); null when nothing about it is set. */
  deal: DealView | null;
  consultant: { id: string; name: string } | null;
  /** Held by the hidden Founder, shown as "Management" (ADR 0015). */
  heldByManagement: boolean;
  /** Values by field id. */
  fields: Record<string, string>;
  lastMessageAt: string | null;
}

export interface ClientBoard {
  statuses: ClientStatusView[];
  fields: ClientFieldView[];
  cards: ClientCard[];
  /** More clients match than the board shows; narrow the search. */
  truncated: boolean;
}

// ───────────── Importing WhatsApp "Export chat" files (ADR 0035) ─────────────

/** Form fields sent with the export file. */
export const importChatExportSchema = z.object({
  /** The name in the file that is our side (the consultant); asked for when it cannot be told. */
  businessName: z.string().trim().min(1).max(200).optional(),
});

export interface ImportChatExportResult {
  /** True when nothing was imported because our side could not be told: pick one of `participants`. */
  needsSender: boolean;
  participants: string[];
  imported: number;
  /** Already in the chat (newer than its oldest message, or imported before). */
  skipped: number;
  /** Photos, videos and files stored from the zip. */
  files: number;
  /** Oldest and newest imported message times. */
  from: string | null;
  to: string | null;
}

// ───────────── Chat dashboard (ADR 0038) ─────────────

export const dashboardQuerySchema = z.object({
  /** The viewer's time zone, for "today" and "this week" (weeks start on Monday). */
  tz: z.string().min(1).max(64).default('Asia/Dubai'),
});

export interface DashboardView {
  totals: {
    /** Open chats the viewer can see. */
    open: number;
    unassigned: number;
    /** Open chats with unread messages. */
    unread: number;
    /** Open chats where the customer wrote last. */
    waiting: number;
    /** Of those, waiting more than an hour. */
    waitingOverHour: number;
    newToday: number;
    newThisWeek: number;
    /** Clients whose status is not a finished one (ADR 0037). */
    inProgress: number;
    /** Clients whose status changed this week. */
    statusChangesThisWeek: number;
  };
  /** The brokerage pipeline over the clients the viewer can see (ADR 0064). */
  pipeline: {
    /** Clients now in each stage (no status counts as open). */
    stages: Record<PipelineStage, number>;
    signedThisMonth: number;
    wonThisMonth: number;
    /** Deal value closed this month, per currency. */
    salesThisMonth: MoneyTotal[];
    /** Deal value of signed clients not closed yet, per currency. */
    pipelineValue: MoneyTotal[];
  };
  /** Clients the viewer can see, per status in list order; `id` null is "No status". */
  byStatus: {
    id: string | null;
    name: string;
    color: LabelColor;
    closed: boolean;
    clients: number;
  }[];
  /** Open chats per person holding them, busiest first; the hidden Founder shows as Management. */
  byConsultant: {
    id: string | null;
    name: string | null;
    open: number;
    unread: number;
    waiting: number;
    /** When the longest-waiting customer of theirs wrote. */
    oldestWaitingAt: string | null;
  }[];
  /** The customers waiting longest for a reply. */
  longestWaiting: {
    conversationId: string;
    contactName: string;
    status: { name: string; color: LabelColor } | null;
    assignee: string | null;
    since: string;
  }[];
}
