import { normalizeWaMessage } from '@flydesk/inbox';
import { proto, type WAMessage } from 'baileys';
import { describe, expect, it } from 'vitest';
import { closeReason } from './baileys-socket.js';
import {
  isPersonalChat,
  peerOf,
  tickOf,
  toIncoming,
  toOutgoing,
  toPast,
  vcardPhones,
} from './convert.js';
import { backoffMs, pacedGapMs } from './gateway.js';

const JID = '971501112233@s.whatsapp.net';
const msg = (message: proto.IMessage, key: Partial<WAMessage['key']> = {}): WAMessage => ({
  key: { id: 'ABC', remoteJid: JID, fromMe: false, ...key },
  messageTimestamp: 1_790_000_000,
  message,
});
const read = (message: proto.IMessage) => {
  const r = toIncoming(msg(message), peerOf([JID], 'Mona'));
  return r && normalizeWaMessage(r.message);
};

describe('who a message is from', () => {
  it('reads the phone from either address and keeps the privacy id', () => {
    expect(peerOf(['1234567@lid', '971501112233:4@s.whatsapp.net'], ' Mona ')).toEqual({
      waId: '971501112233',
      lid: '1234567',
      name: 'Mona',
    });
  });
  it.each(['120363@g.us', 'status@broadcast', '123@newsletter', '123@bot', '', null])(
    'leaves %s out of the CRM',
    (jid) => {
      expect(isPersonalChat(jid)).toBe(false);
    },
  );
  it('takes phone and privacy-id chats', () => {
    expect(isPersonalChat(JID)).toBe(true);
    expect(isPersonalChat('99@lid')).toBe(true);
  });
});

describe('toIncoming', () => {
  it('files text, also inside a disappearing message', () => {
    expect(read({ conversation: 'Hi' })?.content).toEqual({ kind: 'text', body: 'Hi' });
    expect(
      read({ ephemeralMessage: { message: { extendedTextMessage: { text: 'Hello' } } } })?.content,
    ).toEqual({ kind: 'text', body: 'Hello' });
  });
  it('keeps what a reply answers', () => {
    expect(
      read({ extendedTextMessage: { text: 'Yes', contextInfo: { stanzaId: 'Q1' } } })
        ?.replyToExternalId,
    ).toBe('Q1');
  });
  it('files a voice note without a Meta file id and keeps how to fetch it', () => {
    const r = toIncoming(
      msg({ audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true, url: 'https://x' } }),
      peerOf([JID]),
    );
    expect(r && normalizeWaMessage(r.message).content).toMatchObject({
      kind: 'audio',
      voice: true,
    });
    expect(r && normalizeWaMessage(r.message).media?.mediaId).toBe('');
    const web = proto.WebMessageInfo.decode(Buffer.from(String(r?.message.wa_web), 'base64'));
    expect(web.message?.audioMessage?.url).toBe('https://x');
  });
  it('files places, contacts, reactions and choices', () => {
    expect(
      read({ locationMessage: { degreesLatitude: 25.1, degreesLongitude: 55.2, name: 'Office' } })
        ?.content,
    ).toEqual({ kind: 'location', latitude: 25.1, longitude: 55.2, name: 'Office' });
    expect(
      read({
        contactMessage: {
          displayName: 'Ali',
          vcard: 'BEGIN:VCARD\nTEL;waid=97150:+971 50\nitem1.TEL:+1 2\nEND:VCARD',
        },
      })?.content,
    ).toEqual({ kind: 'contacts', contacts: [{ name: 'Ali', phones: ['+971 50', '+1 2'] }] });
    expect(read({ reactionMessage: { key: { id: 'T' }, text: '👍' } })?.content).toEqual({
      kind: 'reaction',
      emoji: '👍',
      targetExternalId: 'T',
    });
    expect(read({ buttonsResponseMessage: { selectedDisplayText: 'Visa' } })?.content).toEqual({
      kind: 'reply',
      title: 'Visa',
    });
  });
  it('says so when it does not know the kind', () => {
    expect(read({ pollCreationMessage: { name: 'Lunch?' } })?.content).toEqual({
      kind: 'unsupported',
      providerType: 'pollCreationMessage',
    });
  });
  it('skips protocol traffic, empty placeholders and groups', () => {
    expect(read({ protocolMessage: { type: 0 } })).toBeNull();
    expect(read({})).toBeNull();
    expect(
      toIncoming(msg({ conversation: 'x' }, { remoteJid: '1@g.us' }), peerOf([JID])),
    ).toBeNull();
  });
});

describe('toOutgoing', () => {
  it('sends files with their name and caption', () => {
    expect(
      toOutgoing(
        { kind: 'document', caption: 'Quote' },
        { bytes: new Uint8Array([1]), mimeType: 'application/pdf', fileName: 'q.pdf' },
      ),
    ).toMatchObject({ mimetype: 'application/pdf', fileName: 'q.pdf', caption: 'Quote' });
  });
  it('cannot add fields to a contact card through a name', () => {
    const out = toOutgoing(
      { kind: 'contacts', contacts: [{ name: 'A\nTEL:+666', phones: ['+971 50 1'] }] },
      null,
    ) as { contacts: { contacts: { vcard: string }[] } };
    expect(vcardPhones(out.contacts.contacts[0]?.vcard)).toEqual(['+971501']);
  });
  it('refuses templates and files that are missing', () => {
    expect(toOutgoing({ kind: 'template', name: 'x', language: 'en' }, null)).toBeNull();
    expect(toOutgoing({ kind: 'image' }, null)).toBeNull();
  });
});

describe('connection rules', () => {
  it('asks for a new scan only when the link is gone', () => {
    expect(closeReason(515, true)).toBe('restart');
    expect(closeReason(401, true)).toBe('logged_out');
    expect(closeReason(403, true)).toBe('restricted');
    expect(closeReason(408, false)).toBe('qr_ended');
    for (const code of [408, 428, 440, 500, 503, undefined])
      expect(closeReason(code, true)).toBe('lost');
  });
  it('keeps every cold gap between 30 and 90 seconds', () => {
    expect(pacedGapMs(() => 0)).toBe(30_000);
    expect(pacedGapMs(() => 0.5)).toBe(60_000);
    expect(pacedGapMs(() => 1)).toBe(90_000);
  });
  it('waits longer after each failed connection, up to about 5 minutes', () => {
    expect(backoffMs(0, () => 0.5)).toBe(5_000);
    expect(backoffMs(50, () => 1)).toBeLessThanOrEqual(375_000);
  });
  it('takes older messages with their state, up to a limit', () => {
    const peer = { waId: '971501112233', lid: undefined, name: undefined };
    const sent = { ...msg({ conversation: 'Hi' }, { fromMe: true }), status: 4 };
    expect(toPast(sent, peer, 0)).toMatchObject({ fromMe: true, status: 'read' });
    expect(toPast(msg({ conversation: 'Hi' }), peer, 0)?.status).toBeNull();
    expect(toPast(sent, peer, 1_790_000_001_000)).toBeNull();
  });
  it('reads WhatsApp ticks', () => {
    expect([0, 1, 2, 3, 4, 5].map(tickOf)).toEqual([
      'failed',
      null,
      'sent',
      'delivered',
      'read',
      'played',
    ]);
  });
});
