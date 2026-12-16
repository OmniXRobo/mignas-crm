import { describe, expect, it } from 'vitest';
import {
  catalogProductFieldsSchema,
  catalogProductSchema,
  priceFromMeta,
  priceToMinor,
} from './catalog.js';
import { sendContactsSchema } from './media.js';

describe('catalogue products (ADR 0063)', () => {
  it('turns typed prices into Meta’s minor units', () => {
    expect(priceToMinor('1500')).toBe(150000);
    expect(priceToMinor('1,500.5')).toBe(150050);
    expect(priceToMinor('5.99')).toBe(599);
    expect(priceToMinor('0.07')).toBe(7);
    expect(priceToMinor('12.345')).toBeNull();
    expect(priceToMinor('AED 10')).toBeNull();
    expect(priceToMinor('')).toBeNull();
  });

  it('reads the number back from Meta’s formatted price', () => {
    expect(priceFromMeta('AED 12,500.00')).toBe('12500.00');
    expect(priceFromMeta('AED1,500.50')).toBe('1500.50');
    expect(priceFromMeta(null)).toBe('');
  });

  it('checks a product before Meta sees it', () => {
    const ok = catalogProductSchema.parse({
      retailerId: 'golden-visa',
      name: ' Golden visa ',
      price: '12,500',
      currency: 'aed',
      url: '',
      imageUrl: '',
    });
    expect(ok).toMatchObject({
      retailerId: 'golden-visa',
      name: 'Golden visa',
      currency: 'AED',
      availability: 'in stock',
    });
    expect(ok.url).toBeUndefined();
    expect(ok.imageUrl).toBeUndefined();
    const bad = catalogProductSchema.safeParse({
      retailerId: 'has space',
      name: '',
      price: 'ten',
      currency: 'DIRHAM',
      availability: 'sold',
      imageUrl: 'http://not-https.example/a.jpg',
    });
    expect(bad.success).toBe(false);
    const paths = bad.error?.issues.map((i) => i.path.join('.')) ?? [];
    expect(paths).toEqual(
      expect.arrayContaining([
        'retailerId',
        'name',
        'price',
        'currency',
        'availability',
        'imageUrl',
      ]),
    );
  });

  it('reads the multipart form’s JSON', () => {
    const r = catalogProductFieldsSchema.safeParse({
      data: JSON.stringify({ retailerId: 'a', name: 'A', price: '1', currency: 'AED' }),
    });
    expect(r.success).toBe(true);
    expect(catalogProductFieldsSchema.safeParse({ data: '{' }).success).toBe(false);
  });
});

describe('contact cards', () => {
  it('needs a name and 1 to 5 phone numbers', () => {
    const base = { clientId: crypto.randomUUID() };
    expect(
      sendContactsSchema.safeParse({
        ...base,
        contacts: [{ name: 'Sara', phones: ['+971 50 123 4567'] }],
      }).success,
    ).toBe(true);
    expect(
      sendContactsSchema.safeParse({ ...base, contacts: [{ name: 'Sara', phones: [] }] }).success,
    ).toBe(false);
    expect(
      sendContactsSchema.safeParse({ ...base, contacts: [{ name: 'Sara', phones: ['call me'] }] })
        .success,
    ).toBe(false);
    expect(sendContactsSchema.safeParse({ ...base, contacts: [] }).success).toBe(false);
  });
});
