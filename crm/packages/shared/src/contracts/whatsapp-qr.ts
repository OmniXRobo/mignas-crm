import { z } from 'zod';
import type { MessageContent } from './inbox.js';

/**
 * Consultants' WhatsApp numbers linked by QR code (ADR 0073): an interim, unofficial linked
 * device, for a business still waiting for Meta to approve the official API. Off until the
 * administrator accepts the risk.
 */
export const WHATSAPP_QR_SETTINGS_KEY = 'whatsapp_qr';

export const QR_DEFAULT_DAILY_CAP = 30;
/** Nobody can set a number higher than this, so one setting never turns it into a blaster. */
export const QR_MAX_DAILY_CAP = 100;
/** Seconds between two cold or bulk messages on one number, chosen at random each time. */
export const QR_MIN_DELAY_SEC = 30;
export const QR_MAX_DELAY_SEC = 90;
/** The same words or file may reach this many different customers cold in 24 hours. */
export const QR_SAME_MESSAGE_LIMIT = 3;
/** Numbers one consultant can have linked or waiting. */
export const QR_MAX_NUMBERS = 3;
/** The gateway renews this Redis key while it runs; missing means the service is down. */
export const QR_LEASE_KEY = 'flydesk:whatsapp-qr:gateway';

/** What the encrypted QR code is bound to: written by the gateway, read by the API. */
export const qrCodeContext = (channelAccountId: string): string =>
  `whatsapp_qr.code:${channelAccountId}`;

/** `problem` while WhatsApp stops a number from writing to new people: `limited:<ISO time>`. */
export const QR_LIMITED_PREFIX = 'limited:';
/** `problem` of an expired link when WhatsApp never answered with a code. */
export const QR_UNREACHABLE = 'unreachable';

/** Older chats copied right after linking go back this far, as on Meta's route (ADR 0034). */
export const QR_HISTORY_DAYS = 180;

const cap = z.coerce.number().int().min(1).max(QR_MAX_DAILY_CAP);

export const qrSettingsSchema = z
  .object({
    enabled: z.boolean(),
    defaultDailyCap: cap,
    /** Must be true to switch the channel on. */
    acceptRisk: z.boolean().optional(),
    /** Left out: stays as it is. */
    copyHistory: z.boolean().optional(),
  })
  .strict();
export type QrSettingsInput = z.infer<typeof qrSettingsSchema>;

/** What `app_settings` keeps. */
export const qrStoredSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  defaultDailyCap: cap.catch(QR_DEFAULT_DAILY_CAP).default(QR_DEFAULT_DAILY_CAP),
  /** Copy the phone's older one-to-one chats when it is linked. */
  copyHistory: z.boolean().default(true),
});
export type QrStoredSettings = z.infer<typeof qrStoredSettingsSchema>;

export function qrSettings(value: unknown): QrStoredSettings {
  const p = qrStoredSettingsSchema.safeParse(value ?? {});
  return p.success
    ? p.data
    : { enabled: false, defaultDailyCap: QR_DEFAULT_DAILY_CAP, copyHistory: true };
}

export const QR_STATUSES = [
  'connecting',
  'qr',
  'connected',
  'reconnecting',
  'expired',
  'logged_out',
  'restricted',
  'wrong_phone',
  'already_linked',
  'unlinked',
] as const;
export type QrStatus = (typeof QR_STATUSES)[number];

export interface QrNumberView {
  id: string;
  name: string;
  displayPhone: string | null;
  owner: { id: string; name: string } | null;
  status: QrStatus;
  statusAt: string;
  /** WhatsApp's own words when it gave a reason. */
  problem: string | null;
  /** Unlinking was asked for and the phone has not confirmed yet. */
  unlinking: boolean;
  lastConnectedAt: string | null;
  /** The daily limit that applies, and whether it is this number's own. */
  dailyCap: number;
  ownCap: boolean;
  sentToday: number;
  waiting: number;
  chats: number;
}

export interface QrChannelView {
  enabled: boolean;
  defaultDailyCap: number;
  /** Older chats are copied when a phone is linked. */
  copyHistory: boolean;
  /** The gateway service is running. */
  running: boolean;
  numbers: QrNumberView[];
}

export interface QrSetupView extends QrChannelView {
  /** Consultants a number can be linked for. */
  staff: { id: string; name: string }[];
}

/** The code to scan. Only ever sent to the number's owner and administrators. */
export interface QrCodeView {
  number: QrNumberView;
  code: string | null;
  expiresAt: string | null;
}

export const qrLinkSchema = z
  .object({
    /** An existing number to show a new code for; without it a new number is added. */
    accountId: z.uuid().optional(),
    /** Administrators: whose number it is. */
    ownerUserId: z.uuid().optional(),
  })
  .strict();
export type QrLinkInput = z.infer<typeof qrLinkSchema>;

export const qrCapSchema = z.object({ dailyCap: cap.nullable() }).strict();

export const qrLogQuerySchema = z.object({
  accountId: z.uuid().optional(),
  before: z.iso.datetime({ offset: true }).optional(),
});

/** One line of the sending log: who sent what to whom, when, and whether it arrived. */
export interface QrLogRow {
  id: string;
  at: string;
  number: string;
  conversationId: string;
  to: { name: string; phone: string | null };
  /** Null when it was sent by someone the viewer may not see. */
  sentBy: string | null;
  /** The connected app that sent it, when it came through the API. */
  app: string | null;
  kind: MessageContent['kind'];
  status: 'queued' | 'sent' | 'delivered' | 'read' | 'played' | 'failed';
  error: string | null;
}
export interface QrLogPage {
  rows: QrLogRow[];
  nextBefore: string | null;
}

// ───────────── STOP and START ─────────────

const STOP = new Set([
  'stop',
  'stop all',
  'stopall',
  'stop messages',
  'stop messaging me',
  'unsubscribe',
  'opt out',
  'optout',
  'توقف',
  'توقفوا',
  'قف',
  'ايقاف',
  'اوقف',
  'اوقفوا',
  'الغاء الاشتراك',
]);
const START = new Set([
  'start',
  'unstop',
  'subscribe',
  'opt in',
  'optin',
  'ابدا',
  'ابدء',
  'اشتراك',
]);

/** Lower case, without marks, punctuation or the Arabic letter variants people type either way. */
export function plainWords(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Only a message that says nothing else counts: "please stop by tomorrow" is not an opt-out. */
export function optOutIntent(text: string | null | undefined): 'stop' | 'start' | null {
  if (!text || text.length > 60) return null;
  const words = plainWords(text)
    .replace(/^please /, '')
    .replace(/ please$/, '')
    .replace(/ من فضلك$/, '');
  if (STOP.has(words)) return 'stop';
  if (START.has(words)) return 'start';
  return null;
}
