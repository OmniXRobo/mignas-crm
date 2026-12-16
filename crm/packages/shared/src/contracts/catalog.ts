import { z } from 'zod';

/** A WhatsApp number's product catalogue (ADR 0042). */

export const catalogLinkSchema = z.object({
  /** The catalogue ID from Commerce Manager; null unlinks it from the CRM. */
  catalogId: z
    .string()
    .trim()
    .regex(/^\d{5,30}$/, 'Use the catalogue ID from Commerce Manager, digits only.')
    .nullable(),
  /** Shows the shop button and catalogue on the business profile in WhatsApp. */
  showCatalog: z.boolean(),
  /** Lets customers put products in a cart and send it as an order. */
  cart: z.boolean(),
});
export type CatalogLinkInput = z.infer<typeof catalogLinkSchema>;

export interface CatalogProduct {
  retailerId: string;
  name: string;
  /** As Meta formats it, e.g. "AED 1,500.00". */
  price: string | null;
  imageUrl: string | null;
  available: boolean;
}

/** A product with what the editor needs (ADR 0063). */
export interface CatalogItem extends CatalogProduct {
  /** Meta's product item id, used to change or remove it. */
  id: string;
  description: string | null;
  /** Meta's availability value, e.g. "in stock", "out of stock". */
  availability: string;
  currency: string | null;
  url: string | null;
  brand: string | null;
}

export interface CatalogManageView {
  channelAccountId: string;
  catalogId: string | null;
  items: CatalogItem[];
  /** Why the catalogue could not be read from Meta. */
  problem: string | null;
  /** Can link or create a catalogue for the number (`integration.manage`). */
  canLink: boolean;
}

/** Meta's availability values that a person picks from (Catalog API, ProductItem). */
export const PRODUCT_AVAILABILITY = [
  'in stock',
  'out of stock',
  'preorder',
  'available for order',
  'discontinued',
] as const;
export type ProductAvailability = (typeof PRODUCT_AVAILABILITY)[number];

/**
 * "1500", "1,500.50" or "1500.5" as minor units (cents): Meta's Catalog API takes the price as an
 * integer with two digits for cents ("599" is 5.99). Null when it is not a price.
 */
export function priceToMinor(text: string): number | null {
  const s = text.trim().replace(/,/g, '');
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(s)) return null;
  const [whole = '0', frac = ''] = s.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

/** The number in Meta's formatted price ("AED 1,500.00", "1.500,00 AED" is not expected). */
export function priceFromMeta(price: string | null): string {
  const m = /\d[\d,]*(?:\.\d+)?/.exec(price ?? '');
  return m ? m[0].replace(/,/g, '') : '';
}

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

/**
 * A product as staff type it (multipart fields, so everything arrives as text). The photo comes
 * as a file, or as a public link to an existing photo.
 */
export const catalogProductSchema = z.object({
  /** The product's own code (Meta: retailer_id), unique in the catalogue. */
  retailerId: z
    .string()
    .trim()
    .min(1, 'Give the product a code.')
    .max(100)
    .regex(/^[A-Za-z0-9._-]+$/, 'Use letters, digits, dots, dashes or underscores.'),
  name: z.string().trim().min(1, 'Give the product a name.').max(150),
  description: optionalText(5000),
  price: z
    .string()
    .trim()
    .refine((v) => priceToMinor(v) !== null, 'Write the price as a number, e.g. 1500 or 1500.50.'),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, 'Use a 3-letter currency code, e.g. AED.'),
  availability: z.enum(PRODUCT_AVAILABILITY).default('in stock'),
  url: z
    .union([z.literal(''), z.url({ protocol: /^https?$/ })])
    .optional()
    .transform((v) => (v ? v : undefined)),
  brand: optionalText(100),
  imageUrl: z
    .union([z.literal(''), z.url({ protocol: /^https$/ })])
    .optional()
    .transform((v) => (v ? v : undefined)),
});
export type CatalogProductInput = z.input<typeof catalogProductSchema>;

/** A new catalogue in the business's Commerce Manager, linked to the number. */
export const createCatalogSchema = z.object({
  name: z.string().trim().min(1, 'Give the catalogue a name.').max(100),
});
export type CreateCatalogInput = z.infer<typeof createCatalogSchema>;

export interface CatalogView {
  channelAccountId: string;
  catalogId: string | null;
  /** From Meta's commerce settings; null when they could not be read. */
  showCatalog: boolean | null;
  cart: boolean | null;
  products: CatalogProduct[];
  /** Why the products or settings could not be read from Meta. */
  problem: string | null;
  canEdit: boolean;
}

const text = (max: number) => z.string().trim().min(1).max(max);

export const sendProductsSchema = z
  .object({
    clientId: z.uuid(),
    replyToMessageId: z.uuid().optional(),
    /** `products`: the ones picked (1 to 30); `catalog`: the whole catalogue. */
    mode: z.enum(['products', 'catalog']),
    retailerIds: z.array(z.string().min(1).max(100)).max(30).default([]),
    /** Needed when sending several products. */
    header: text(60).optional(),
    /** Needed for the whole catalogue and for several products. */
    body: text(1024).optional(),
    footer: text(60).optional(),
  })
  .superRefine((v, ctx) => {
    const ids = new Set(v.retailerIds);
    if (ids.size !== v.retailerIds.length)
      ctx.addIssue({ code: 'custom', path: ['retailerIds'], message: 'Pick each product once.' });
    if (v.mode === 'catalog') {
      if (!v.body)
        ctx.addIssue({ code: 'custom', path: ['body'], message: 'Write a message to go with it.' });
      if (v.retailerIds.length > 1)
        ctx.addIssue({
          code: 'custom',
          path: ['retailerIds'],
          message: 'Choose one product for the picture, or none.',
        });
      return;
    }
    if (!v.retailerIds.length)
      ctx.addIssue({
        code: 'custom',
        path: ['retailerIds'],
        message: 'Pick at least one product.',
      });
    if (v.retailerIds.length > 1) {
      if (!v.header)
        ctx.addIssue({ code: 'custom', path: ['header'], message: 'Give the list a title.' });
      if (!v.body)
        ctx.addIssue({ code: 'custom', path: ['body'], message: 'Write a message to go with it.' });
    }
  });
export type SendProductsRequest = z.input<typeof sendProductsSchema>;

/** Multipart form for a product: `data` (JSON, catalogProductSchema) and an optional `file`. */
export const catalogProductFieldsSchema = z.object({
  data: z
    .string()
    .max(20_000)
    .transform((s, ctx) => {
      try {
        return JSON.parse(s) as unknown;
      } catch {
        ctx.addIssue({ code: 'custom', message: 'data must be JSON' });
        return z.NEVER;
      }
    })
    .pipe(catalogProductSchema),
});

/** Meta's limit for a catalogue photo (JPEG or PNG). */
export const MAX_PRODUCT_IMAGE_BYTES = 8 * 1024 * 1024;
