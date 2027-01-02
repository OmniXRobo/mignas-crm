import type { QrIncoming, QrPast, QrPeer, WaMessage } from '@flydesk/inbox';
import type { MessageContent } from '@flydesk/shared';
import {
  type AnyMessageContent,
  jidDecode,
  normalizeMessageContent,
  proto,
  type WAMessage,
} from 'baileys';

/**
 * WhatsApp Web's message format to the inbox's (the shape of Meta's webhooks) and back
 * (ADR 0073). Pure functions, so they are tested without WhatsApp.
 */

const PHONE_SERVERS = new Set(['s.whatsapp.net', 'c.us', 'hosted']);
const LID_SERVERS = new Set(['lid', 'hosted.lid']);

/** Only one-to-one chats are brought into the CRM: no groups, status posts, channels or bots. */
export function isPersonalChat(jid: string | null | undefined): boolean {
  const server = jidDecode(jid ?? undefined)?.server;
  return Boolean(server && (PHONE_SERVERS.has(server) || LID_SERVERS.has(server)));
}

/** The phone and privacy id among the addresses WhatsApp gives for one person. */
export function peerOf(jids: (string | null | undefined)[], name?: string | null): QrPeer {
  const peer: QrPeer = { waId: undefined, lid: undefined, name: name?.trim() || undefined };
  for (const jid of jids) {
    const d = jidDecode(jid ?? undefined);
    if (!d) continue;
    if (PHONE_SERVERS.has(d.server) && /^\d{5,20}$/.test(d.user)) peer.waId ??= d.user;
    else if (LID_SERVERS.has(d.server)) peer.lid ??= d.user;
  }
  return peer;
}

const base64 = (v: Uint8Array | null | undefined): string | undefined =>
  v?.length ? Buffer.from(v).toString('base64') : undefined;

/** Phone numbers in a shared contact card. */
export function vcardPhones(vcard: string | null | undefined): string[] {
  return (vcard ?? '')
    .split(/\r?\n/)
    .filter((l) => /^(?:item\d+\.)?TEL/i.test(l))
    .map((l) => l.slice(l.indexOf(':') + 1).trim())
    .filter(Boolean);
}

/** Things that travel as messages but are not something a person said. */
const SILENT = new Set<keyof proto.IMessage>([
  'protocolMessage',
  'senderKeyDistributionMessage',
  'messageContextInfo',
  'keepInChatMessage',
  'pollUpdateMessage',
  'encReactionMessage',
  'secretEncryptedMessage',
]);

/** Null for what the inbox does not show: groups, protocol traffic, undecrypted placeholders. */
export function toIncoming(msg: WAMessage, peer: QrPeer): QrIncoming | null {
  const id = msg.key.id;
  if (!id || !isPersonalChat(msg.key.remoteJid) || (!peer.waId && !peer.lid)) return null;
  const content = normalizeMessageContent(msg.message);
  if (!content) return null;
  const kind = (Object.keys(content) as (keyof proto.IMessage)[]).find(
    (k) => content[k] !== null && content[k] !== undefined && !SILENT.has(k),
  );
  if (!kind) return null;

  const body = content[kind];
  const context =
    body && typeof body === 'object' && 'contextInfo' in body ? body.contextInfo : undefined;
  const ad = context?.externalAdReply;
  const base = {
    id,
    timestamp: String(Number(msg.messageTimestamp ?? 0) || Math.floor(Date.now() / 1000)),
    ...(context?.stanzaId ? { context: { id: context.stanzaId } } : {}),
    ...(ad?.sourceId
      ? {
          referral: {
            source_id: ad.sourceId,
            source_type: ad.sourceType ?? 'ad',
            ...(ad.sourceUrl ? { source_url: ad.sourceUrl } : {}),
            ...(ad.title ? { headline: ad.title } : {}),
            ...(ad.body ? { body: ad.body } : {}),
          },
        }
      : {}),
  };
  const message = parts(kind, content, base);
  if (message.image || message.video || message.audio || message.document || message.sticker)
    // What the gateway needs to fetch the file, now or on a later try.
    message.wa_web = Buffer.from(
      proto.WebMessageInfo.encode({ key: msg.key, message: msg.message }).finish(),
    ).toString('base64');
  return { message, peer, fromMe: Boolean(msg.key.fromMe) };
}

/** A message from before linking; null also when it is older than `since` (milliseconds). */
export function toPast(msg: WAMessage, peer: QrPeer, since: number): QrPast | null {
  const at = Number(msg.messageTimestamp ?? 0) * 1000;
  if (!at || at < since) return null;
  const item = toIncoming(msg, peer);
  return item && { ...item, status: item.fromMe ? tickOf(msg.status) : null };
}

type Base = Pick<WaMessage, 'id' | 'timestamp' | 'context' | 'referral'>;

function parts(kind: keyof proto.IMessage, c: proto.IMessage, base: Base): WaMessage {
  const media = (m: {
    mimetype?: string | null;
    fileSha256?: Uint8Array | null;
    caption?: string | null;
    fileName?: string | null;
  }) => ({
    // Empty: the file does not come from Meta, so its download sweep leaves it alone.
    id: '',
    ...(m.mimetype ? { mime_type: m.mimetype } : {}),
    ...(base64(m.fileSha256) ? { sha256: base64(m.fileSha256) } : {}),
    ...(m.caption ? { caption: m.caption } : {}),
    ...(m.fileName ? { filename: m.fileName } : {}),
  });
  if (c.conversation) return { ...base, type: 'text', text: { body: c.conversation } };
  if (c.extendedTextMessage)
    return { ...base, type: 'text', text: { body: c.extendedTextMessage.text ?? '' } };
  if (c.imageMessage) return { ...base, type: 'image', image: media(c.imageMessage) };
  const video = c.videoMessage ?? c.ptvMessage;
  if (video) return { ...base, type: 'video', video: media(video) };
  if (c.audioMessage)
    return {
      ...base,
      type: 'audio',
      audio: { ...media(c.audioMessage), voice: Boolean(c.audioMessage.ptt) },
    };
  if (c.documentMessage) return { ...base, type: 'document', document: media(c.documentMessage) };
  if (c.stickerMessage) return { ...base, type: 'sticker', sticker: media(c.stickerMessage) };
  const place = c.locationMessage ?? c.liveLocationMessage;
  if (place)
    return {
      ...base,
      type: 'location',
      location: {
        latitude: place.degreesLatitude ?? 0,
        longitude: place.degreesLongitude ?? 0,
        ...(c.locationMessage?.name ? { name: c.locationMessage.name } : {}),
        ...(c.locationMessage?.address ? { address: c.locationMessage.address } : {}),
      },
    };
  const cards = c.contactMessage ? [c.contactMessage] : c.contactsArrayMessage?.contacts;
  if (cards)
    return {
      ...base,
      type: 'contacts',
      contacts: cards.map((x) => ({
        name: { formatted_name: x.displayName ?? '' },
        phones: vcardPhones(x.vcard).map((phone) => ({ phone })),
      })),
    };
  if (c.reactionMessage?.key?.id)
    return {
      ...base,
      type: 'reaction',
      reaction: { message_id: c.reactionMessage.key.id, emoji: c.reactionMessage.text ?? '' },
    };
  const choice =
    c.buttonsResponseMessage?.selectedDisplayText ??
    c.templateButtonReplyMessage?.selectedDisplayText ??
    c.listResponseMessage?.title;
  if (choice) return { ...base, type: 'button', button: { text: choice } };
  return { ...base, type: 'unsupported', unsupported: { type: kind } };
}

/** WhatsApp Web's delivery states; anything else is not a tick. */
export function tickOf(
  status: number | null | undefined,
): 'failed' | 'sent' | 'delivered' | 'read' | 'played' | null {
  switch (status) {
    case 0:
      return 'failed';
    case 2:
      return 'sent';
    case 3:
      return 'delivered';
    case 4:
      return 'read';
    case 5:
      return 'played';
    default:
      return null;
  }
}

export interface OutgoingFile {
  bytes: Uint8Array;
  mimeType: string;
  fileName: string | null;
}

const vcardText = (v: string): string => v.replace(/[\r\n]+/g, ' ').replace(/([\\,;])/g, '\\$1');

/** A stored CRM message as WhatsApp Web sends it; null when this channel cannot send it. */
export function toOutgoing(c: MessageContent, file: OutgoingFile | null): AnyMessageContent | null {
  const caption = 'caption' in c && c.caption ? { caption: c.caption } : {};
  const bytes = file ? Buffer.from(file.bytes) : null;
  switch (c.kind) {
    case 'text':
      return { text: c.body, linkPreview: null };
    case 'image':
      return bytes && { image: bytes, ...caption, mimetype: file?.mimeType };
    case 'video':
      return bytes && { video: bytes, ...caption, mimetype: file?.mimeType };
    case 'audio':
      return bytes && { audio: bytes, mimetype: file?.mimeType, ptt: Boolean(c.voice) };
    case 'sticker':
      return bytes && { sticker: bytes };
    case 'document':
      return (
        bytes && {
          document: bytes,
          mimetype: file?.mimeType ?? 'application/octet-stream',
          fileName: file?.fileName ?? c.fileName ?? 'file',
          ...caption,
        }
      );
    case 'location':
      return {
        location: {
          degreesLatitude: c.latitude,
          degreesLongitude: c.longitude,
          ...(c.name ? { name: c.name } : {}),
          ...(c.address ? { address: c.address } : {}),
        },
      };
    case 'contacts':
      return {
        contacts: {
          displayName: c.contacts[0]?.name ?? '',
          contacts: c.contacts.map((x) => ({
            displayName: x.name,
            vcard: [
              'BEGIN:VCARD',
              'VERSION:3.0',
              `FN:${vcardText(x.name)}`,
              ...x.phones.map((p) => {
                const digits = p.replace(/\D/g, '');
                return `TEL;type=CELL;waid=${digits}:+${digits}`;
              }),
              'END:VCARD',
            ].join('\n'),
          })),
        },
      };
    default:
      return null;
  }
}
