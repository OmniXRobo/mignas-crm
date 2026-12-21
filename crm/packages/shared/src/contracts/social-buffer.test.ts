import { describe, expect, it } from 'vitest';
import { X_MAX_WEIGHT, xThread, xWeightedLength } from './social-buffer.js';

/** The Super Market caption that went to posting by hand on production (ADR 0070). */
const LONG = `🛒 Supermarket for Sale in Dubai, UAE

An established supermarket in a good retail location is available at an attractive asking price. The store is fully operational, with strong sales and the potential for a good return on investment.

💬 Interested in a viewing? Send “Dubai Supermarket” to Mignas Business Investment LLC on WhatsApp.

+971 58 525 3400 · https://wa.me/971585253400
+971 58 574 3432 · https://wa.me/971585743432
+971 58 543 4383 · https://wa.me/971585434383

🌐 https://mignasllc.com/

#SupermarketForSale #DubaiBusinessForSale #DubaiRetail #MignasBusinessInvestment

https://mignasllc.com/

https://wa.me/971585434383

#SupermarketForSale #DubaiBusinessForSale #DubaiRetail #MignasBusinessInvestment`;

describe('xThread', () => {
  it('keeps a caption that fits as one post', () => {
    expect(xThread('  Short post.  ')).toEqual(['Short post.']);
    expect(xThread('')).toEqual([]);
  });

  it('cuts a long caption between paragraphs, every post within 280, repeats kept once', () => {
    const parts = xThread(LONG);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(xWeightedLength(p)).toBeLessThanOrEqual(X_MAX_WEIGHT);
    const joined = parts.join('\n\n');
    expect(joined.startsWith('🛒 Supermarket for Sale in Dubai, UAE')).toBe(true);
    expect(joined.split('#SupermarketForSale').length - 1).toBe(1);
    expect(joined.split('https://mignasllc.com/').length - 1).toBe(2);
    expect(joined).toContain('https://wa.me/971585434383');
  });

  it('cuts a paragraph that is too long by sentences, then words', () => {
    const sentence = 'This sentence is about forty characters. ';
    const parts = xThread(sentence.repeat(20).trim());
    expect(parts.length).toBeGreaterThan(2);
    for (const p of parts) {
      expect(xWeightedLength(p)).toBeLessThanOrEqual(X_MAX_WEIGHT);
      expect(p.endsWith('.')).toBe(true);
    }
    const word = 'x'.repeat(700);
    const cut = xThread(word);
    expect(cut.join('')).toBe(word);
    for (const p of cut) expect(xWeightedLength(p)).toBeLessThanOrEqual(X_MAX_WEIGHT);
  });
});
