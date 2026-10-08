import { describe, expect, it } from 'vitest';
import {
  csvContact,
  csvConversation,
  csvKind,
  csvMessage,
  csvRecords,
  parseCsv,
  zonedTime,
} from './csv.js';
import { mapContact, mapMessage } from './map.js';

describe('Respond.io CSV export', () => {
  it('parses quoted fields with commas, quotes and line breaks', () => {
    expect(parseCsv('﻿a,b\r\n"x, y","say ""hi""\nthere"\n\n')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"\nthere'],
    ]);
  });

  it('reads a contacts export by column name', () => {
    const rows = csvRecords(
      'Contact ID,First Name,Last Name,Phone Number,Email,Assignee\n5,Ali,Raza,+971 55 000 1111,a@b.com,lina@demotravel.example\n',
    );
    expect(csvKind(rows[0])).toBe('contacts');
    expect(mapContact(csvContact(rows[0] ?? {}))).toMatchObject({
      id: '5',
      name: 'Ali Raza',
      waId: '971550001111',
      assigneeEmail: 'lina@demotravel.example',
    });
  });

  it('reads a messages export: text, files by link, and the API JSON form', () => {
    const rows = csvRecords(
      [
        'Date & Time,Sender ID,Sender Type,Contact ID,Message ID,Content Type,Content,Channel ID',
        '2024-03-01T10:00:00Z,5,contact,5,m1,text,"Hello, I need a visa",9',
        '2024-03-01T10:05:00Z,77,user,5,m2,image,https://cdn.example/p.jpg,9',
        '2024-03-01T10:06:00Z,77,user,5,m3,attachment,"{""type"":""attachment"",""attachment"":{""type"":""file"",""url"":""https://cdn.example/a.pdf"",""fileName"":""a.pdf""}}",9',
      ].join('\n'),
    );
    expect(csvKind(rows[0])).toBe('messages');
    const [a, b, c] = rows.map((r) => mapMessage(csvMessage(r)));
    expect(a).toMatchObject({
      direction: 'inbound',
      channelId: '9',
      content: { kind: 'text', body: 'Hello, I need a visa' },
    });
    expect(a?.at?.toISOString()).toBe('2024-03-01T10:00:00.000Z');
    expect(b).toMatchObject({
      direction: 'outbound',
      senderUserId: '77',
      content: { kind: 'image' },
      media: { url: 'https://cdn.example/p.jpg' },
    });
    expect(c).toMatchObject({ content: { kind: 'document', fileName: 'a.pdf' } });
  });

  it('reads offset-less export times in the chosen time zone', () => {
    expect(zonedTime('2026-09-05 14:38', 'Asia/Dubai')).toBe('2026-09-05T10:38:00.000Z');
    expect(zonedTime('2026-09-05 14:38:09', 'UTC')).toBe('2026-09-05T14:38:09.000Z');
    expect(zonedTime('2026-09-05T14:38:00+02:00', 'Asia/Dubai')).toBe('2026-09-05T14:38:00+02:00');
  });

  it('reads the export with the columns Respond.io actually writes', () => {
    const [contact] = csvRecords(
      'ContactID,FirstName,LastName,PhoneNumber,Email,Country,Language,Tags,Status,Lifecycle,Assignee,Collaborators,LastInteractionTime,DateTimeCreated,Channels\n' +
        '9,Huda,Saleh,971551234567,,AE,en,,open,Lead,Lina,,2026-10-01 09:00,2026-09-06 08:15,WhatsApp\n',
    );
    expect(csvKind(contact)).toBe('contacts');
    expect(mapContact(csvContact(contact ?? {}, 'Asia/Dubai'))).toMatchObject({
      id: '9',
      name: 'Huda Saleh',
      waId: '971551234567',
      open: true,
      assigneeName: 'Lina',
      createdAt: new Date('2026-09-06T04:15:00Z'),
    });
    const [msg] = csvRecords(
      'Date & Time,Sender ID,Sender Type,Contact ID,Message ID,Content Type,Message Type,Content,Channel ID,Type,Sub Type\n' +
        '2026-09-05 14:38,9,contact,9,777,attachment,message,"{""type"":""attachment"",""attachment"":{""type"":""file"",""url"":""https://cdn.chatapi.net/x.pdf"",""fileName"":""passport.pdf"",""mimeType"":""application/pdf"",""size"":1234}}",551040,,\n',
    );
    expect(csvKind(msg)).toBe('messages');
    const m = mapMessage(csvMessage(msg ?? {}, 'Asia/Dubai'));
    expect(m).toMatchObject({
      id: '777',
      channelId: '551040',
      direction: 'inbound',
      content: { kind: 'document', fileName: 'passport.pdf' },
      media: { url: 'https://cdn.chatapi.net/x.pdf' },
    });
    expect(m?.at?.toISOString()).toBe('2026-09-05T10:38:00.000Z');
    expect(
      csvKind(
        csvRecords('Conversation ID,Contact ID,Assignee,Closing Note Summary\n1,9,Lina,x\n')[0],
      ),
    ).toBe('conversations');
  });

  it('reads a conversation row: holder ids, the closing note and its time', () => {
    const [row] = csvRecords(
      'Conversation ID,Contact ID,DateTime Conversation Opened,DateTime Conversation Closed,Assignee,First Assignee,Closed By,Closing Note Summary\n' +
        '77,501,2026-09-05 10:00,2026-09-05 14:38,1199830,76223397,1199830,"Topic\nSummary"\n',
    );
    expect(csvConversation(row ?? {}, 'Asia/Dubai')).toEqual({
      id: '77',
      contactId: '501',
      assigneeId: '1199830',
      closedById: '1199830',
      summary: 'Topic\nSummary',
      openedAt: '2026-09-05T06:00:00.000Z',
      closedAt: '2026-09-05T10:38:00.000Z',
    });
  });
});
