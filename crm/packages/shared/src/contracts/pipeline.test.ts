import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { clientStatusInputSchema, updateChatContactSchema } from './inbox.js';
import {
  BROKERAGE_STATUSES,
  consultantReportQuerySchema,
  dealInputSchema,
  stageClosed,
} from './pipeline.js';

describe('client status stages (ADR 0064)', () => {
  it('a stage sets closed: won and lost end the journey', () => {
    expect(
      clientStatusInputSchema.parse({ name: 'Deal closed', color: 'green', stage: 'won' }),
    ).toEqual({ name: 'Deal closed', color: 'green', stage: 'won', closed: true });
    expect(
      clientStatusInputSchema.parse({
        name: 'Signed',
        color: 'amber',
        stage: 'signed',
        closed: true,
      }).closed,
    ).toBe(false);
  });

  it('older clients that send only closed still work', () => {
    expect(
      clientStatusInputSchema.parse({ name: 'Closed', color: 'green', closed: true }).stage,
    ).toBe('won');
    expect(clientStatusInputSchema.parse({ name: 'New', color: 'gray' }).stage).toBe('open');
  });

  it('refuses an unknown stage', () => {
    expect(() =>
      clientStatusInputSchema.parse({ name: 'X', color: 'gray', stage: 'maybe' }),
    ).toThrow();
  });

  it('stageClosed', () => {
    expect(['open', 'signed', 'won', 'lost'].map((s) => stageClosed(s as 'open'))).toEqual([
      false,
      false,
      true,
      true,
    ]);
  });
});

describe('the deal', () => {
  it('takes amounts in minor units and a currency code', () => {
    expect(
      dealInputSchema.parse({ side: 'seller', valueMinor: 250_000_000, currency: 'AED' }),
    ).toEqual({ side: 'seller', valueMinor: 250_000_000, currency: 'AED' });
    expect(() => dealInputSchema.parse({ valueMinor: -1 })).toThrow();
    expect(() => dealInputSchema.parse({ valueMinor: 1.5 })).toThrow();
    expect(() => dealInputSchema.parse({ currency: 'dirham' })).toThrow();
    expect(() => dealInputSchema.parse({ side: 'agent' })).toThrow();
  });

  it('is part of the contact update', () => {
    expect(updateChatContactSchema.parse({ deal: { side: null } })).toEqual({
      deal: { side: null },
    });
  });
});

describe('consultant report query', () => {
  it('needs both days, in order, for a custom period', () => {
    expect(consultantReportQuerySchema.parse({}).period).toBe('this_month');
    expect(() =>
      consultantReportQuerySchema.parse({ period: 'custom', from: '2026-01-01' }),
    ).toThrow();
    expect(() =>
      consultantReportQuerySchema.parse({ period: 'custom', from: '2026-02-01', to: '2026-01-01' }),
    ).toThrow();
    expect(
      consultantReportQuerySchema.parse({ period: 'custom', from: '2026-01-01', to: '2026-01-31' })
        .to,
    ).toBe('2026-01-31');
  });
});

describe('brokerage statuses', () => {
  it('the business-broker profile seeds the same list as Add brokerage statuses', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const profile = JSON.parse(
      readFileSync(resolve(here, '../../../db/profiles/business-broker.json'), 'utf8'),
    ) as { clientStatuses: { name: string; color: string; stage: string }[] };
    expect(profile.clientStatuses).toEqual(
      BROKERAGE_STATUSES.map((s) => ({ name: s.name, color: s.color, stage: s.stage })),
    );
  });

  it('names fit the 40-character limit and are unique', () => {
    const names = BROKERAGE_STATUSES.map((s) => s.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    expect(names.every((n) => n.length <= 40)).toBe(true);
  });
});
