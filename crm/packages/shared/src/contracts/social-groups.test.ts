import { describe, expect, it } from 'vitest';
import {
  extractGroupLinks,
  groupLimitsSchema,
  socialProtectionSettingsSchema,
} from './social-groups.js';

describe('extractGroupLinks (ADR 0058)', () => {
  it('reads addresses and names from a CSV file, without duplicates', () => {
    const r = extractGroupLinks(
      [
        'Name,URL,Category',
        'UAE Restaurants for Sale,https://www.facebook.com/groups/uaerestaurants/,Restaurants',
        '"Diesel Traders",https://m.facebook.com/groups/12345?ref=share,Diesel',
        'Again,https://facebook.com/groups/uaerestaurants,x',
        'Oil and Gas Network,https://www.linkedin.com/groups/9876543/,Oil',
      ].join('\n'),
    );
    expect(r.found).toEqual([
      { url: 'https://www.facebook.com/groups/uaerestaurants', name: 'UAE Restaurants for Sale' },
      { url: 'https://www.facebook.com/groups/12345', name: 'Diesel Traders' },
      { url: 'https://www.linkedin.com/groups/9876543', name: 'Oil and Gas Network' },
    ]);
    expect(r.withoutAddress).toEqual([]);
  });

  it('reads an HTML export and plain pasted addresses', () => {
    const html =
      '<div><a href="https://www.facebook.com/groups/scrapuae/">Scrap Metal UAE</a></div>' +
      '<p>https://www.linkedin.com/groups/555/</p>';
    expect(extractGroupLinks(html).found).toEqual([
      { url: 'https://www.facebook.com/groups/scrapuae', name: 'Scrap Metal UAE' },
      { url: 'https://www.linkedin.com/groups/555', name: null },
    ]);
  });

  it('lists group names found in a JSON export without an address, never inventing one', () => {
    const r = extractGroupLinks(
      JSON.stringify({
        groups_joined: [
          { title: 'You joined a group', data: [{ name: 'LPG Businesses UAE' }] },
          { name: 'Factories for Sale', href: 'https://www.facebook.com/groups/factories' },
        ],
      }),
    );
    expect(r.found).toEqual([
      { url: 'https://www.facebook.com/groups/factories', name: 'Factories for Sale' },
    ]);
    expect(r.withoutAddress).toEqual(['LPG Businesses UAE']);
  });
});

describe('protection settings', () => {
  it('enforces the daily limit by default and keeps LinkedIn optional', () => {
    const s = socialProtectionSettingsSchema.parse({});
    expect(s.enforceDailyLimit).toBe(true);
    expect(s.groupLimits).toBeNull();
    const l = groupLimitsSchema.parse({
      maxPer24h: 5,
      maxPerCampaign: 20,
      maxPerBatch: 2,
      minIntervalMinutes: 15,
      batchGapMinutes: 120,
      minDaysPerGroup: 7,
      duplicateWindowDays: 30,
    });
    expect(l.maxPer24hLinkedin).toBeNull();
  });
});
