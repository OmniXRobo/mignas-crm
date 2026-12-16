import { Injectable } from '@nestjs/common';
import {
  type CatalogLinkInput,
  type CatalogProduct,
  type CatalogView,
  type MessageContent,
  type MessageView,
  scopeFilter,
  type sendProductsSchema,
} from '@flydesk/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { StaffActor } from '../auth/principal.js';
import { Problem } from '../common/problem.js';
import { FieldCrypto } from '../prisma/field-crypto.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { GraphClient } from '../whatsapp/graph.client.js';
import { InboxService } from './inbox.service.js';

const TOKEN_CONTEXT = 'channel_account.access_token';
/** The picker shows this many products; bigger catalogues are searched in Commerce Manager. */
const PRODUCT_LIMIT = 250;
/** Meta: a section title is short; the list's title is reused for its one section. */
const SECTION_TITLE_MAX = 24;

interface GraphProduct {
  retailer_id?: string;
  name?: string;
  price?: string;
  image_url?: string;
  availability?: string;
}

export type CatalogAccount = {
  id: string;
  organizationId: string;
  phoneNumberId: string | null;
  wabaId: string | null;
  accessTokenEnc: Uint8Array | null;
  catalogId: string | null;
  enabled: boolean;
};

/**
 * Products from the number's Commerce Manager catalogue in chats (ADR 0042): which catalogue a
 * number uses, its products for the picker, and single-product, multi-product and catalogue
 * messages. The catalogue itself is managed in Meta's Commerce Manager.
 */
@Injectable()
export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly graph: GraphClient,
    private readonly inbox: InboxService,
  ) {}

  async account(actor: StaffActor, channelAccountId: string): Promise<CatalogAccount> {
    const account = await this.prisma.db.channelAccount.findFirst({
      where: { id: channelAccountId, organizationId: actor.organizationId },
      select: {
        id: true,
        organizationId: true,
        phoneNumberId: true,
        wabaId: true,
        accessTokenEnc: true,
        catalogId: true,
        enabled: true,
      },
    });
    if (!account) throw Problem.notFound();
    return account;
  }

  token(account: CatalogAccount): string | null {
    return account.accessTokenEnc && account.enabled
      ? this.crypto.decrypt(account.accessTokenEnc, TOKEN_CONTEXT)
      : null;
  }

  /** The catalogue and its products, read from Meta each time (React Query caches it). */
  async view(actor: StaffActor, channelAccountId: string): Promise<CatalogView> {
    if (!scopeFilter(actor, 'conversation.reply')) throw Problem.forbidden();
    const account = await this.account(actor, channelAccountId);
    const base: CatalogView = {
      channelAccountId: account.id,
      catalogId: account.catalogId,
      showCatalog: null,
      cart: null,
      products: [],
      problem: null,
      canEdit: !!scopeFilter(actor, 'integration.manage'),
    };
    const token = this.token(account);
    if (!token || !account.phoneNumberId)
      return { ...base, problem: 'This WhatsApp number is paused or not connected.' };
    const [settings, products] = await Promise.all([
      this.graph.call<{ data?: { is_catalog_visible?: boolean; is_cart_enabled?: boolean }[] }>(
        'GET',
        `${account.phoneNumberId}/whatsapp_commerce_settings`,
        token,
      ),
      account.catalogId
        ? this.products(account.catalogId, token)
        : Promise.resolve({ ok: true as const, data: [] }),
    ]);
    const s = settings.ok ? settings.data.data?.[0] : undefined;
    return {
      ...base,
      showCatalog: s ? (s.is_catalog_visible ?? false) : null,
      cart: s ? (s.is_cart_enabled ?? true) : null,
      products: products.ok ? products.data : [],
      problem: !products.ok
        ? `Meta said: ${products.error}`
        : !settings.ok
          ? `Meta said: ${settings.error.message}`
          : null,
    };
  }

  private async products(
    catalogId: string,
    token: string,
  ): Promise<{ ok: true; data: CatalogProduct[] } | { ok: false; error: string }> {
    const fields = 'retailer_id,name,price,image_url,availability';
    const res = await this.graph.call<{ data?: GraphProduct[] }>(
      'GET',
      `${catalogId}/products?fields=${fields}&limit=${PRODUCT_LIMIT}`,
      token,
    );
    if (!res.ok) return { ok: false, error: res.error.message };
    return {
      ok: true,
      data: (res.data.data ?? []).flatMap((p) =>
        p.retailer_id
          ? [
              {
                retailerId: p.retailer_id,
                name: p.name ?? p.retailer_id,
                price: p.price ?? null,
                imageUrl: p.image_url ?? null,
                available: p.availability !== 'out of stock',
              },
            ]
          : [],
      ),
    };
  }

  /** Links the catalogue to the number in the CRM and sets Meta's shop and cart switches. */
  async link(
    actor: StaffActor,
    channelAccountId: string,
    input: CatalogLinkInput,
  ): Promise<CatalogView> {
    if (!scopeFilter(actor, 'integration.manage')) throw Problem.forbidden();
    const account = await this.account(actor, channelAccountId);
    const token = this.token(account);
    if (!token || !account.phoneNumberId)
      throw Problem.notConfigured('This WhatsApp number is paused or not connected.');
    if (input.catalogId) {
      const check = await this.products(input.catalogId, token);
      if (!check.ok)
        throw Problem.validation([{ path: 'catalogId', message: `Meta said: ${check.error}` }]);
    }
    const q = new URLSearchParams({
      is_catalog_visible: String(input.showCatalog),
      is_cart_enabled: String(input.cart),
    });
    const set = await this.graph.call<{ success?: boolean }>(
      'POST',
      `${account.phoneNumberId}/whatsapp_commerce_settings?${q.toString()}`,
      token,
    );
    if (!set.ok)
      throw Problem.validation([{ path: 'meta', message: `Meta said: ${set.error.message}` }]);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.channelAccount.update({
        where: { id: account.id },
        data: { catalogId: input.catalogId },
      });
      await this.audit.recordIn(tx, {
        organizationId: actor.organizationId,
        action: 'channel.catalog_updated',
        actorId: actor.userId,
        impersonatorId: actor.impersonatorId,
        entityType: 'channel_account',
        entityId: account.id,
        diff: {
          catalogId: { from: account.catalogId, to: input.catalogId },
          showCatalog: { to: input.showCatalog },
          cart: { to: input.cart },
        },
      });
    });
    return this.view(actor, channelAccountId);
  }

  /** The catalogue of the number a chat is on, for the product picker. */
  async forConversation(actor: StaffActor, conversationId: string): Promise<CatalogView> {
    const row = await this.inbox.load(actor, conversationId);
    if (!this.inbox.allowed(actor, 'conversation.reply', row)) throw Problem.forbidden();
    return this.view(actor, row.channelAccountId);
  }

  /** One product, several (up to 30) or the whole catalogue, inside the 24-hour window. */
  async send(
    actor: StaffActor,
    conversationId: string,
    input: z.output<typeof sendProductsSchema>,
  ): Promise<MessageView> {
    const row = await this.inbox.load(actor, conversationId);
    if (!this.inbox.allowed(actor, 'conversation.reply', row)) throw Problem.forbidden();
    const account = await this.account(actor, row.channelAccountId);
    const catalogId = account.catalogId;
    if (!catalogId)
      throw Problem.notConfigured('No catalogue is linked to this WhatsApp number yet.');
    const token = this.token(account);
    if (!token) throw Problem.conflict('This WhatsApp number is paused or not connected.');
    const listed = await this.products(catalogId, token);
    if (!listed.ok)
      throw Problem.validation([{ path: 'meta', message: `Meta said: ${listed.error}` }]);
    const byId = new Map(listed.data.map((p) => [p.retailerId, p]));
    const missing = input.retailerIds.filter((id) => !byId.has(id));
    if (missing.length)
      throw Problem.validation([
        { path: 'retailerIds', message: 'Some products are no longer in the catalogue.' },
      ]);
    const footer = input.footer ? { footer: { text: input.footer } } : {};

    let content: MessageContent;
    let interactive: Record<string, unknown>;
    if (input.mode === 'catalog') {
      const body = input.body ?? '';
      const thumb = input.retailerIds[0];
      content = { kind: 'catalog', body, ...(input.footer ? { footer: input.footer } : {}) };
      interactive = {
        type: 'catalog_message',
        body: { text: body },
        ...footer,
        action: {
          name: 'catalog_message',
          ...(thumb ? { parameters: { thumbnail_product_retailer_id: thumb } } : {}),
        },
      };
    } else {
      const items = input.retailerIds.map((id) => {
        const p = byId.get(id);
        return {
          retailerId: id,
          ...(p?.name ? { name: p.name } : {}),
          ...(p?.price ? { price: p.price } : {}),
        };
      });
      content = {
        kind: 'products',
        catalogId,
        ...(input.header && items.length > 1 ? { header: input.header } : {}),
        ...(input.body ? { body: input.body } : {}),
        ...(input.footer ? { footer: input.footer } : {}),
        items,
      };
      const [first] = input.retailerIds;
      interactive =
        input.retailerIds.length === 1 && first
          ? {
              type: 'product',
              ...(input.body ? { body: { text: input.body } } : {}),
              ...footer,
              action: { catalog_id: catalogId, product_retailer_id: first },
            }
          : {
              type: 'product_list',
              header: { type: 'text', text: input.header ?? '' },
              body: { text: input.body ?? '' },
              ...footer,
              action: {
                catalog_id: catalogId,
                sections: [
                  {
                    title: (input.header ?? '').slice(0, SECTION_TITLE_MAX),
                    product_items: input.retailerIds.map((id) => ({ product_retailer_id: id })),
                  },
                ],
              },
            };
    }
    return this.inbox.send(actor, conversationId, input.clientId, input.replyToMessageId, {
      type: 'interactive',
      content,
      payload: () => interactive,
    });
  }
}
