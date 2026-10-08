import { describe, expect, it } from 'vitest';
import { contrast } from './contrast.js';
import { COLOR_THEMES, TEXT_PAIRS, THEMES, UI_PAIRS } from './tokens.js';

describe.each(COLOR_THEMES)('%s', (theme) => {
  describe.each(['light', 'dark'] as const)('%s', (mode) => {
    const p = THEMES[theme][mode];
    it.each(TEXT_PAIRS)('%s on %s meets 4.5:1', (fg, bg) => {
      expect(contrast(p[fg], p[bg])).toBeGreaterThanOrEqual(4.5);
    });
    it.each(UI_PAIRS)('%s on %s meets 3:1', (fg, bg) => {
      expect(contrast(p[fg], p[bg])).toBeGreaterThanOrEqual(3);
    });
  });
});
