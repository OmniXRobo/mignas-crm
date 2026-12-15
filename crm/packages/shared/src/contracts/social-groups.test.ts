import { describe, expect, it } from 'vitest';
import {
  extractGroupLinks,
  groupSearchUrl,
  groupUrlKey,
  isNameOnlyGroupUrl,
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
  // Shapes copied from a real export (2026-12-15); the names are made up.
  // UTF-8 written as one \u00XX escape per byte, as Facebook's JSON export does.
  const fbText = (v: string) => String.fromCharCode(...new TextEncoder().encode(v));
  const groupEntry = (name: string) => ({
    dict: [{ dict: [{ label: 'Name', value: name }], title: '' }],
    title: 'Group',
  });

  it('reads group_membership_activity.json and leaves out groups the account left', () => {
    const r = extractGroupLinks(
      JSON.stringify({
        groups_joined_v2: [
          {
            timestamp: 1,
            data: [{ name: 'Scrap Metal UAE' }],
            title: 'You became a member of Scrap Metal UAE.',
          },
          {
            timestamp: 2,
            data: [{ name: 'Diesel Traders GCC' }],
            title: 'Diesel Traders GCC has approved your request to participate.',
          },
          { timestamp: 3, data: [{ name: fbText('عقارات دبي') }], title: 'x' },
          {
            timestamp: 4,
            data: [{ name: 'Old Jobs Group' }],
            title: 'You became a member of Old Jobs Group.',
          },
          { timestamp: 5, title: 'You stopped being a member of Old Jobs Group.' },
        ],
      }),
      { fileName: 'group_membership_activity.json' },
    );
    expect(r.found).toEqual([]);
    expect(r.withoutAddress).toEqual(['Scrap Metal UAE', 'Diesel Traders GCC', 'عقارات دبي']);
  });

  it("reads the profile's own group from your_groups.json, not its description", () => {
    const r = extractGroupLinks(
      JSON.stringify({
        timestamp: 1,
        media: [],
        label_values: [
          { label: 'Name', value: 'UAE Tours Club' },
          { label: 'Description', value: 'Tours https://www.facebook.com/groups/othergroup' },
        ],
      }),
      { fileName: 'your_groups.json' },
    );
    expect(r).toMatchObject({ found: [], withoutAddress: ['UAE Tours Club'] });
  });

  it('pairs post links with the Group entry beside them (pending posts, admin actions)', () => {
    const pending = [
      {
        timestamp: 1,
        label_values: [
          { label: 'Message', value: 'See https://www.facebook.com/groups/quoted/ too' },
          {
            label: 'URL',
            value: 'https://www.facebook.com/groups/261763574395000/permalink/2323296331575037/',
            href: 'https://www.facebook.com/groups/261763574395000/permalink/2323296331575037/',
          },
          groupEntry('Business for sale Dubai'),
        ],
      },
    ];
    const admin = {
      timestamp: 2,
      label_values: [
        {
          dict: [
            {
              dict: [
                { label: 'URL', href: 'https://www.facebook.com/groups/psaoil/permalink/408/' },
                groupEntry('Global Fuel Traders'),
                {
                  dict: [{ dict: [{ label: 'Name', value: 'The page itself' }] }],
                  title: 'Author',
                },
              ],
              title: '',
            },
          ],
          title: 'Content',
        },
      ],
    };
    expect(extractGroupLinks(JSON.stringify(pending)).found).toEqual([
      { url: 'https://www.facebook.com/groups/261763574395000', name: 'Business for sale Dubai' },
    ]);
    expect(extractGroupLinks(JSON.stringify(admin))).toMatchObject({
      found: [{ url: 'https://www.facebook.com/groups/psaoil', name: 'Global Fuel Traders' }],
      withoutAddress: [],
    });
  });

  it('names groups from posts_in_groups.json titles and ignores invitations received', () => {
    const posts = extractGroupLinks(
      JSON.stringify({
        group_posts_v2: [
          {
            timestamp: 1,
            data: [{ post: 'For sale' }],
            title: 'Acme LLC posted in Restaurants for Sale Dubai.',
          },
          { timestamp: 2, data: [], title: 'Acme LLC created the group UAE Tours Club.' },
        ],
      }),
    );
    expect(posts.withoutAddress).toEqual(['Restaurants for Sale Dubai', 'UAE Tours Club']);
    const invites = extractGroupLinks(
      JSON.stringify([{ timestamp: 1, label_values: [groupEntry('Not Joined Group')] }]),
      { fileName: "group_invites_you've_received.json" },
    );
    expect(invites.withoutAddress).toEqual([]);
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

describe('group names, ids and nested JSON (simplified import)', () => {
  it('turns a group id into its address and keeps nested names', () => {
    const r = extractGroupLinks(
      JSON.stringify({
        export: {
          account: 'My profile',
          joined_groups: [
            { group_id: '123456789012', name: 'UAE Business for Sale' },
            { name: 'Restaurants Dubai', url: 'https://www.facebook.com/groups/restodubai/' },
            { name: 'Investors GCC' },
          ],
        },
      }),
      { fileName: 'my_groups.json' },
    );
    expect(r.found).toEqual([
      { url: 'https://www.facebook.com/groups/123456789012', name: 'UAE Business for Sale' },
      { url: 'https://www.facebook.com/groups/restodubai', name: 'Restaurants Dubai' },
    ]);
    expect(r.withoutAddress).toEqual(['Investors GCC']);
  });

  it('keeps a group known by name only as a search address with its own key', () => {
    const url = groupSearchUrl('facebook_group', 'Dubai, Hotels & Cafés');
    const k = groupUrlKey(url);
    expect(k?.kind).toBe('facebook_group');
    expect(k?.key).toBe('fbname:dubai, hotels & cafés');
    expect(isNameOnlyGroupUrl(url)).toBe(true);
    expect(isNameOnlyGroupUrl('https://www.facebook.com/groups/123')).toBe(false);
    expect(groupUrlKey(groupSearchUrl('linkedin_group', 'Oil Traders'))?.key).toBe(
      'liname:oil traders',
    );
  });
});

describe('import problems are explained', () => {
  it('says when a JSON file is broken or has no groups', () => {
    const broken = extractGroupLinks('{"groups": [', { fileName: 'groups.json' });
    expect(broken.problem).toBe('invalid_json');
    expect(broken.detail).toBeTruthy();
    const none = extractGroupLinks(JSON.stringify({ settings: { theme: 'dark' } }));
    expect(none.problem).toBe('no_groups');
    const ok = extractGroupLinks('https://www.facebook.com/groups/abc');
    expect(ok.problem).toBeNull();
  });
});
