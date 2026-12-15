import { decryptField, type Keyring, type PrismaClient } from '@flydesk/db';
import {
  isGeminiFreeTierModel,
  SOCIAL_AI_DEFAULTS,
  SOCIAL_PLATFORM_INFO,
  type SocialAiSettingsView,
  type SocialImageProvider,
  type SocialPlatform,
  type SocialTextProvider,
} from '@flydesk/shared';
import sharp from 'sharp';
import { z } from 'zod';
import { call, type Fetch, SocialApiError } from './http.js';
import { AI_KEY_CONTEXT, AI_SETTINGS_KEY } from './types.js';

/**
 * The AIProvider adapter for social posts (ADR 0047, 0050): a text model (Anthropic, OpenAI or
 * Google Gemini on its free tier) writes the image prompt and a caption per platform; when the
 * admin turns AI photos on, OpenAI's image model draws the picture, which is cut to each
 * platform's size. Each business uses its own API keys, saved encrypted in Settings > Social
 * media. A provider is only ever called when the admin chose it: there is no fallback.
 */

/** As stored in app_settings (key `social.ai`); keys are FieldCrypto ciphertext in base64. */
export interface StoredAiSettings {
  textProvider: SocialTextProvider;
  textModel: string;
  imageModel: string;
  imageProvider: SocialImageProvider;
  anthropicKeyEnc?: string | null;
  openaiKeyEnc?: string | null;
  geminiKeyEnc?: string | null;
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
  const stored = (row?.value ?? {}) as Partial<StoredAiSettings>;
  // Settings saved before ADR 0050 had no image choice: an OpenAI key meant AI photos.
  const imageProvider: SocialImageProvider =
    stored.imageProvider ?? (stored.openaiKeyEnc ? 'openai' : 'none');
  return { ...aiDefaults(), ...stored, imageProvider };
}

export function aiView(s: StoredAiSettings): SocialAiSettingsView {
  const hasAnthropicKey = Boolean(s.anthropicKeyEnc);
  const hasOpenaiKey = Boolean(s.openaiKeyEnc);
  const hasGeminiKey = Boolean(s.geminiKeyEnc);
  const textKey: Record<SocialTextProvider, boolean> = {
    anthropic: hasAnthropicKey,
    openai: hasOpenaiKey,
    gemini: hasGeminiKey,
  };
  return {
    textProvider: s.textProvider,
    textModel: s.textModel,
    imageModel: s.imageModel,
    imageProvider: s.imageProvider,
    hasAnthropicKey,
    hasOpenaiKey,
    hasGeminiKey,
    brandVoice: s.brandVoice,
    imageStyle: s.imageStyle,
    language: s.language,
    hashtags: s.hashtags,
    prepareHours: s.prepareHours,
    ready: {
      text:
        textKey[s.textProvider] &&
        (s.textProvider !== 'gemini' || isGeminiFreeTierModel(s.textModel)),
      image: s.imageProvider === 'openai' && hasOpenaiKey,
    },
  };
}

const PROVIDER_NAME: Record<SocialTextProvider, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  gemini: 'Gemini',
};

function key(keyring: Keyring, s: StoredAiSettings, provider: SocialTextProvider): string {
  const enc =
    provider === 'anthropic'
      ? s.anthropicKeyEnc
      : provider === 'openai'
        ? s.openaiKeyEnc
        : s.geminiKeyEnc;
  if (!enc)
    throw new SocialApiError(
      `No ${PROVIDER_NAME[provider]} API key is saved in Settings > Social media.`,
    );
  return decryptField(keyring, Buffer.from(enc, 'base64'), AI_KEY_CONTEXT(provider));
}

/**
 * Gemini's free quota is used up (HTTP 429 RESOURCE_EXHAUSTED). `daily` is true when the
 * requests-per-day limit was hit, which only resets at midnight Pacific time; otherwise it is a
 * per-minute limit and trying again shortly can work. The message is safe to show to staff.
 */
export class AiQuotaError extends SocialApiError {
  constructor(
    message: string,
    readonly daily: boolean,
  ) {
    super(message, 429);
  }
}

export const GEMINI_QUOTA_MESSAGE =
  "Gemini's free quota has run out for today (it resets at midnight Pacific time). Your draft is kept: write or edit the captions and send it for approval, or press Make again after the reset. Nothing was sent to a paid service.";
export const GEMINI_RATE_MESSAGE =
  "Gemini's free tier allows only a few requests a minute and that limit was reached. Your draft is kept: press Make again in a minute, or write the captions yourself and send it for approval. Nothing was sent to a paid service.";

/** Reads Google's 429 body: QuotaFailure violations name the limit (…PerDay… or …PerMinute…). */
export function geminiQuotaError(body: unknown): AiQuotaError {
  const details = (body as { error?: { details?: unknown } } | null)?.error?.details;
  const ids: string[] = [];
  if (Array.isArray(details))
    for (const d of details as Record<string, unknown>[]) {
      const violations = d.violations;
      if (Array.isArray(violations))
        for (const v of violations as Record<string, unknown>[])
          if (typeof v.quotaId === 'string') ids.push(v.quotaId);
    }
  // Without a named per-minute limit, treat it as the daily quota: retrying would not help.
  const daily = ids.length === 0 || ids.some((id) => /PerDay/i.test(id));
  return new AiQuotaError(daily ? GEMINI_QUOTA_MESSAGE : GEMINI_RATE_MESSAGE, daily);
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

interface GeminiAnswer {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  promptFeedback?: { blockReason?: string };
}

export async function writeDraft(
  fetcher: Fetch,
  keyring: Keyring,
  s: StoredAiSettings,
  brief: string,
  platforms: SocialPlatform[],
): Promise<DraftText> {
  const { system, user } = draftPrompt(s, brief, platforms);
  return parseDraft(await askText(fetcher, keyring, s, system, user), platforms);
}

/**
 * One request to the business's chosen text model (Anthropic Messages, OpenAI Responses or
 * Gemini generateContent, JSON mode), optionally with one JPEG photo for the model to look at.
 * Returns the model's text. Used for post drafts (ADR 0047) and group matching (ADR 0054).
 */
export async function askText(
  fetcher: Fetch,
  keyring: Keyring,
  s: StoredAiSettings,
  system: string,
  user: string,
  image: Uint8Array | null = null,
): Promise<string> {
  const photo = image ? Buffer.from(image).toString('base64') : null;
  if (s.textProvider === 'anthropic') {
    // Messages API (docs.anthropic.com): base64 image blocks before the text.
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
          messages: [
            {
              role: 'user',
              content: photo
                ? [
                    {
                      type: 'image',
                      source: { type: 'base64', media_type: 'image/jpeg', data: photo },
                    },
                    { type: 'text', text: user },
                  ]
                : user,
            },
          ],
        },
        timeoutMs: 120_000,
      },
    );
    return (r.data.content ?? []).map((c) => (c.type === 'text' ? (c.text ?? '') : '')).join('');
  }
  if (s.textProvider === 'gemini') {
    // generateContent (ai.google.dev/api/generate-content), JSON mode. Free-tier models only.
    if (!isGeminiFreeTierModel(s.textModel))
      throw new SocialApiError(
        `${s.textModel} is not a Gemini free-tier model. Choose one in Settings > Social media.`,
      );
    let r: { data: GeminiAnswer };
    try {
      r = await call<GeminiAnswer>(
        fetcher,
        'Gemini',
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(s.textModel)}:generateContent`,
        {
          headers: { 'x-goog-api-key': key(keyring, s, 'gemini') },
          json: {
            systemInstruction: { parts: [{ text: system }] },
            contents: [
              {
                role: 'user',
                parts: [
                  ...(photo ? [{ inlineData: { mimeType: 'image/jpeg', data: photo } }] : []),
                  { text: user },
                ],
              },
            ],
            generationConfig: { responseMimeType: 'application/json' },
          },
          timeoutMs: 120_000,
        },
      );
    } catch (e) {
      if (e instanceof SocialApiError && e.status === 429) throw geminiQuotaError(e.body);
      throw e;
    }
    const block = r.data.promptFeedback?.blockReason;
    if (block) throw new SocialApiError(`Gemini refused the brief (${block}). Reword it.`);
    return (r.data.candidates?.[0]?.content?.parts ?? [])
      .filter((p) => !p.thought)
      .map((p) => p.text ?? '')
      .join('');
  }
  // Responses API (platform.openai.com): input_text and input_image (data URL) parts.
  const r = await call<{
    output?: { type: string; content?: { type: string; text?: string }[] }[];
  }>(fetcher, 'OpenAI', 'https://api.openai.com/v1/responses', {
    headers: { Authorization: `Bearer ${key(keyring, s, 'openai')}` },
    json: {
      model: s.textModel,
      instructions: system,
      input: photo
        ? [
            {
              role: 'user',
              content: [
                { type: 'input_text', text: user },
                { type: 'input_image', image_url: `data:image/jpeg;base64,${photo}` },
              ],
            },
          ]
        : user,
    },
    timeoutMs: 120_000,
  });
  return (r.data.output ?? [])
    .filter((o) => o.type === 'message')
    .flatMap((o) => o.content ?? [])
    .map((c) => (c.type === 'output_text' ? (c.text ?? '') : ''))
    .join('');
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
  // AI photos cost money: only when the admin turned them on.
  if (s.imageProvider !== 'openai')
    throw new SocialApiError('AI photos are off in Settings > Social media. Upload a photo.');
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

/** Picture formats accepted when staff upload their own post photo. */
const OWN_PHOTO_FORMATS: ReadonlySet<string> = new Set(['jpeg', 'png', 'webp']);

/**
 * Checks that an uploaded file really is a JPEG, PNG or WebP picture (by its content, not its
 * name) and turns it upright, so the platform cuts that follow use the photo as people see it.
 */
export async function readOwnPhoto(src: Uint8Array): Promise<Uint8Array> {
  let format: string | undefined;
  try {
    format = (await sharp(src).metadata()).format;
  } catch {
    throw new SocialApiError('This file is not a picture. Choose a JPEG, PNG or WebP photo.');
  }
  if (!format || !OWN_PHOTO_FORMATS.has(format))
    throw new SocialApiError('Choose a JPEG, PNG or WebP photo.');
  return new Uint8Array(await sharp(src).rotate().toBuffer());
}

/**
 * A photo uploaded to the content library (ADR 0057): a JPEG, PNG or WebP, turned upright and
 * saved as a JPEG, the one photo format every publishing platform takes (Instagram's content
 * publishing API accepts JPEG only). Transparent parts become white. Throws SocialApiError with a
 * message for the person when the file is not such a photo.
 */
export async function libraryPhoto(
  src: Uint8Array,
): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  let format: string | undefined;
  try {
    format = (await sharp(src).metadata()).format;
  } catch {
    throw new SocialApiError('This file is not a picture. Choose a JPEG, PNG or WebP photo.');
  }
  if (!format || !OWN_PHOTO_FORMATS.has(format))
    throw new SocialApiError('Choose a JPEG, PNG or WebP photo.');
  let out;
  try {
    out = await sharp(src)
      .rotate()
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 90, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw new SocialApiError(
      'This photo could not be read. It may be damaged: save it again and retry.',
    );
  }
  return { bytes: new Uint8Array(out.data), width: out.info.width, height: out.info.height };
}

/** A library post written by the AI (ADR 0056): one caption for every platform, plus hashtags. */
export interface LibraryDraft {
  title: string;
  caption: string;
  hashtags: string;
}

const libraryDraftSchema = z.object({
  title: z.string().min(1),
  caption: z.string().min(1),
  hashtags: z.union([z.string(), z.array(z.string())]).default(''),
});

export function libraryPrompt(
  s: StoredAiSettings,
  brief: string,
  current: { caption: string; hashtags: string } | null,
): { system: string; user: string } {
  const system = [
    'You write social media posts for a business. Answer with JSON only, no other text.',
    s.brandVoice ? `About the business and its voice:\n${s.brandVoice}` : '',
    'Never invent prices, figures, awards, client names or guarantees that are not in the brief.',
  ]
    .filter(Boolean)
    .join('\n\n');
  const user = [
    `Brief for the post:\n${brief}`,
    current?.caption
      ? `Improve this draft, keeping its facts:\n${current.caption}${current.hashtags ? `\n${current.hashtags}` : ''}`
      : '',
    `Write in ${LANGUAGE[s.language]}.`,
    'Write one caption that works on Facebook, Instagram and LinkedIn: at most 1,800 characters, a clear first line, short paragraphs and a call to action. Put no hashtags inside the caption.',
    `Then 5 to 12 relevant hashtags${s.hashtags ? `, using some of these where they fit: ${s.hashtags}` : ''}.`,
    'And a short internal title for the content library (at most 80 characters).',
    'Answer exactly as: {"title": "...", "caption": "...", "hashtags": "#one #two"}',
  ]
    .filter(Boolean)
    .join('\n\n');
  return { system, user };
}

export function parseLibraryDraft(text: string): LibraryDraft {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new SocialApiError('The AI did not answer with a post.');
  let json: unknown;
  try {
    json = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new SocialApiError('The AI answer could not be read.');
  }
  const d = libraryDraftSchema.safeParse(json);
  if (!d.success) throw new SocialApiError('The AI answer is missing the caption.');
  const tags = (Array.isArray(d.data.hashtags) ? d.data.hashtags : d.data.hashtags.split(/[\s,]+/))
    .map((h) => h.trim().replace(/^#*/, ''))
    .filter(Boolean)
    .map((h) => `#${h.replace(/\s+/g, '')}`);
  return {
    title: d.data.title.trim().slice(0, 200),
    caption: d.data.caption.trim().slice(0, 5000),
    hashtags: [...new Set(tags)].join(' ').slice(0, 1000),
  };
}

export async function writeLibraryPost(
  fetcher: Fetch,
  keyring: Keyring,
  s: StoredAiSettings,
  brief: string,
  current: { caption: string; hashtags: string } | null = null,
): Promise<LibraryDraft> {
  const { system, user } = libraryPrompt(s, brief, current);
  return parseLibraryDraft(await askText(fetcher, keyring, s, system, user));
}
