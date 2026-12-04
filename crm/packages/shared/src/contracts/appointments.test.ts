import { describe, expect, it } from 'vitest';
import { appointmentInputSchema, isTimeZone, timeZoneForPhone } from './appointments.js';

describe('appointments', () => {
  it('guesses the client’s time zone from their phone', () => {
    expect(timeZoneForPhone('+919812345678')).toBe('Asia/Kolkata');
    expect(timeZoneForPhone('971501234567')).toBe('Asia/Dubai');
    expect(timeZoneForPhone('+923001234567')).toBe('Asia/Karachi');
    expect(timeZoneForPhone('+447700900123')).toBe('Europe/London');
    expect(timeZoneForPhone(null)).toBeNull();
    expect(timeZoneForPhone('+999')).toBeNull();
  });

  it('every zone in the list is one the runtime knows', () => {
    for (const phone of ['91', '971', '1', '7', '54', '380', '977'])
      expect(isTimeZone(timeZoneForPhone(phone) ?? '')).toBe(true);
  });

  it('checks the time zone and only takes https links', () => {
    const base = {
      conversationId: '0190c9b4-6f2a-7a00-8000-000000000001',
      startsAt: '2026-12-05T06:00:00.000Z',
      customerTimeZone: 'Asia/Kolkata',
      kind: 'google_meet',
    };
    expect(appointmentInputSchema.safeParse(base).success).toBe(true);
    expect(
      appointmentInputSchema.safeParse({ ...base, customerTimeZone: 'Mars/Base' }).success,
    ).toBe(false);
    expect(
      appointmentInputSchema.safeParse({ ...base, joinUrl: 'http://meet.google.com/abc' }).success,
    ).toBe(false);
    expect(
      appointmentInputSchema.safeParse({ ...base, joinUrl: 'https://meet.google.com/abc-defg-hij' })
        .success,
    ).toBe(true);
  });
});
