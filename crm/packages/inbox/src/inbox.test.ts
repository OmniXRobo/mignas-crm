import { describe, expect, it } from 'vitest';
import { signMetaPayload, verifyMetaSignature } from './signature.js';
import { waMessageSchema } from './whatsapp/payload.js';
import { normalizeWaMessage, previewOf } from './whatsapp/normalize.js';

const SECRET = 'app-secret-for-tests';

describe('Meta webhook signature', () => {
  const body = Buffer.from('{"object":"whatsapp_business_account","entry":[]}');

  it('accepts the exact bytes Meta signed', () => {
    expect(verifyMetaSignature(body, signMetaPayload(body, SECRET), SECRET)).toBe(true);
  });

  it('rejects a changed body, a wrong secret, and a missing or malformed header', () => {
    const sig = signMetaPayload(body, SECRET);
    expect(verifyMetaSignature(Buffer.from(`${body.toString()} `), sig, SECRET)).toBe(false);
    expect(verifyMetaSignature(body, sig, 'other-secret')).toBe(false);
    expect(verifyMetaSignature(body, undefined, SECRET)).toBe(false);
    expect(verifyMetaSignature(body, 'sha1=abc', SECRET)).toBe(false);
    expect(verifyMetaSignature(body, 'sha256=zz', SECRET)).toBe(false);
  });
});

const msg = (m: Record<string, unknown>) =>
  waMessageSchema.parse({ id: 'wamid.1', timestamp: '1790000000', from: '971500000000', ...m });

describe('normalizing WhatsApp messages', () => {
  it('text, with a quoted reply', () => {
    const n = normalizeWaMessage(
      msg({ type: 'text', text: { body: 'Hello' }, context: { id: 'wamid.0' } }),
    );
    expect(n.content).toEqual({ kind: 'text', body: 'Hello' });
    expect(n.replyToExternalId).toBe('wamid.0');
    expect(n.media).toBeNull();
  });

  it('a voice note keeps the media id for download', () => {
    const n = normalizeWaMessage(
      msg({
        type: 'audio',
        audio: { id: 'm1', mime_type: 'audio/ogg; codecs=opus', sha256: 'abc', voice: true },
      }),
    );
    expect(n.content).toEqual({ kind: 'audio', mimeType: 'audio/ogg; codecs=opus', voice: true });
    expect(n.media).toMatchObject({ kind: 'audio', mediaId: 'm1', sha256: 'abc' });
  });

  it('a document keeps its file name and caption', () => {
    const n = normalizeWaMessage(
      msg({
        type: 'document',
        document: {
          id: 'm2',
          filename: 'passport.pdf',
          caption: 'My passport',
          mime_type: 'application/pdf',
        },
      }),
    );
    expect(n.content).toMatchObject({
      kind: 'document',
      fileName: 'passport.pdf',
      caption: 'My passport',
    });
    expect(previewOf(n.content)).toBe('My passport');
  });

  it('location, reaction (and its removal), buttons and list rows', () => {
    expect(
      normalizeWaMessage(
        msg({ type: 'location', location: { latitude: 25.2, longitude: 55.3, name: 'Office' } }),
      ).content,
    ).toEqual({ kind: 'location', latitude: 25.2, longitude: 55.3, name: 'Office' });
    expect(
      normalizeWaMessage(
        msg({ type: 'reaction', reaction: { message_id: 'wamid.9', emoji: '👍' } }),
      ).content,
    ).toEqual({ kind: 'reaction', emoji: '👍', targetExternalId: 'wamid.9' });
    expect(
      normalizeWaMessage(msg({ type: 'reaction', reaction: { message_id: 'wamid.9' } })).content,
    ).toEqual({ kind: 'reaction', emoji: '', targetExternalId: 'wamid.9' });
    expect(
      normalizeWaMessage(msg({ type: 'button', button: { payload: 'YES', text: 'Yes' } })).content,
    ).toEqual({ kind: 'reply', title: 'Yes', id: 'YES' });
    expect(
      normalizeWaMessage(
        msg({
          type: 'interactive',
          interactive: { type: 'list_reply', list_reply: { id: 'uk', title: 'UK visa' } },
        }),
      ).content,
    ).toEqual({ kind: 'reply', title: 'UK visa', id: 'uk' });
    expect(
      normalizeWaMessage(
        msg({
          type: 'interactive',
          interactive: {
            type: 'call_permission_reply',
            call_permission_reply: { response: 'accept', is_permanent: false },
          },
        }),
      ).content,
    ).toEqual({ kind: 'reply', title: 'Allowed calls', id: 'call_permission:accept' });
  });

  it('unknown and unsupported types stay visible instead of being dropped', () => {
    expect(
      normalizeWaMessage(msg({ type: 'unsupported', unsupported: { type: 'poll_creation' } }))
        .content,
    ).toEqual({
      kind: 'unsupported',
      providerType: 'poll_creation',
    });
    expect(normalizeWaMessage(msg({ type: 'order' })).content).toEqual({
      kind: 'unsupported',
      providerType: 'order',
    });
  });

  it('a cart sent from the catalogue becomes an order', () => {
    expect(
      normalizeWaMessage(
        msg({
          type: 'order',
          order: {
            catalog_id: '194836987003835',
            text: 'Love these!',
            product_items: [
              { product_retailer_id: 'di9ozbzfi4', quantity: 2, item_price: 30, currency: 'USD' },
              { product_retailer_id: 'nqryix03ez', quantity: 1, item_price: 25, currency: 'USD' },
            ],
          },
        }),
      ).content,
    ).toEqual({
      kind: 'order',
      catalogId: '194836987003835',
      text: 'Love these!',
      items: [
        { retailerId: 'di9ozbzfi4', quantity: 2, itemPrice: 30, currency: 'USD' },
        { retailerId: 'nqryix03ez', quantity: 1, itemPrice: 25, currency: 'USD' },
      ],
    });
  });
});
