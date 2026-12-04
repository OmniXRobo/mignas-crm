import { decryptField, type Keyring, type PrismaClient } from '@flydesk/db';
import {
  SOCIAL_AI_DEFAULTS,
  SOCIAL_PLATFORM_INFO,
  type SocialAiSettingsView,
  type SocialPlatform,
} from '@flydesk/shared';
import sharp from 'sharp';
import { z } from 'zod';
import { call, type Fetch, SocialApiError } from './http.js';
import { AI_KEY_CONTEXT, AI_SETTINGS_KEY } from './types.js';

/**
 * The AIProvider adapter for social posts (ADR 0047): a text model writes the image prompt and a
 * caption per platform; OpenAI's image model draws the picture, which is cut to each platform's
 * size. Each business uses its own API keys, saved encrypted in Settings > Social media.
 */

/** As stored in app_settings (key `social.ai`); keys are FieldCrypto ciphertext in base64. */
export interface StoredAiSettings {
  textProvider: 'anthropic' | 'openai';
  textModel: string;
  imageModel: string;
  anthropicKeyEnc?: string | null;
  openaiKeyEnc?: string | null;
  brandVoice: string;
  imageStyle: string;
  language: 'en' | 'ar' | 'both';
  hashtags: string;
  prepareHours: number;
}

export function aiDefaults(): StoredAiSettings {
  return { ...SOCIAL_AI_DEFAULTS };
}

export async function loadAiSettings(
  prisma: PrismaClient,
  organizationId: string,
): Promise<StoredAiSettings> {
  const row = await prisma.appSetting.findUnique({
    where: { organizationId_key: { organizationId, key: AI_SETTINGS_KEY } },
  });
  return { ...aiDefaults(), ...((row?.value ?? {}) as Partial<StoredAiSettings>) };
}

export function aiView(s: StoredAiSettings): SocialAiSettingsView {
  const hasAnthropicKey = Boolean(s.anthropicKeyEnc);
  const hasOpenaiKey = Boolean(s.openaiKeyEnc);
  return {
    textProvider: s.textProvider,
    textModel: s.textModel,
    imageModel: s.imageModel,
    hasAnthropicKey,
    hasOpenaiKey,
    brandVoice: s.brandVoice,
    imageStyle: s.imageStyle,
    language: s.language,
    hashtags: s.hashtags,
    prepareHours: s.prepareHours,
    ready: {
      text: s.textProvider === 'anthropic' ? hasAnthropicKey : hasOpenaiKey,
      image: hasOpenaiKey,
    },
  };
}

function key(keyring: Keyring, s: StoredAiSettings, provider: 'anthropic' | 'openai'): string {
  const enc = provider === 'anthropic' ? s.anthropicKeyEnc : s.openaiKeyEnc;
  if (!enc)
    throw new SocialApiError(
      `No ${provider === 'anthropic' ? 'Anthropic' : 'OpenAI'} API key is saved in Settings > Social media.`,
    );
  return decryptField(keyring, Buffer.from(enc, 'base64'), AI_KEY_CONTEXT(provider));
}

const LANGUAGE: Record<StoredAiSettings['language'], string> = {
  en: 'English',
  ar: 'Arabic (Modern Standard, suited to the UAE)',
  both: 'English first, then the same text in Arabic below it',
};

export interface DraftText {
  imagePrompt: string;
  captions: Partial<Record<SocialPlatform, string>>;
}

const draftSchema = z.object({
  imagePrompt: z.string().min(1),
  captions: z.record(z.string(), z.string()),
});

export function draftPrompt(
  s: StoredAiSettings,
  brief: string,
  platforms: SocialPlatform[],
): { system: string; user: string } {
  const lines = platforms.map((p) => {
    const info = SOCIAL_PLATFORM_INFO[p];
    return `- "${p}" (${info.label}): at most ${String(info.captionMax)} characters including hashtags.`;
  });
  const system = [
    'You write social media posts for a business. Answer with JSON only, no other text.',
    s.brandVoice ? `About the business and its voice:\n${s.brandVoice}` : '',
    'Never invent prices, figures, awards, client names or guarantees that are not in the brief.',
  ]
    .filter(Boolean)
    .join('\n\n');
  const user = [
    `Brief for the post:\n${brief}`,
    `Write the captions in ${LANGUAGE[s.language]}.`,
    s.hashtags ? `Use some of these hashtags where they fit: ${s.hashtags}` : '',
    `Write one caption per platform, in the style that works on each:\n${lines.join('\n')}`,
    `Also write "imagePrompt": an English description of one photo-style image for the post (no text, logos or watermarks in the image)${s.imageStyle ? `, in this style: ${s.imageStyle}` : ''}.`,
    `Answer exactly as: {"imagePrompt": "...", "captions": {${platforms.map((p) => `"${p}": "..."`).join(', ')}}}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  return { system, user };
}

/** Reads the model's JSON answer, tolerating a code fence around it. */
export function parseDraft(text: string, platforms: SocialPlatform[]): DraftText {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new SocialApiError('The AI did not answer with a draft.');
  let json: unknown;
  try {
    json = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new SocialApiError('The AI answer could not be read.');
  }
  const d = draftSchema.safeParse(json);
  if (!d.success) throw new SocialApiError('The AI answer is missing the captions.');
  const captions: Partial<Record<SocialPlatform, string>> = {};
  for (const p of platforms) {
    const c = d.data.captions[p];
    if (c) captions[p] = c.slice(0, SOCIAL_PLATFORM_INFO[p].captionMax);
  }
  return { imagePrompt: d.data.imagePrompt, captions };
}

export async function writeDraft(
  fetcher: Fetch,
  keyring: Keyring,
  s: StoredAiSettings,
  brief: string,
  platforms: SocialPlatform[],
): Promise<DraftText> {
  const { system, user } = draftPrompt(s, brief, platforms);
  let text: string;
  if (s.textProvider === 'anthropic') {
    // Messages API (docs.anthropic.com).
    const r = await call<{ content?: { type: string; text?: string }[] }>(
      fetcher,
      'Anthropic',
      'https://api.anthropic.com/v1/messages',
      {
        headers: {
          'x-api-key': key(keyring, s, 'anthropic'),
          'anthropic-version': '2023-06-01',
        },
        json: {
          model: s.textModel,
          max_tokens: 4000,
          system,
          messages: [{ role: 'user', content: user }],
        },
        timeoutMs: 120_000,
      },
    );
    text = (r.data.content ?? []).map((c) => (c.type === 'text' ? (c.text ?? '') : '')).join('');
  } else {
    // Responses API (platform.openai.com).
    const r = await call<{
      output?: { type: string; content?: { type: string; text?: string }[] }[];
    }>(fetcher, 'OpenAI', 'https://api.openai.com/v1/responses', {
      headers: { Authorization: `Bearer ${key(keyring, s, 'openai')}` },
      json: { model: s.textModel, instructions: system, input: user },
      timeoutMs: 120_000,
    });
    text = (r.data.output ?? [])
      .filter((o) => o.type === 'message')
      .flatMap((o) => o.content ?? [])
      .map((c) => (c.type === 'output_text' ? (c.text ?? '') : ''))
      .join('');
  }
  return parseDraft(text, platforms);
}

/**
 * The size to ask the image model for: the gpt-image-2 family takes any size in steps of 16
 * (aspect 1:3 to 3:1); older models only 1024², 1536×1024 or 1024×1536.
 */
export function generationSize(model: string, width: number, height: number): string {
  if (/^gpt-image-2/.test(model)) {
    const scale = Math.min(1, 2560 / Math.max(width, height));
    const r16 = (n: number) => Math.max(16, Math.round((n * scale) / 16) * 16);
    return `${String(r16(width))}x${String(r16(height))}`;
  }
  const ratio = width / height;
  if (ratio > 1.15) return '1536x1024';
  if (ratio < 0.87) return '1024x1536';
  return '1024x1024';
}

/** Images API: POST /v1/images/generations, base64 JPEG back. */
export async function drawImage(
  fetcher: Fetch,
  keyring: Keyring,
  s: StoredAiSettings,
  prompt: string,
  size: string,
): Promise<Uint8Array> {
  const r = await call<{ data?: { b64_json?: string }[] }>(
    fetcher,
    'OpenAI',
    'https://api.openai.com/v1/images/generations',
    {
      headers: { Authorization: `Bearer ${key(keyring, s, 'openai')}` },
      json: { model: s.imageModel, prompt, size, n: 1, output_format: 'jpeg' },
      timeoutMs: 240_000,
    },
  );
  const b64 = r.data.data?.[0]?.b64_json;
  if (!b64) throw new SocialApiError('OpenAI returned no image.');
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

/** Cuts an image to exactly width × height (centre crop) as a JPEG, which every platform takes. */
export async function cutImage(
  src: Uint8Array,
  width: number,
  height: number,
): Promise<Uint8Array> {
  const out = await sharp(src)
    .resize(width, height, { fit: 'cover', position: 'attention' })
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer();
  return new Uint8Array(out);
}
