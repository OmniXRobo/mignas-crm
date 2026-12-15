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

describe('Facebook "Download your information" groups files (ADR 0058)', () => {
  // UTF-8 written as one \u00XX escape per byte, as Facebook's JSON export does.
  const fbText = (v: string) => String.fromCharCode(...new TextEncoder().encode(v));

  it('reads group_membership_activity.json in the older data/title shape', () => {
    const r = extractGroupLinks(
      JSON.stringify({
        groups_joined_v2: [
          {
            timestamp: 1,
            title: 'You joined Scrap Metal UAE.',
            data: [{ name: 'Scrap Metal UAE' }],
          },
          { timestamp: 2, title: 'You became a member of Diesel Traders GCC.' },
          { timestamp: 3, title: 'You joined a group.' },
        ],
      }),
    );
    expect(r.found).toEqual([]);
    expect(r.withoutAddress).toEqual(['Scrap Metal UAE', 'Diesel Traders GCC']);
  });

  it('reads your_groups.json, fixes Arabic text and keeps links from label_values', () => {
    const r = extractGroupLinks(
      JSON.stringify({
        groups_admined_v2: [{ name: fbText('عقارات دبي'), timestamp: 1 }],
        groups: [
          {
            timestamp: 2,
            label_values: [
              { label: 'Name', value: 'Factories for Sale UAE' },
              { label: 'URL', href: 'https://www.facebook.com/groups/123456789/' },
            ],
          },
          { timestamp: 3, label_values: [{ label: 'Group name', value: 'LPG Network' }] },
        ],
      }),
    );
    expect(r.found).toEqual([
      { url: 'https://www.facebook.com/groups/123456789', name: 'Factories for Sale UAE' },
    ]);
    expect(r.withoutAddress).toEqual(['عقارات دبي', 'LPG Network']);
  });

  it('takes the group from links to posts in posts_in_groups.json, not attachment names', () => {
    const r = extractGroupLinks(
      JSON.stringify([
        {
          title: 'You posted in Restaurants for Sale Dubai.',
          attachments: [{ data: [{ external_context: { name: 'A shared article' } }] }],
          data: [{ post: 'For sale' }],
          url: 'https://www.facebook.com/groups/restaurantsdubai/posts/9988776655/',
        },
      ]).replace('"url"', '"group_post_url"'),
    );
    expect(r.found).toEqual([
      {
        url: 'https://www.facebook.com/groups/restaurantsdubai',
        name: 'Restaurants for Sale Dubai',
      },
    ]);
    expect(r.withoutAddress).toEqual([]);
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
