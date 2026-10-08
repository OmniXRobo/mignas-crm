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

/** An interview reminder: the template plus which WhatsApp number sends it (ADR 0022). */
export const interviewReminderFieldsSchema = sendTemplateFieldsSchema.extend({
  channelAccountId: z.uuid(),
});

export interface InterviewReminderResult {
  conversationId: string;
  /** "failed" when WhatsApp refused it; the chat shows why. */
  status: string;
  error: string | null;
}
