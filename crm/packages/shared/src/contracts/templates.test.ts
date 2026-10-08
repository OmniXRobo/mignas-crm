import { describe, expect, it } from 'vitest';
import { fillPlaceholders, placeholders, templateForm } from './templates.js';

describe('template variables', () => {
  it('finds named and numbered variables once, in order', () => {
    expect(placeholders('Hi {{first_name}}, your {{ country }} visa, {{first_name}}')).toEqual([
      'first_name',
      'country',
    ]);
    expect(placeholders('{{2}} then {{1}}')).toEqual(['2', '1']);
  });

  it('fills what is given and leaves the rest visible', () => {
    expect(fillPlaceholders('Hi {{1}}, {{2}}', { '1': 'Sara' })).toBe('Hi Sara, {{2}}');
  });

  it('works out the form, and flags parts FlyDesk cannot send', () => {
    const form = templateForm([
      { type: 'HEADER', format: 'IMAGE' },
      { type: 'BODY', text: 'Dear {{1}}' },
      { type: 'FOOTER', text: 'OmniX Global Ai' },
      {
        type: 'BUTTONS',
        buttons: [
          { type: 'URL', text: 'Open', url: 'https://x.test/{{1}}' },
          { type: 'URL', text: 'Site', url: 'https://x.test/' },
          { type: 'COPY_CODE' },
        ],
      },
    ]);
    expect(form.header).toEqual({ kind: 'image' });
    expect(form.body.params).toEqual(['1']);
    expect(form.buttons.map((b) => b.param)).toEqual([
      { name: '1', kind: 'url' },
      null,
      { name: 'coupon_code', kind: 'coupon' },
    ]);
    expect(form.unsupported).toBeNull();
    expect(templateForm([{ type: 'BODY', text: 'x' }, { type: 'CAROUSEL' }]).unsupported).toBe(
      'a carousel part',
    );
    expect(
      templateForm([{ type: 'BUTTONS', buttons: [{ type: 'CATALOG', text: 'View' }] }]).unsupported,
    ).toBe('a catalog button');
  });
});
