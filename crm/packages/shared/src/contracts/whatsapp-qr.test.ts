import { describe, expect, it } from 'vitest';
import { optOutIntent, plainWords, qrSettings, qrSettingsSchema } from './whatsapp-qr.js';

describe('optOutIntent', () => {
  it.each([
    'STOP',
    ' stop. ',
    'Stop!',
    'Unsubscribe',
    'please stop',
    'opt-out',
    'إيقاف',
    'توقّف',
    'إلغاء الاشتراك',
  ])('reads %s as an opt-out', (t) => {
    expect(optOutIntent(t)).toBe('stop');
  });
  it.each(['START', 'start', 'ابدأ', 'opt in'])('reads %s as opting back in', (t) => {
    expect(optOutIntent(t)).toBe('start');
  });
  it.each(['please stop by tomorrow', 'non-stop flights?', 'when do we start?', '', null])(
    'leaves %s alone',
    (t) => {
      expect(optOutIntent(t)).toBeNull();
    },
  );
});

describe('plainWords', () => {
  it('treats copies that differ only in case, spacing or punctuation as the same', () => {
    expect(plainWords('Hello,   THERE!!')).toBe(plainWords('hello there'));
  });
});

describe('settings', () => {
  it('is off with a limit of 30 until someone sets it', () => {
    expect(qrSettings(undefined)).toEqual({
      enabled: false,
      defaultDailyCap: 30,
      copyHistory: true,
    });
    expect(qrSettings('nonsense')).toEqual({
      enabled: false,
      defaultDailyCap: 30,
      copyHistory: true,
    });
  });
  it('never takes a limit above the ceiling', () => {
    expect(qrSettingsSchema.safeParse({ enabled: true, defaultDailyCap: 500 }).success).toBe(false);
  });
});
