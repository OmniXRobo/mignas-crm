import { describe, expect, it } from 'vitest';
import {
  conditionMatches,
  containsKeyword,
  countryOfPhone,
  emptyFacts,
  groupMatches,
  stageOf,
} from './lead-routing.js';

const facts = (f: Partial<ReturnType<typeof emptyFacts>>) => ({ ...emptyFacts('whatsapp'), ...f });

describe('lead routing conditions (ADR 0052)', () => {
  it('matches keywords as whole words, ignoring case and accents', () => {
    expect(containsKeyword('Hi, I need a SAUDI job please', 'saudi job')).toBe(true);
    expect(containsKeyword('What is the price?', 'PR')).toBe(false);
    expect(containsKeyword('Canada PR process', 'Canada PR')).toBe(true);
    expect(containsKeyword('Café opening', 'cafe')).toBe(true);
  });

  it('matches Meta ids exactly, with or without act_', () => {
    const f = facts({ adId: '120200001', adAccountId: 'act_998877' });
    expect(conditionMatches({ field: 'ad_id', operator: 'equals', values: ['120200001'] }, f)).toBe(
      true,
    );
    expect(conditionMatches({ field: 'ad_id', operator: 'equals', values: ['12020000'] }, f)).toBe(
      false,
    );
    expect(
      conditionMatches({ field: 'ad_account_id', operator: 'equals', values: ['act_998877'] }, f),
    ).toBe(true);
  });

  it('matches names by exact, contains and starts with', () => {
    const f = facts({ adName: 'Gulf Leads India' });
    expect(
      conditionMatches({ field: 'ad_name', operator: 'equals', values: ['gulf leads india'] }, f),
    ).toBe(true);
    expect(conditionMatches({ field: 'ad_name', operator: 'contains', values: ['leads'] }, f)).toBe(
      true,
    );
    expect(
      conditionMatches({ field: 'ad_name', operator: 'starts_with', values: ['Gulf'] }, f),
    ).toBe(true);
    expect(
      conditionMatches({ field: 'ad_name', operator: 'starts_with', values: ['India'] }, f),
    ).toBe(false);
  });

  it('combines conditions with all (AND) and any (OR)', () => {
    const f = facts({ message: 'Poland work visa', country: 'IN' });
    const europe = {
      field: 'message' as const,
      operator: 'contains_any' as const,
      values: ['Poland', 'Romania'],
    };
    const uae = { field: 'country' as const, operator: 'equals' as const, values: ['AE'] };
    expect(groupMatches({ match: 'all', conditions: [europe, uae] }, f)).toBe(false);
    expect(groupMatches({ match: 'any', conditions: [europe, uae] }, f)).toBe(true);
  });

  it('missing facts never match positive conditions', () => {
    const f = facts({});
    expect(
      conditionMatches({ field: 'campaign_name', operator: 'contains', values: ['x'] }, f),
    ).toBe(false);
    expect(conditionMatches({ field: 'campaign_name', operator: 'exists', values: [] }, f)).toBe(
      false,
    );
    expect(
      conditionMatches({ field: 'existing_customer', operator: 'is_false', values: [] }, f),
    ).toBe(true);
  });

  it('puts stable ids ahead of names in the precedence', () => {
    expect(
      stageOf('campaign', {
        match: 'all',
        conditions: [{ field: 'ad_id', operator: 'equals', values: ['1'] }],
      }),
    ).toBe('ad_id');
    expect(
      stageOf('campaign', {
        match: 'all',
        conditions: [{ field: 'ad_name', operator: 'equals', values: ['x'] }],
      }),
    ).toBe('ad_name');
    expect(
      stageOf('whatsapp', {
        match: 'all',
        conditions: [{ field: 'whatsapp_number', operator: 'equals', values: ['x'] }],
      }),
    ).toBe('wa_number');
    expect(
      stageOf('whatsapp', {
        match: 'all',
        conditions: [{ field: 'referral', operator: 'contains', values: ['x'] }],
      }),
    ).toBe('wa_referral');
    expect(
      stageOf('rule', {
        match: 'all',
        conditions: [{ field: 'message', operator: 'contains_any', values: ['x'] }],
      }),
    ).toBe('keyword');
  });

  it('finds the country from the calling code', () => {
    expect(countryOfPhone('971501234567')).toBe('AE');
    expect(countryOfPhone('919876543210')).toBe('IN');
    expect(countryOfPhone('+966 55 123 4567')).toBe('SA');
  });
});
