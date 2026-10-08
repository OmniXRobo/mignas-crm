import { describe, expect, it } from 'vitest';
import { labelInputSchema, startChatSchema, waDigits } from './inbox.js';

describe('waDigits', () => {
  it('accepts international numbers written the usual ways', () => {
    expect(waDigits('+971 50 444-0001')).toBe('971504440001');
    expect(waDigits('00971504440001')).toBe('971504440001');
    expect(waDigits(' +44 (20) 7946 0958 ')).toBe('442079460958');
  });

  it('refuses local numbers, letters and impossible lengths', () => {
    expect(waDigits('050 444 0001')).toBeNull();
    expect(waDigits('+971 50 CALL ME')).toBeNull();
    expect(waDigits('+1234')).toBeNull();
    expect(waDigits('+0971504440001')).toBeNull();
  });
});

describe('startChatSchema and labelInputSchema', () => {
  it('explains a missing country code', () => {
    const r = startChatSchema.safeParse({
      channelAccountId: '01a11120-385a-77d3-912b-3f928de13e0d',
      phone: '0504440001',
    });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain('country code');
  });

  it('labels need a short name and a known colour', () => {
    expect(labelInputSchema.safeParse({ name: ' New lead ', color: 'blue' }).data).toEqual({
      name: 'New lead',
      color: 'blue',
    });
    expect(labelInputSchema.safeParse({ name: '', color: 'blue' }).success).toBe(false);
    expect(labelInputSchema.safeParse({ name: 'x', color: 'purple' }).success).toBe(false);
  });
});
