import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  type CatalogItem,
  type CatalogManageView,
  type catalogProductSchema,
  type CreateCatalogInput,
  MAX_PRODUCT_IMAGE_BYTES,
  priceToMinor,
  scopeFilter,
} from '@flydesk/shared';
import type { Response } from 'express';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { ENV, type Env } from '../config/env.js';
import { MediaService } from '../media/media.service.js';
import { GraphClient } from '../whatsapp/graph.client.js';
import { type CatalogAccount, CatalogService } from './catalog.service.js';

/** Product photos Meta fetches live here in storage, under a random name. */
const IMAGE_PREFIX = 'catalog-images/';
const IMAGE_FILE = /^([A-Za-z0-9_-]{32})\.(jpg|png)$/;
const PAGE = 250;
/** The editor reads at most this many products (8 pages). */
const MANAGE_LIMIT = 2000;
const FIELDS = 'id,retailer_id,name,description,price,currency,image_url,url,availability,brand';

interface GraphItem {
  id?: string;
  retailer_id?: string;
  name?: string;
  description?: string;
  price?: string;
  currency?: string;
  image_url?: string;
  url?: string;
  availability?: string;
  brand?: string;
}

export interface UploadedProductImage {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

type ProductInput = z.output<typeof catalogProductSchema>;

/**
 * Adding, changing and removing products in the WhatsApp catalogue from the CRM, and creating a
 * catalogue for a number (ADR 0063). Meta's Catalog API keeps the products; the CRM keeps only
 * the photos it uploaded, at a public address Meta fetches them from.
 */
@Injectable()
export class CatalogProductsService {
  constructor(
    private readonly catalog: CatalogService,
    private readonly graph: GraphClient,
    private readonly media: MediaService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private imageBase(): string {
    const api = this.env.PUBLIC_API_URL ?? `${this.env.STAFF_ORIGIN.replace(/\/$/, '')}/api/v1`;
    return `${api.replace(/\/$/, '')}/catalog/images/`;
  }

  private async ready(
    actor: StaffActor,
    channelAccountId: string,
  ): Promise<{ account: CatalogAccount; token: string; catalogId: string }> {
    if (!scopeFilter(actor, 'catalog.manage')) throw Problem.forbidden();
    const account = await this.catalog.account(actor, channelAccountId);
    const token = this.catalog.token(account);
    if (!token) throw Problem.conflict('This WhatsApp number is paused or not connected.');
    if (!account.catalogId)
      throw Problem.notConfigured('No catalogue is linked to this WhatsApp number yet.');
    return { account, token, catalogId: account.catalogId };
  }

  private async items(
    catalogId: string,
    token: string,
  ): Promise<{ ok: true; data: CatalogItem[] } | { ok: false; error: string }> {
    const out: CatalogItem[] = [];
    let after: string | undefined;
    do {
      const q = new URLSearchParams({ fields: FIELDS, limit: String(PAGE) });
      if (after) q.set('after', after);
      const res = await this.graph.call<{
        data?: GraphItem[];
        paging?: { cursors?: { after?: string }; next?: string };
      }>('GET', `${catalogId}/products?${q.toString()}`, token);
      if (!res.ok) return { ok: false, error: res.error.message };
      for (const p of res.data.data ?? []) {
        if (!p.id || !p.retailer_id) continue;
        out.push({
          id: p.id,
          retailerId: p.retailer_id,
          name: p.name ?? p.retailer_id,
          description: p.description ?? null,
          price: p.price ?? null,
          currency: p.currency ?? null,
          imageUrl: p.image_url ?? null,
          url: p.url ?? null,
          brand: p.brand ?? null,
          availability: p.availability ?? 'in stock',
          available: p.availability !== 'out of stock',
        });
      }
      after = res.data.paging?.next ? res.data.paging.cursors?.after : undefined;
    } while (after && out.length < MANAGE_LIMIT);
    return { ok: true, data: out };
  }

  /** The linked catalogue's products with everything the editor shows. */
  async view(actor: StaffActor, channelAccountId: string): Promise<CatalogManageView> {
    if (!scopeFilter(actor, 'catalog.manage')) throw Problem.forbidden();
    const account = await this.catalog.account(actor, channelAccountId);
    const base: CatalogManageView = {
      channelAccountId: account.id,
      catalogId: account.catalogId,
      items: [],
      problem: null,
      canLink: !!scopeFilter(actor, 'integration.manage'),
    };
    const token = this.catalog.token(account);
    if (!token) return { ...base, problem: 'This WhatsApp number is paused or not connected.' };
    if (!account.catalogId) return base;
    const list = await this.items(account.catalogId, token);
    return list.ok
      ? { ...base, items: list.data }
      : { ...base, problem: `Meta said: ${list.error}` };
  }

  /** Checks a photo (JPEG or PNG by its bytes, scanned) and stores it where Meta can fetch it. */
  private async storeImage(file: UploadedProductImage): Promise<{ url: string; key: string }> {
    if (file.size > MAX_PRODUCT_IMAGE_BYTES)
      throw Problem.validation([{ path: 'file', message: 'The photo must be 8 MB or smaller.' }]);
    const b = file.buffer;
    const jpeg = b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    const png =
      b.length > 8 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if (!jpeg && !png)
      throw Problem.validation([{ path: 'file', message: 'Use a JPEG or PNG photo.' }]);
    const store = this.media.storage();
    await this.media.scan(new Uint8Array(b));
    const name = `${randomBytes(24).toString('base64url')}.${jpeg ? 'jpg' : 'png'}`;
    const key = `${IMAGE_PREFIX}${name}`;
    await store.put(key, new Uint8Array(b), jpeg ? 'image/jpeg' : 'image/png');
    return { url: `${this.imageBase()}${name}`, key };
  }

  /** Removes a photo the CRM stored for a product, when the product no longer uses it. */
  private async dropImage(url: string | null | undefined): Promise<void> {
    const base = this.imageBase();
    if (!url?.startsWith(base)) return;
    const name = url.slice(base.length);
    if (!IMAGE_FILE.test(name) || !this.media.configured) return;
    await this.media
      .storage()
      .delete(`${IMAGE_PREFIX}${name}`)
      .catch(() => undefined);
  }

  private fields(input: ProductInput, imageUrl: string): Record<string, unknown> {
    return {
      retailer_id: input.retailerId,
      name: input.name,
      description: input.description ?? input.name,
      price: priceToMinor(input.price),
      currency: input.currency,
      availability: input.availability,
      condition: 'new',
      image_url: imageUrl,
      ...(input.url ? { url: input.url } : {}),
      ...(input.brand ? { brand: input.brand } : {}),
    };
  }

  async create(
    actor: StaffActor,
    channelAccountId: string,
    input: ProductInput,
    file: UploadedProductImage | undefined,
  ): Promise<CatalogManageView> {
    const { account, token, catalogId } = await this.ready(actor, channelAccountId);
    if (!file?.size && !input.imageUrl)
      throw Problem.validation([{ path: 'file', message: 'Add a photo of the product.' }]);
    const listed = await this.items(catalogId, token);
    if (listed.ok && listed.data.some((p) => p.retailerId === input.retailerId))
      throw Problem.validation([
        { path: 'retailerId', message: 'Another product already uses this code.' },
      ]);
    const image = file?.size ? await this.storeImage(file) : null;
    const imageUrl = image?.url ?? input.imageUrl ?? '';
    const res = await this.graph.call<{ id?: string }>(
      'POST',
      `${catalogId}/products`,
      token,
      this.fields(input, imageUrl),
    );
    if (!res.ok || !res.data.id) {
      await this.dropImage(image?.url);
      throw Problem.validation([
        {
          path: 'meta',
          message: `Meta said: ${res.ok ? 'no product id came back.' : res.error.message}`,
        },
      ]);
    }
    await this.audit.record({
      organizationId: actor.organizationId,
      action: 'catalog.product_created',
      actorId: actor.userId,
      impersonatorId: actor.impersonatorId,
      entityType: 'channel_account',
      entityId: account.id,
      metadata: {
        catalogId,
        productId: res.data.id,
        retailerId: input.retailerId,
        name: input.name,
      },
    });
    return this.view(actor, channelAccountId);
  }

  private async own(catalogId: string, token: string, productId: string): Promise<CatalogItem> {
    const listed = await this.items(catalogId, token);
    if (!listed.ok)
      throw Problem.validation([{ path: 'meta', message: `Meta said: ${listed.error}` }]);
    const item = listed.data.find((p) => p.id === productId);
    if (!item) throw Problem.notFound('This product is not in the number’s catalogue.');
    return item;
  }

  async update(
    actor: StaffActor,
    channelAccountId: string,
    productId: string,
    input: ProductInput,
    file: UploadedProductImage | undefined,
  ): Promise<CatalogManageView> {
    const { account, token, catalogId } = await this.ready(actor, channelAccountId);
    const before = await this.own(catalogId, token, productId);
    if (input.retailerId !== before.retailerId)
      throw Problem.validation([
        {
          path: 'retailerId',
          message: 'A product’s code cannot change. Add a new product instead.',
        },
      ]);
    const image = file?.size ? await this.storeImage(file) : null;
    const imageUrl = image?.url ?? input.imageUrl ?? before.imageUrl ?? '';
    // retailer_id is set when the product is made; an update sends the rest.
    const { retailer_id: _code, ...fields } = this.fields(input, imageUrl);
    const res = await this.graph.call<{ success?: boolean }>('POST', productId, token, fields);
    if (!res.ok) {
      await this.dropImage(image?.url);
      throw Problem.validation([{ path: 'meta', message: `Meta said: ${res.error.message}` }]);
    }
    if (image && before.imageUrl !== imageUrl) await this.dropImage(before.imageUrl);
    await this.audit.record({
      organizationId: actor.organizationId,
      action: 'catalog.product_updated',
      actorId: actor.userId,
      impersonatorId: actor.impersonatorId,
      entityType: 'channel_account',
      entityId: account.id,
      metadata: { catalogId, productId, retailerId: before.retailerId },
      diff: {
        name: { from: before.name, to: input.name },
        price: { from: before.price, to: `${input.currency} ${input.price}` },
        availability: { from: before.availability, to: input.availability },
      },
    });
    return this.view(actor, channelAccountId);
  }

  async remove(
    actor: StaffActor,
    channelAccountId: string,
    productId: string,
  ): Promise<CatalogManageView> {
    const { account, token, catalogId } = await this.ready(actor, channelAccountId);
    const before = await this.own(catalogId, token, productId);
    const res = await this.graph.call<{ success?: boolean }>('DELETE', productId, token);
    if (!res.ok)
      throw Problem.validation([{ path: 'meta', message: `Meta said: ${res.error.message}` }]);
    await this.dropImage(before.imageUrl);
    await this.audit.record({
      organizationId: actor.organizationId,
      action: 'catalog.product_deleted',
      actorId: actor.userId,
      impersonatorId: actor.impersonatorId,
      entityType: 'channel_account',
      entityId: account.id,
      metadata: { catalogId, productId, retailerId: before.retailerId, name: before.name },
    });
    return this.view(actor, channelAccountId);
  }

  /**
   * A new catalogue in the Business Manager that owns the number's WhatsApp account, connected to
   * that account and linked to the number in the CRM.
   */
  async createCatalog(
    actor: StaffActor,
    channelAccountId: string,
    input: CreateCatalogInput,
  ): Promise<CatalogManageView> {
    if (!scopeFilter(actor, 'integration.manage')) throw Problem.forbidden();
    const account = await this.catalog.account(actor, channelAccountId);
    const token = this.catalog.token(account);
    if (!token || !account.wabaId)
      throw Problem.conflict('This WhatsApp number is paused or not connected.');
    if (account.catalogId)
      throw Problem.conflict('This number already has a catalogue. Unlink it first.');
    const meta = (message: string) =>
      Problem.validation([{ path: 'meta', message: `Meta said: ${message}` }]);
    const owner = await this.graph.call<{ owner_business_info?: { id?: string } }>(
      'GET',
      `${account.wabaId}?fields=owner_business_info`,
      token,
    );
    if (!owner.ok) throw meta(owner.error.message);
    const businessId = owner.data.owner_business_info?.id;
    if (!businessId) throw meta('the WhatsApp account’s business could not be read.');
    const made = await this.graph.call<{ id?: string }>(
      'POST',
      `${businessId}/owned_product_catalogs`,
      token,
      { name: input.name },
    );
    if (!made.ok) throw meta(made.error.message);
    const catalogId = made.data.id;
    if (!catalogId) throw meta('no catalogue id came back.');
    const connect = await this.graph.call<{ success?: boolean }>(
      'POST',
      `${account.wabaId}/product_catalogs`,
      token,
      { catalog_id: catalogId },
    );
    if (!connect.ok)
      throw meta(
        `${connect.error.message} (the catalogue ${catalogId} was made; connect it in WhatsApp Manager)`,
      );
    await this.audit.record({
      organizationId: actor.organizationId,
      action: 'catalog.created',
      actorId: actor.userId,
      impersonatorId: actor.impersonatorId,
      entityType: 'channel_account',
      entityId: account.id,
      metadata: { catalogId, name: input.name, businessId },
    });
    await this.catalog.link(actor, channelAccountId, {
      catalogId,
      showCatalog: true,
      cart: true,
    });
    return this.view(actor, channelAccountId);
  }

  /** A product photo, for Meta's servers to fetch. Public by necessity, under 192 random bits. */
  async publicImage(file: string, res: Response): Promise<void> {
    const m = IMAGE_FILE.exec(file);
    if (!m || !this.media.configured) throw Problem.notFound();
    let obj;
    try {
      obj = await this.media.storage().get(`${IMAGE_PREFIX}${file}`);
    } catch {
      throw Problem.notFound();
    }
    res.status(200);
    res.setHeader('Content-Type', m[2] === 'png' ? 'image/png' : 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (obj.contentLength !== undefined) res.setHeader('Content-Length', String(obj.contentLength));
    obj.body.on('error', () => res.destroy());
    obj.body.pipe(res);
  }
}
