import { describe, expect, it } from 'vitest';
import {
  bufferCaption,
  bufferPlatformOf,
  bufferPostProblems,
  X_MAX_WEIGHT,
  xThread,
  xWeightedLength,
} from './social-buffer.js';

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

describe('TikTok and Pinterest through Buffer (ADR 0071)', () => {
  it('knows the channels the CRM publishes to', () => {
    expect(['twitter', 'tiktok', 'pinterest', 'linkedin'].map(bufferPlatformOf)).toEqual([
      'x',
      'tiktok',
      'pinterest',
      null,
    ]);
  });

  it('leaves a caption that fits alone', () => {
    expect(bufferCaption('pinterest', ' Bakery for sale.\n\n#Dubai ')).toBe(
      'Bakery for sale.\n\n#Dubai',
    );
  });

  it('shortens a long caption to what Pinterest takes, at the end of a sentence', () => {
    const sentence = 'This bakery trades every day of the week. ';
    const cut = bufferCaption('pinterest', sentence.repeat(30));
    expect(cut.length).toBeLessThanOrEqual(500);
    expect(cut.length).toBeGreaterThan(300);
    expect(cut.endsWith('week.')).toBe(true);
    // Text without any break is still cut, and never inside an emoji.
    const emoji = bufferCaption('pinterest', `a${'😀'.repeat(400)}`);
    expect(emoji.length).toBeLessThanOrEqual(500);
    expect(emoji.endsWith('😀')).toBe(true);
  });

  it('keeps the first five hashtags on TikTok, Arabic ones included', () => {
    expect(bufferCaption('tiktok', 'Go #one #two #دبي #four #five #six\n#seven')).toBe(
      'Go #one #two #دبي #four #five',
    );
    expect(bufferCaption('pinterest', '#1a #2a #3a #4a #5a #6a')).toContain('#6a');
  });

  it('says what is missing', () => {
    const base = { text: 'Hi', thread: [], photos: 0, videos: 0 };
    expect(bufferPostProblems('tiktok', base)).toEqual(['TikTok needs a photo or a video.']);
    expect(bufferPostProblems('tiktok', { ...base, photos: 10 })).toEqual([]);
    expect(bufferPostProblems('tiktok', { ...base, photos: 11 })[0]).toContain('at most 10');
    expect(bufferPostProblems('pinterest', { ...base, photos: 1 })[0]).toContain('board');
    expect(bufferPostProblems('pinterest', { ...base, videos: 1, board: 'b' })).toEqual([]);
    expect(bufferPostProblems('x', base)).toEqual([]);
  });
});
