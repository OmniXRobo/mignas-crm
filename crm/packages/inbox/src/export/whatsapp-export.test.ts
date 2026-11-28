import { describe, expect, it } from 'vitest';
import { attachmentKind, parseWhatsAppExport, zonedToUtc } from './whatsapp-export.js';

describe('WhatsApp "Export chat" files', () => {
  it('reads an iPhone export with seconds, multi-line messages, notes and attachments', () => {
    const file = [
      '[02/03/2025, 09:15:01] Sara Phone: ‎Messages and calls are end-to-end encrypted.',
      '[02/03/2025, 09:15:30] Nadia: Hello, is the robot still for sale?',
      '[02/03/2025, 09:16:02] Sara Phone: Yes!',
      'Here are the details.',
      '[13/03/2025, 18:40:00] ‎Nadia: ‎<attached: 00000012-PHOTO-2025-03-13-18-40-00.jpg>',
      '[13/03/2025, 18:41:00] Sara Phone: ‎image omitted',
    ].join('\n');
    const p = parseWhatsAppExport(file);
    expect(p.participants).toEqual(['Nadia', 'Sara Phone']);
    expect(p.lines).toHaveLength(4);
    expect(p.lines[1]).toMatchObject({ sender: 'Sara Phone', text: 'Yes!\nHere are the details.' });
    expect(p.lines[2]).toMatchObject({
      sender: 'Nadia',
      attachment: '00000012-PHOTO-2025-03-13-18-40-00.jpg',
      local: { y: 2025, mo: 3, d: 13, h: 18, mi: 40, s: 0 },
    });
    expect(p.lines[3]?.mediaOmitted).toBe(true);
  });

  it('reads an Android US export with a 12-hour clock and skips WhatsApp’s own notes', () => {
    const file = [
      '3/14/24, 9:05 PM - Messages and calls are end-to-end encrypted. Tap to learn more.',
      '3/14/24, 9:05 PM - +971 50 123 4567: Hi',
      '3/14/24, 12:30 AM - Sara: IMG-20240314-WA0001.jpg (file attached)',
      'Our brochure',
      '3/14/24, 12:31 AM - Sara: <Media omitted>',
    ].join('\r\n');
    const p = parseWhatsAppExport(file);
    expect(p.participants).toEqual(['+971 50 123 4567', 'Sara']);
    expect(p.lines[0]?.local).toEqual({ y: 2024, mo: 3, d: 14, h: 21, mi: 5, s: 0 });
    expect(p.lines[1]).toMatchObject({
      attachment: 'IMG-20240314-WA0001.jpg',
      text: 'Our brochure',
      local: { h: 0, mi: 30 },
    });
    expect(p.lines[2]?.mediaOmitted).toBe(true);
  });

  it('reads an Android day-first export with 24-hour times', () => {
    const p = parseWhatsAppExport('25/12/2023, 14:05 - Omar: Merry Christmas: and thanks');
    expect(p.lines[0]).toMatchObject({
      sender: 'Omar',
      text: 'Merry Christmas: and thanks',
      local: { y: 2023, mo: 12, d: 25, h: 14, mi: 5 },
    });
  });

  it('turns phone time into UTC in the company’s time zone', () => {
    const at = zonedToUtc({ y: 2025, mo: 3, d: 13, h: 18, mi: 40, s: 0 }, 'Asia/Dubai');
    expect(at.toISOString()).toBe('2025-03-13T14:40:00.000Z');
    const london = zonedToUtc({ y: 2025, mo: 7, d: 1, h: 12, mi: 0, s: 0 }, 'Europe/London');
    expect(london.toISOString()).toBe('2025-07-01T11:00:00.000Z');
  });

  it('knows attachment kinds by extension', () => {
    expect(attachmentKind('a.JPG')).toEqual({ kind: 'image', mimeType: 'image/jpeg' });
    expect(attachmentKind('PTT-20240314-WA0001.opus').kind).toBe('audio');
    expect(attachmentKind('contract.pdf').kind).toBe('document');
  });
});
