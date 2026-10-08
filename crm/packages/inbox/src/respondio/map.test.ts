import { describe, expect, it } from 'vitest';
import { mapContact, mapMessage, mapUsers, toDate, waIdFromPhone } from './map.js';

describe('Respond.io mapping', () => {
  it('reads phones and times in the forms Respond.io stores them', () => {
    expect(waIdFromPhone('+1 (555) 010-0123')).toBe('15550100123');
    expect(waIdFromPhone('00971501234567')).toBe('971501234567');
    expect(waIdFromPhone('12')).toBeUndefined();
    expect(toDate(1_700_000_000)?.toISOString()).toBe('2023-11-14T22:13:20.000Z');
    expect(toDate(1_700_000_000_000)?.toISOString()).toBe('2023-11-14T22:13:20.000Z');
    expect(toDate('2024-01-02T03:04:05Z')?.toISOString()).toBe('2024-01-02T03:04:05.000Z');
  });

  it('maps a contact', () => {
    expect(
      mapContact({
        id: 42,
        firstName: 'Sara',
        lastName: 'Khan',
        phone: '+971 50 123 4567',
        email: 'Sara@Example.com',
        language: 'ar',
        status: 'open',
        assignee: { id: 7, email: 'Lina@demotravel.example' },
        created_at: 1_700_000_000,
      }),
    ).toEqual({
      id: '42',
      name: 'Sara Khan',
      waId: '971501234567',
      email: 'sara@example.com',
      language: 'ar',
      open: true,
      assigneeEmail: 'lina@demotravel.example',
      createdAt: new Date(1_700_000_000_000),
    });
    expect(mapContact({ firstName: 'no id' })).toBeNull();
  });

  it('maps an incoming text and an outgoing file with its delivery history', () => {
    const text = mapMessage({
      messageId: 1,
      channelMessageId: 'wamid.A',
      contactId: 42,
      channelId: 9,
      traffic: 'incoming',
      message: { type: 'text', text: 'Hello' },
      status: [{ value: 'received', timestamp: 1_700_000_000 }],
    });
    expect(text).toMatchObject({
      id: '1',
      channelMessageId: 'wamid.A',
      channelId: '9',
      direction: 'inbound',
      status: 'received',
      content: { kind: 'text', body: 'Hello' },
      media: null,
    });
    expect(text?.at?.getTime()).toBe(1_700_000_000_000);

    const file = mapMessage({
      messageId: 2,
      traffic: 'outgoing',
      sender: { source: 'user', userId: 7 },
      message: {
        type: 'attachment',
        attachment: {
          type: 'file',
          url: 'https://cdn.example/x.pdf',
          mimeType: 'application/pdf',
          fileName: 'visa.pdf',
        },
      },
      status: [
        { value: 'pending', timestamp: 1_700_000_100 },
        { value: 'sent', timestamp: 1_700_000_101 },
        { value: 'delivered', timestamp: 1_700_000_102 },
        { value: 'read', timestamp: 1_700_000_200 },
      ],
    });
    expect(file).toMatchObject({
      direction: 'outbound',
      status: 'read',
      senderUserId: '7',
      content: { kind: 'document', fileName: 'visa.pdf', mimeType: 'application/pdf' },
      media: { kind: 'document', url: 'https://cdn.example/x.pdf' },
    });
    expect(file?.at?.getTime()).toBe(1_700_000_100_000);
    expect(file?.readAt?.getTime()).toBe(1_700_000_200_000);
  });

  it('maps images, voice, locations, templates and keeps unknown types visible', () => {
    const body = (message: Record<string, unknown>) =>
      mapMessage({ messageId: 3, traffic: 'incoming', message, status: [] })?.content;
    expect(
      body({
        type: 'attachment',
        attachment: { type: 'image', url: 'u', description: 'Passport' },
      }),
    ).toEqual({ kind: 'image', caption: 'Passport' });
    expect(
      body({ type: 'attachment', attachment: { type: 'file', mimeType: 'audio/ogg', url: 'u' } }),
    ).toEqual({ kind: 'audio', mimeType: 'audio/ogg' });
    expect(body({ type: 'location', latitude: 25.2, longitude: 55.3, address: 'Dubai' })).toEqual({
      kind: 'location',
      latitude: 25.2,
      longitude: 55.3,
      address: 'Dubai',
    });
    expect(
      body({
        type: 'whatsapp_template',
        template: {
          name: 'visa_ready',
          languageCode: 'en',
          components: [{ type: 'body', text: 'Your visa is ready' }],
        },
      }),
    ).toEqual({ kind: 'template', name: 'visa_ready', language: 'en', body: 'Your visa is ready' });
    // The Data export: a template id but no name, and components holding only text.
    expect(
      body({
        type: 'whatsapp_template',
        template: {
          templateId: '1.083618487722139e15',
          language: { code: 'en' },
          components: [{ text: 'Hello Omar,' }, { text: 'your visa is ready.' }],
        },
      }),
    ).toEqual({
      kind: 'template',
      name: 'template',
      language: 'en',
      body: 'Hello Omar,\nyour visa is ready.',
    });
    expect(body({ type: 'quick_reply', text: 'Yes please' })).toEqual({
      kind: 'text',
      body: 'Yes please',
    });
    expect(body({ type: 'story_mention' })).toEqual({
      kind: 'unsupported',
      providerType: 'respondio:story_mention',
    });
  });

  it('records why an outgoing message failed', () => {
    const m = mapMessage({
      messageId: 4,
      traffic: 'outgoing',
      message: { type: 'text', text: 'x' },
      status: [
        { value: 'pending', timestamp: 1_700_000_000 },
        { value: 'failed', timestamp: 1_700_000_001, message: 'Outside the 24 hour window' },
      ],
    });
    expect(m).toMatchObject({ status: 'failed', failure: 'Outside the 24 hour window' });
  });

  it('reads the user list', () => {
    expect(mapUsers({ items: [{ id: 7, email: 'A@B.com' }, { id: 8 }] })).toEqual(
      new Map([['7', 'a@b.com']]),
    );
  });
});
