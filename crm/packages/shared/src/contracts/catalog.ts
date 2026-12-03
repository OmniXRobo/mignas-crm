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
