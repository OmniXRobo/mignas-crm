import { z } from 'zod';

/**
 * WhatsApp message templates (ADR 0019). Templates are made and approved in Meta's WhatsApp
 * Manager; FlyDesk copies them (`GET /{waba_id}/message_templates`) and sends them, mostly to
 * reach a customer more than 24 hours after they last wrote.
 */

/** A template component as Meta returns it (only the parts FlyDesk reads). */
export interface TemplateComponent {
  type: string;
  format?: string;
  text?: string;
  buttons?: TemplateButton[];
}

export interface TemplateButton {
  type: string;
  text?: string;
  url?: string;
  phone_number?: string;
}

export type TemplateHeaderKind = 'text' | 'image' | 'video' | 'document' | 'location';

/** What staff fill in before sending, worked out from the template's components. */
export interface TemplateForm {
  header:
    | { kind: 'text'; text: string; params: string[] }
    | { kind: 'image' | 'video' | 'document' }
    | { kind: 'location' }
    | null;
  body: { text: string; params: string[] };
  footer: string | null;
  buttons: {
    index: number;
    type: string;
    text: string;
    /** The button's variable: the end of a URL, or a coupon code. */
    param: { name: string; kind: 'url' | 'coupon' } | null;
  }[];
  /** Why FlyDesk cannot send it (a carousel, a catalog button…), or null. */
  unsupported: string | null;
}

const PLACEHOLDER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

/** Variable names in order of first use: "first_name", or "1", "2" for numbered templates. */
export function placeholders(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(PLACEHOLDER)) {
    const name = m[1] ?? '';
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** Puts the values into a template text; anything not filled stays as {{name}}. */
export function fillPlaceholders(text: string, values: Record<string, string>): string {
  return text.replace(PLACEHOLDER, (whole, name: string) => {
    const v = values[name];
    return v === undefined || v === '' ? whole : v;
  });
}

const SUPPORTED_BUTTONS = new Set(['QUICK_REPLY', 'URL', 'PHONE_NUMBER', 'COPY_CODE']);

export function templateForm(components: readonly TemplateComponent[]): TemplateForm {
  const form: TemplateForm = {
    header: null,
    body: { text: '', params: [] },
    footer: null,
    buttons: [],
    unsupported: null,
  };
  for (const c of components) {
    const type = c.type.toUpperCase();
    if (type === 'HEADER') {
      const format = (c.format ?? 'TEXT').toUpperCase();
      if (format === 'TEXT') {
        const text = c.text ?? '';
        form.header = { kind: 'text', text, params: placeholders(text) };
      } else if (format === 'IMAGE' || format === 'VIDEO' || format === 'DOCUMENT') {
        form.header = { kind: format.toLowerCase() as 'image' | 'video' | 'document' };
      } else if (format === 'LOCATION') {
        form.header = { kind: 'location' };
      } else {
        form.unsupported = `a ${format.toLowerCase()} header`;
      }
    } else if (type === 'BODY') {
      const text = c.text ?? '';
      form.body = { text, params: placeholders(text) };
    } else if (type === 'FOOTER') {
      form.footer = c.text ?? null;
    } else if (type === 'BUTTONS') {
      for (const [index, b] of (c.buttons ?? []).entries()) {
        const bt = b.type.toUpperCase();
        if (!SUPPORTED_BUTTONS.has(bt)) form.unsupported ??= `a ${bt.toLowerCase()} button`;
        const urlParam = bt === 'URL' && b.url ? placeholders(b.url)[0] : undefined;
        form.buttons.push({
          index,
          type: bt,
          text: b.text ?? (bt === 'COPY_CODE' ? 'Copy code' : ''),
          param: urlParam
            ? { name: urlParam, kind: 'url' }
            : bt === 'COPY_CODE'
              ? { name: 'coupon_code', kind: 'coupon' }
              : null,
        });
      }
    } else {
      form.unsupported ??= `a ${type.toLowerCase()} part`;
    }
  }
  return form;
}

export const templateStatusSchema = z.enum([
  'APPROVED',
  'PENDING',
  'IN_REVIEW',
  'REJECTED',
  'PAUSED',
  'DISABLED',
  'OTHER',
]);
export type TemplateStatus = z.infer<typeof templateStatusSchema>;

export interface TemplateView {
  id: string;
  name: string;
  language: string;
  category: string;
  status: TemplateStatus;
  parameterFormat: 'named' | 'positional';
  components: TemplateComponent[];
  /** Meta's reason when rejected or paused. */
  reason: string | null;
  /** Can be sent from a chat now (approved, not an authentication code, no unsupported parts). */
  sendable: boolean;
  updatedAt: string;
}

export interface TemplateList {
  templates: TemplateView[];
  /** When FlyDesk last copied the list from Meta; null if never. */
  syncedAt: string | null;
  /** Why the last copy failed, if it did. */
  syncError: string | null;
}

const value = z.string().trim().min(1).max(1024);

/**
 * Sending a template (multipart: these fields as JSON in `data`, plus `file` for a photo, video
 * or document header).
 */
export const sendTemplateSchema = z.object({
  clientId: z.uuid(),
  templateId: z.uuid(),
  /** Values by variable name ("first_name", or "1", "2"…). */
  header: z.record(z.string(), value).default({}),
  body: z.record(z.string(), value).default({}),
  /** Button variables by button position ("0", "1"…). */
  buttons: z.record(z.string().regex(/^\d$/), value).default({}),
  location: z
    .object({
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
      name: z.string().trim().max(200).optional(),
      address: z.string().trim().max(500).optional(),
    })
    .optional(),
});
export type SendTemplateRequest = z.input<typeof sendTemplateSchema>;

/** The multipart field holding `sendTemplateSchema` as JSON. */
export const sendTemplateFieldsSchema = z.object({
  data: z
    .string()
    .max(64_000)
    .transform((s, ctx) => {
      try {
        return JSON.parse(s) as unknown;
      } catch {
        ctx.addIssue({ code: 'custom', message: 'data must be JSON' });
        return z.NEVER;
      }
    })
    .pipe(sendTemplateSchema),
});

// ───────────── Making templates in FlyDesk (ADR 0040) ─────────────

/** Variables as Meta writes them: `{{1}}` (positional) or `{{first_name}}` (named). */
const VARIABLE = /\{\{\s*([a-z0-9_]+)\s*\}\}/g;

/** The variable names in a text, in order of first appearance. */
export function templateVariables(text: string): string[] {
  const seen: string[] = [];
  for (const m of text.matchAll(VARIABLE)) {
    const v = m[1] ?? '';
    if (!seen.includes(v)) seen.push(v);
  }
  return seen;
}

const buttonText = z.string().trim().min(1).max(25);

export const templateButtonDraftSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('QUICK_REPLY'), text: buttonText }),
  z.object({
    type: z.literal('URL'),
    text: buttonText,
    url: z.url({ protocol: /^https$/ }).max(2000),
  }),
  z.object({
    type: z.literal('PHONE_NUMBER'),
    text: buttonText,
    phone: z
      .string()
      .trim()
      .regex(/^\+[1-9]\d{6,18}$/, 'Use the full number with country code, like +971501234567.'),
  }),
]);
export type TemplateButtonDraft = z.infer<typeof templateButtonDraftSchema>;

export const TEMPLATE_LANGUAGES = ['en', 'en_US', 'en_GB', 'ar', 'hi', 'ur', 'fr', 'ru'] as const;

/**
 * A new template to send to Meta for approval (multipart: these fields as JSON in `data`, plus
 * `file` for a photo, video or PDF header, which Meta shows the reviewer as the example).
 */
export const templateDraftSchema = z
  .object({
    channelAccountId: z.uuid(),
    name: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .regex(/^[a-z0-9_]+$/, 'Use lowercase letters, numbers and _ only.'),
    language: z.enum(TEMPLATE_LANGUAGES),
    category: z.enum(['MARKETING', 'UTILITY']),
    header: z
      .discriminatedUnion('kind', [
        z.object({ kind: z.literal('text'), text: z.string().trim().min(1).max(60) }),
        z.object({ kind: z.enum(['image', 'video', 'document']) }),
      ])
      .nullable()
      .default(null),
    body: z.string().trim().min(1).max(1024),
    /** Example values for the body's variables, by name ("1", "first_name"…). */
    examples: z.record(z.string(), z.string().trim().min(1).max(200)).default({}),
    footer: z.string().trim().max(60).optional(),
    buttons: z.array(templateButtonDraftSchema).max(10).default([]),
  })
  .superRefine((d, ctx) => {
    if (d.header?.kind === 'text' && templateVariables(d.header.text).length)
      ctx.addIssue({
        code: 'custom',
        path: ['header', 'text'],
        message: 'The header cannot have variables here. Put them in the message.',
      });
    const vars = templateVariables(d.body);
    const positional = vars.every((v) => /^\d+$/.test(v));
    if (vars.length && !positional && vars.some((v) => /^\d+$/.test(v)))
      ctx.addIssue({
        code: 'custom',
        path: ['body'],
        message: 'Use either numbers ({{1}}) or names ({{first_name}}) for variables, not both.',
      });
    if (positional && vars.some((v, i) => v !== String(i + 1)))
      ctx.addIssue({
        code: 'custom',
        path: ['body'],
        message: 'Number the variables in order: {{1}}, then {{2}}, and so on.',
      });
    for (const v of vars)
      if (!d.examples[v])
        ctx.addIssue({
          code: 'custom',
          path: ['examples', v],
          message: `Give an example for {{${v}}}. Meta's reviewers need one.`,
        });
    if (d.buttons.filter((b) => b.type === 'URL').length > 2)
      ctx.addIssue({ code: 'custom', path: ['buttons'], message: 'At most 2 website buttons.' });
    if (d.buttons.filter((b) => b.type === 'PHONE_NUMBER').length > 1)
      ctx.addIssue({ code: 'custom', path: ['buttons'], message: 'At most 1 call button.' });
  });
export type TemplateDraft = z.input<typeof templateDraftSchema>;

/** The multipart field holding `templateDraftSchema` as JSON. */
export const templateDraftFieldsSchema = z.object({
  data: z
    .string()
    .max(64_000)
    .transform((s, ctx) => {
      try {
        return JSON.parse(s) as unknown;
      } catch {
        ctx.addIssue({ code: 'custom', message: 'data must be JSON' });
        return z.NEVER;
      }
    })
    .pipe(templateDraftSchema),
});

/**
 * The components Meta expects when a template is created
 * (docs/integrations/meta-whatsapp.md, "Creating templates").
 */
export function draftComponents(
  d: z.output<typeof templateDraftSchema>,
  headerHandle: string | null,
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  if (d.header?.kind === 'text') out.push({ type: 'HEADER', format: 'TEXT', text: d.header.text });
  else if (d.header) {
    if (!headerHandle) throw new Error('A media header needs its uploaded example.');
    out.push({
      type: 'HEADER',
      format: d.header.kind.toUpperCase(),
      example: { header_handle: [headerHandle] },
    });
  }
  const vars = templateVariables(d.body);
  const named = vars.length > 0 && !/^\d+$/.test(vars[0] ?? '');
  out.push({
    type: 'BODY',
    text: d.body,
    ...(vars.length
      ? named
        ? {
            example: {
              body_text_named_params: vars.map((v) => ({
                param_name: v,
                example: d.examples[v] ?? '',
              })),
            },
          }
        : { example: { body_text: [vars.map((v) => d.examples[v] ?? '')] } }
      : {}),
  });
  if (d.footer) out.push({ type: 'FOOTER', text: d.footer });
  if (d.buttons.length)
    out.push({
      type: 'BUTTONS',
      buttons: d.buttons.map((b) =>
        b.type === 'QUICK_REPLY'
          ? { type: 'QUICK_REPLY', text: b.text }
          : b.type === 'URL'
            ? { type: 'URL', text: b.text, url: b.url }
            : { type: 'PHONE_NUMBER', text: b.text, phone_number: b.phone },
      ),
    });
  return out;
}

/** True when the body uses `{{first_name}}`-style variables (Meta's `parameter_format: named`). */
export function draftIsNamed(body: string): boolean {
  const vars = templateVariables(body);
  return vars.length > 0 && !/^\d+$/.test(vars[0] ?? '');
}
