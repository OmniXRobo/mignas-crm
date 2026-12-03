import { describe, expect, it } from 'vitest';
import { draftComponents, templateDraftSchema, templateVariables } from './templates.js';

const base = {
  channelAccountId: '01a23bdb-6d53-72cb-bf93-4605204a241d',
  name: 'visa_update',
  language: 'en',
  category: 'UTILITY',
} as const;

describe('template drafts', () => {
  it('finds variables once each, in order', () => {
    expect(templateVariables('Hi {{1}}, {{2}} and {{1}} again')).toEqual(['1', '2']);
    expect(templateVariables('Hi {{ first_name }}')).toEqual(['first_name']);
  });

  it('refuses mixed, gapped or unexampled variables', () => {
    const issues = (body: string, examples: Record<string, string> = {}) =>
      templateDraftSchema
        .safeParse({ ...base, body, examples })
        .error?.issues.map((i) => i.path.join('.'));
    expect(issues('Hi {{1}} {{name}}', { '1': 'a', name: 'b' })).toEqual(['body']);
    expect(issues('Hi {{2}}', { '2': 'a' })).toEqual(['body']);
    expect(issues('Hi {{1}}')).toEqual(['examples.1']);
    expect(issues('Hi {{1}}', { '1': 'Sara' })).toBeUndefined();
  });

  it('builds positional and named examples in Meta’s shape', () => {
    const p = templateDraftSchema.parse({ ...base, body: 'Hi {{1}}', examples: { '1': 'Sara' } });
    expect(draftComponents(p, null)).toEqual([
      { type: 'BODY', text: 'Hi {{1}}', example: { body_text: [['Sara']] } },
    ]);
    const n = templateDraftSchema.parse({
      ...base,
      header: { kind: 'document' },
      body: 'Hi {{first_name}}',
      examples: { first_name: 'Sara' },
    });
    expect(draftComponents(n, 'H1')).toEqual([
      { type: 'HEADER', format: 'DOCUMENT', example: { header_handle: ['H1'] } },
      {
        type: 'BODY',
        text: 'Hi {{first_name}}',
        example: { body_text_named_params: [{ param_name: 'first_name', example: 'Sara' }] },
      },
    ]);
  });
});
