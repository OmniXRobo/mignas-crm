import { decryptField, type Keyring, type PrismaClient } from '@flydesk/db';
import {
  isGeminiFreeTierModel,
  SOCIAL_AI_BRAND_DEFAULTS,
  SOCIAL_AI_DEFAULTS,
  type SocialAiBrand,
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

/** What one AI call used (ADR 0061), reported by the provider in its answer. */
export interface AiUsage {
  provider: 'anthropic' | 'openai' | 'gemini';
  model: string;
  kind: 'text' | 'image';
  inputTokens: number;
  outputTokens: number;
  images: number;
}
export type AiUsageSink = (u: AiUsage) => void;

/**
 * List prices in US dollars per million tokens, for the cost estimate on AI settings (ADR 0061).
 * OpenAI: developers.openai.com/api/docs/pricing, checked 2026-12-15 (Standard tier). Models not
 * listed show their tokens without a cost; the provider's own billing page is the real bill.
 */
export const AI_PRICES: Record<string, { input: number; output: number }> = {
  'gpt-6.3-astra': { input: 8, output: 40 },
  'gpt-6.2-sol': { input: 2, output: 10 },
  'gpt-6.1-terra': { input: 1, output: 5 },
  'gpt-6-luna': { input: 0.1, output: 0.5 },
  // Image models: text input and image output tokens.
  'gpt-image-2.6-sunburst': { input: 5, output: 30 },
  'gpt-image-2.6-flare': { input: 5, output: 30 },
};

/** Estimated cost in millionths of a dollar, or null when the model's price is not known. */
export function aiCostMicros(u: AiUsage): number | null {
  const p = AI_PRICES[u.model];
  if (!p) return null;
  return Math.round(u.inputTokens * p.input + u.outputTokens * p.output);
}

/** Saves one AI call's usage; never fails the caller (usage is informational). */
export async function recordAiUsage(
  prisma: PrismaClient,
  organizationId: string,
  purpose: string,
  u: AiUsage,
  opts: { createdBy?: string | null; ok?: boolean } = {},
): Promise<void> {
  try {
    await prisma.socialAiUsage.create({
      data: {
        organizationId,
        provider: u.provider,
        model: u.model,
        kind: u.kind,
        purpose,
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        images: u.images,
        costMicros: aiCostMicros(u),
        ok: opts.ok ?? true,
        createdBy: opts.createdBy ?? null,
      },
    });
  } catch {
    // Usage is a report; a failed write must not break the post.
  }
}

/** A sink that saves each call's usage for one organisation and purpose. */
export function usageRecorder(
  prisma: PrismaClient,
  organizationId: string,
  purpose: string,
  createdBy: string | null = null,
): AiUsageSink {
  return (u) => {
    void recordAiUsage(prisma, organizationId, purpose, u, { createdBy });
  };
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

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
  /** Company details the AI reuses (ADR 0061). */
  brand?: SocialAiBrand;
  /** Storage key of the logo AI pictures use (ADR 0061). */
  logoKey?: string | null;
}

export function aiDefaults(): StoredAiSettings {
  return { ...SOCIAL_AI_DEFAULTS, brand: { ...SOCIAL_AI_BRAND_DEFAULTS }, logoKey: null };
}

/** The company details as lines the AI may use, or '' when none are saved. */
export function brandFacts(s: StoredAiSettings): string {
  const b = s.brand ?? SOCIAL_AI_BRAND_DEFAULTS;
  return [
    b.companyName ? `Company name: ${b.companyName}` : '',
    b.website ? `Website: ${b.website}` : '',
    b.whatsappNumbers.length ? `WhatsApp numbers: ${b.whatsappNumbers.join(', ')}` : '',
    b.contactLine ? `Other contact details: ${b.contactLine}` : '',
  ]
    .filter(Boolean)
    .join('\n');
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
  return {
    ...aiDefaults(),
    ...stored,
    brand: { ...SOCIAL_AI_BRAND_DEFAULTS, ...(stored.brand ?? {}) },
    imageProvider,
  };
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
    brand: { ...SOCIAL_AI_BRAND_DEFAULTS, ...(s.brand ?? {}) },
    hasLogo: Boolean(s.logoKey),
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
    brandFacts(s)
      ? `The business's own details (use them exactly when the brief asks for contacts, the website or WhatsApp numbers):\n${brandFacts(s)}`
      : '',
    'Never invent prices, figures, awards, client names, phone numbers or guarantees that are not in the brief or the details above.',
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
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}

export async function writeDraft(
  fetcher: Fetch,
  keyring: Keyring,
  s: StoredAiSettings,
  brief: string,
  platforms: SocialPlatform[],
  onUsage?: AiUsageSink,
): Promise<DraftText> {
  const { system, user } = draftPrompt(s, brief, platforms);
  return parseDraft(await askText(fetcher, keyring, s, system, user, null, onUsage), platforms);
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
  onUsage?: AiUsageSink,
): Promise<string> {
  const photo = image ? Buffer.from(image).toString('base64') : null;
  const report = (provider: AiUsage['provider'], inputTokens: number, outputTokens: number) =>
    onUsage?.({
      provider,
      model: s.textModel,
      kind: 'text',
      inputTokens,
      outputTokens,
      images: 0,
    });
  if (s.textProvider === 'anthropic') {
    // Messages API (docs.anthropic.com): base64 image blocks before the text.
    const r = await call<{
      content?: { type: string; text?: string }[];
      usage?: { input_tokens?: number; output_tokens?: number };
    }>(fetcher, 'Anthropic', 'https://api.anthropic.com/v1/messages', {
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
    });
    report('anthropic', num(r.data.usage?.input_tokens), num(r.data.usage?.output_tokens));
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
    report(
      'gemini',
      num(r.data.usageMetadata?.promptTokenCount),
      num(r.data.usageMetadata?.candidatesTokenCount),
    );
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
    usage?: { input_tokens?: number; output_tokens?: number };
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
  report('openai', num(r.data.usage?.input_tokens), num(r.data.usage?.output_tokens));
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
  opts: {
    onUsage?: AiUsageSink;
    /**
     * Pictures the image must use (the business's logo, ADR 0061): sent to the Images API edit
     * endpoint (`image[]`), which draws a new picture with them in it.
     */
    references?: { bytes: Uint8Array; name: string; mimeType: string }[];
  } = {},
): Promise<Uint8Array> {
  // AI photos cost money: only when the admin turned them on.
  if (s.imageProvider !== 'openai')
    throw new SocialApiError('AI photos are off in AI settings. Upload a photo instead.');
  const auth = { Authorization: `Bearer ${key(keyring, s, 'openai')}` };
  type ImageAnswer = {
    data?: { b64_json?: string }[];
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  let r: { data: ImageAnswer };
  if (opts.references?.length) {
    const form = new FormData();
    form.set('model', s.imageModel);
    form.set('prompt', prompt);
    form.set('size', size);
    form.set('n', '1');
    form.set('output_format', 'jpeg');
    for (const ref of opts.references)
      form.append('image[]', new Blob([ref.bytes], { type: ref.mimeType }), ref.name);
    r = await call<ImageAnswer>(fetcher, 'OpenAI', 'https://api.openai.com/v1/images/edits', {
      headers: auth,
      body: form,
      timeoutMs: 240_000,
    });
  } else {
    r = await call<ImageAnswer>(fetcher, 'OpenAI', 'https://api.openai.com/v1/images/generations', {
      headers: auth,
      json: { model: s.imageModel, prompt, size, n: 1, output_format: 'jpeg' },
      timeoutMs: 240_000,
    });
  }
  opts.onUsage?.({
    provider: 'openai',
    model: s.imageModel,
    kind: 'image',
    inputTokens: num(r.data.usage?.input_tokens),
    outputTokens: num(r.data.usage?.output_tokens),
    images: 1,
  });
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
  const meta = await sharp(src).metadata();
  const w = meta.autoOrient.width;
  const h = meta.autoOrient.height;
  // Nearly the same shape: fill the frame, losing at most a thin edge (ADR 0062).
  if (!w || !h || Math.abs(w / h - width / height) / (width / height) <= SAFE_CROP) {
    const out = await sharp(src)
      .rotate()
      .resize(width, height, { fit: 'cover', position: 'attention' })
      .jpeg({ quality: 90, mozjpeg: true })
      .toBuffer();
    return new Uint8Array(out);
  }
  // A different shape: the whole photo, never stretched or cut, so text, logos and phone
  // numbers stay in, on a softened copy of itself filling the rest of the frame (ADR 0062).
  const background = await sharp(src)
    .rotate()
    .resize(Math.max(1, Math.round(width / 8)), Math.max(1, Math.round(height / 8)), {
      fit: 'cover',
    })
    .blur(6)
    .modulate({ brightness: 0.85 })
    .resize(width, height, { fit: 'fill' })
    .toBuffer();
  const photo = await sharp(src)
    .rotate()
    .resize(width, height, { fit: 'inside', withoutEnlargement: false })
    .toBuffer();
  const out = await sharp(background)
    .composite([{ input: photo, gravity: 'centre' }])
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer();
  return new Uint8Array(out);
}

/** How far a photo's shape may differ from the frame before it is fitted instead of cut (6%). */
const SAFE_CROP = 0.06;

/**
 * Decodes a photo as phones, browsers and image tools do (ADR 0074). The image library stops at
 * every warning by default, which refused valid photos with harmless oddities (Samsung's extra
 * bytes, unusual colour profiles, metadata a tool wrote badly). A file that is cut off or cannot
 * be decoded is still refused.
 */
const lenient = (src: Uint8Array) => sharp(src, { failOn: 'truncated' });

const DAMAGED_PHOTO =
  'This photo is damaged or was not completely saved. Open it, save it again and retry.';

/** Picture formats accepted when staff upload their own post photo. */
const OWN_PHOTO_FORMATS: ReadonlySet<string> = new Set(['jpeg', 'png', 'webp']);

/**
 * Checks that an uploaded file really is a JPEG, PNG or WebP picture (by its content, not its
 * name) and turns it upright, so the platform cuts that follow use the photo as people see it.
 */
export async function readOwnPhoto(src: Uint8Array): Promise<Uint8Array> {
  let format: string | undefined;
  try {
    format = (await lenient(src).metadata()).format;
  } catch {
    throw new SocialApiError('This file is not a picture. Choose a JPEG, PNG or WebP photo.');
  }
  if (!format || !OWN_PHOTO_FORMATS.has(format))
    throw new SocialApiError('Choose a JPEG, PNG or WebP photo.');
  try {
    return new Uint8Array(await lenient(src).rotate().toBuffer());
  } catch {
    throw new SocialApiError(DAMAGED_PHOTO);
  }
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
  let meta: { format?: string; compression?: string };
  try {
    meta = await lenient(src).metadata();
  } catch {
    throw new SocialApiError(
      'This file is not a picture the CRM can read. Choose a JPEG, PNG or WebP photo.',
    );
  }
  const avif = meta.format === 'heif' && meta.compression === 'av1';
  if (!meta.format || !(OWN_PHOTO_FORMATS.has(meta.format) || avif))
    throw new SocialApiError(
      `This is a ${(meta.format ?? 'different').toUpperCase()} file. Choose a JPEG, PNG or WebP photo.`,
    );
  let out;
  try {
    out = await lenient(src)
      .rotate()
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 90, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw new SocialApiError(DAMAGED_PHOTO);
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
    brandFacts(s)
      ? `The business's own details (use them exactly when the brief asks for contacts, the website or WhatsApp numbers):\n${brandFacts(s)}`
      : '',
    'Never invent prices, figures, awards, client names, phone numbers or guarantees that are not in the brief or the details above.',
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
  onUsage?: AiUsageSink,
): Promise<LibraryDraft> {
  const { system, user } = libraryPrompt(s, brief, current);
  return parseLibraryDraft(await askText(fetcher, keyring, s, system, user, null, onUsage));
}

/** An AI post (ADR 0061): the library draft plus the prompt for its advertising picture. */
export interface AiPostDraft extends LibraryDraft {
  imagePrompt: string;
}

/**
 * Writes a whole post from one instruction ("a black-and-gold advert for a restaurant for sale in
 * the UAE with our logo and three WhatsApp numbers"): title, caption, hashtags and a prompt for
 * the picture, using the saved company details, never invented ones.
 */
export async function writeAiPost(
  fetcher: Fetch,
  keyring: Keyring,
  s: StoredAiSettings,
  instruction: string,
  opts: { withLogo: boolean; onUsage?: AiUsageSink } = { withLogo: false },
): Promise<AiPostDraft> {
  const { system, user } = libraryPrompt(s, instruction, null);
  const ask = [
    user.replace(
      'Answer exactly as: {"title": "...", "caption": "...", "hashtags": "#one #two"}',
      '',
    ),
    `Also write "imagePrompt": a prompt for an image model to draw the advertising picture for this post${s.imageStyle ? ` in this style: ${s.imageStyle}` : ''}. Describe the scene, colours and layout. Any words in the picture must be short and spelled exactly; use only contact details given above.${opts.withLogo ? ' The business logo is supplied as a reference picture: place it clearly, unchanged, in a corner.' : ''}`,
    'Answer exactly as: {"title": "...", "caption": "...", "hashtags": "#one #two", "imagePrompt": "..."}',
  ].join('\n\n');
  const text = await askText(fetcher, keyring, s, system, ask, null, opts.onUsage);
  const draft = parseLibraryDraft(text);
  let imagePrompt = '';
  try {
    const j = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as {
      imagePrompt?: unknown;
    };
    if (typeof j.imagePrompt === 'string') imagePrompt = j.imagePrompt.trim().slice(0, 3000);
  } catch {
    // parseLibraryDraft already read the same JSON; a missing prompt falls back below.
  }
  if (!imagePrompt)
    imagePrompt = `An advertising picture for: ${instruction}${s.imageStyle ? `. Style: ${s.imageStyle}` : ''}`;
  return { ...draft, imagePrompt };
}

/**
 * The business's logo for AI pictures (ADR 0061): a JPEG, PNG or WebP, kept as a PNG (so a clear
 * background stays clear) at most 1024 pixels on its longest side.
 */
export async function logoPng(src: Uint8Array): Promise<Uint8Array> {
  let format: string | undefined;
  try {
    format = (await sharp(src).metadata()).format;
  } catch {
    throw new SocialApiError('This file is not a picture. Choose a PNG, JPEG or WebP logo.');
  }
  if (!format || !OWN_PHOTO_FORMATS.has(format))
    throw new SocialApiError('Choose a PNG, JPEG or WebP logo.');
  const out = await sharp(src)
    .rotate()
    .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer();
  return new Uint8Array(out);
}
