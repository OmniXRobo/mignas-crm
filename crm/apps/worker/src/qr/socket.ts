import type { QrIncoming, QrPast } from '@flydesk/inbox';
import type { AnyMessageContent } from 'baileys';
import type { QrAuthStore } from './auth-store.js';

/** Why a connection ended, in terms of what the gateway does next. */
export type CloseReason =
  /** WhatsApp asks for a new connection right after pairing. */
  | 'restart'
  /** Network trouble or WhatsApp closed it: try again after a pause. */
  | 'lost'
  /** Nobody scanned the code in time. */
  | 'qr_ended'
  /** Removed on the phone, or the link is no longer valid: a new scan is needed. */
  | 'logged_out'
  /** WhatsApp refuses this number (blocked or restricted). Never retried by itself. */
  | 'restricted';

export interface SocketEvents {
  qr(code: string): void;
  open(me: { waId: string }): void;
  close(reason: CloseReason, detail: string | null): void;
  message(item: QrIncoming): void;
  /** Chats from before linking, in several parts, and names saved on the phone. */
  history(past: QrPast[], names: { waId: string; name: string }[]): void;
  tick(id: string, status: 'failed' | 'sent' | 'delivered' | 'read' | 'played'): void;
  /** WhatsApp stopped this number from writing to new people, until then (or null: lifted). */
  limited(until: Date | null, active: boolean): void;
}

export interface QuotedMessage {
  id: string;
  fromMe: boolean;
  /** The stored WhatsApp message when we have it, base64; otherwise its text. */
  web: string | null;
  text: string;
}

/** One phone's connection to WhatsApp. An interface so tests run without WhatsApp. */
export interface LinkedSocket {
  newMessageId(): string;
  /** Whether a phone number has WhatsApp. */
  exists(waId: string): Promise<boolean>;
  send(
    to: { waId: string | null; lid: string | null },
    content: AnyMessageContent,
    opts: { id: string; quoted: QuotedMessage | null },
  ): Promise<void>;
  /** The decrypted file of a received message (base64 of the stored WhatsApp message). */
  download(web: string): Promise<Uint8Array>;
  /** Removes this device from the phone's linked devices. */
  logout(): Promise<void>;
  close(): void;
}

export type SocketFactory = (
  store: QrAuthStore,
  events: SocketEvents,
  opts: {
    /** Copy chats from before linking. WhatsApp offers them once, right after the scan. */
    history: boolean;
  },
) => Promise<LinkedSocket>;
