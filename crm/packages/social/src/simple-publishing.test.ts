import { encryptField, parseKeyring } from '@flydesk/db';
import { describe, expect, it } from 'vitest';
import { type AiUsage, aiCostMicros, aiDefaults, drawImage, writeAiPost } from './ai.js';
import { fileForPlatform } from './library.js';
import { AI_KEY_CONTEXT } from './types.js';

/** ADR 0061: photos per platform, AI posts with the business's details and logo, AI costs. */

type Seen = { url: string; init: RequestInit | undefined };

function answer(body: unknown, seen: Seen[]): typeof fetch {
  return ((url: string, init?: RequestInit) => {
    seen.push({ url, init });
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }) as typeof fetch;
}

const keyring = parseKeyring(`1:${Buffer.alloc(32, 9).toString('base64')}`, 1);
const OPENAI_KEY = 'sk-test-openai-key-1234567890';
const settings = {
  ...aiDefaults(),
  textProvider: 'openai' as const,
  textModel: 'gpt-6.1-terra',
  imageProvider: 'openai' as const,
  imageModel: 'gpt-image-2.6-sunburst',
  openaiKeyEnc: Buffer.from(encryptField(keyring, OPENAI_KEY, AI_KEY_CONTEXT('openai'))).toString(
    'base64',
  ),
  brand: {
    companyName: 'Acme Brokers',
    website: 'https://acme.example',
    whatsappNumbers: ['+971 50 000 0001', '+971 50 000 0002', '+971 50 000 0003'],
    contactLine: '',
  },
};

describe('photos per platform', () => {
  const file = (id: string, kind: 'image' | 'video', platforms: string[]) => ({
    id,
    organizationId: 'o',
    kind,
    platforms,
    mimeType: kind === 'image' ? 'image/jpeg' : 'video/mp4',
    storageKey: id,
    cuts: null,
    width: null,
    height: null,
  });

  it('uses the photo chosen for a platform, else the one for every platform', () => {
    const media = [
      file('all', 'image', []),
      file('ig', 'image', ['instagram']),
      file('x-only', 'image', ['x']),
      file('clip', 'video', []),
    ];
    expect(fileForPlatform(media, 'image', 'instagram')?.id).toBe('ig');
    expect(fileForPlatform(media, 'image', 'facebook')?.id).toBe('all');
    expect(fileForPlatform(media, 'image', 'x')?.id).toBe('x-only');
    expect(fileForPlatform(media, 'video', 'facebook')?.id).toBe('clip');
  });

  it('never gives a platform a photo chosen only for other platforms', () => {
    const media = [file('ig', 'image', ['instagram'])];
    expect(fileForPlatform(media, 'image', 'linkedin')).toBeNull();
    expect(fileForPlatform(media, 'video', 'instagram')).toBeNull();
  });
});

describe('AI usage costs', () => {
  const usage = (model: string, inputTokens: number, outputTokens: number): AiUsage => ({
    provider: 'openai',
    model,
    kind: 'text',
    inputTokens,
    outputTokens,
    images: 0,
  });

  it('prices tokens from the published per-million rates, in millionths of a dollar', () => {
    // 1,000 input × $1/M + 500 output × $5/M = $0.0035 = 3,500 micro-dollars.
    expect(aiCostMicros(usage('gpt-6.1-terra', 1000, 500))).toBe(3500);
    expect(aiCostMicros(usage('gpt-6-luna', 1000, 500))).toBe(350);
  });

  it('leaves the cost empty for a model without a known price', () => {
    expect(aiCostMicros(usage('some-new-model', 1000, 500))).toBeNull();
  });
});

describe('Create AI Post', () => {
  it('writes title, caption, hashtags and a picture prompt with the saved brand details', async () => {
    const seen: Seen[] = [];
    const used: AiUsage[] = [];
    const draft = await writeAiPost(
      answer(
        {
          output: [
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: '{"title":"Restaurant for sale","caption":"A premium restaurant in Dubai.","hashtags":"#Dubai #ForSale","imagePrompt":"Black and gold poster of a restaurant"}',
                },
              ],
            },
          ],
          usage: { input_tokens: 400, output_tokens: 120 },
        },
        seen,
      ),
      keyring,
      settings,
      'Premium black-and-gold advertisement for a restaurant for sale with our logo and WhatsApp numbers',
      {
        withLogo: true,
        onUsage: (u) => {
          used.push(u);
        },
      },
    );
    expect(draft).toMatchObject({
      title: 'Restaurant for sale',
      hashtags: '#Dubai #ForSale',
      imagePrompt: 'Black and gold poster of a restaurant',
    });
    const sent = JSON.stringify(JSON.parse(seen[0]?.init?.body as string));
    expect(sent).toContain('+971 50 000 0003');
    expect(sent).toContain('Acme Brokers');
    expect(sent).toContain('logo');
    // The key goes only in the Authorization header, never in the body.
    expect(sent).not.toContain(OPENAI_KEY);
    expect(used).toEqual([expect.objectContaining({ inputTokens: 400, outputTokens: 120 })]);
  });

  it('draws the picture with the logo as a reference image', async () => {
    const seen: Seen[] = [];
    const used: AiUsage[] = [];
    const bytes = await drawImage(
      answer(
        {
          data: [{ b64_json: Buffer.from('jpeg-bytes').toString('base64') }],
          usage: { input_tokens: 50, output_tokens: 1000 },
        },
        seen,
      ),
      keyring,
      settings,
      'A poster',
      '1024x1536',
      {
        references: [{ bytes: new Uint8Array([1, 2, 3]), mimeType: 'image/png', name: 'logo.png' }],
        onUsage: (u) => {
          used.push(u);
        },
      },
    );
    expect(Buffer.from(bytes).toString()).toBe('jpeg-bytes');
    expect(seen[0]?.url).toBe('https://api.openai.com/v1/images/edits');
    const form = seen[0]?.init?.body as FormData;
    expect(form.get('model')).toBe('gpt-image-2.6-sunburst');
    expect(form.getAll('image[]')).toHaveLength(1);
    expect(used[0]).toMatchObject({ kind: 'image', images: 1 });
  });
});
