import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import { processWebhookInbox, signMetaPayload } from '@flydesk/inbox';
import type {
  CatalogManageView,
  CatalogView,
  ConversationSummary,
  MessagePage,
  MessageView,
} from '@flydesk/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, signInAndEnroll } from './harness.js';

/**
 * Products in chats (ADR 0042): linking a catalogue sets Meta's commerce settings, the picker
 * lists the catalogue's products, and single-product, multi-product and catalogue messages go to
 * a stand-in for graph.facebook.com in Meta's documented shapes. A customer's cart comes back as
 * an order.
 */
const PASSWORD = 'a long enough password 1';
const APP_ID = '1234567890123';
const APP_SECRET = 'abcdef0123456789abcdef0123456789';
const TOKEN = 'EAAG-catalog-token-000000000000000';
const WABA = '500600704242';
const PHONE_ID = '100200304242';
const CATALOG = '194836987003835';
const CUSTOMER = '971500006601';
const BUSINESS = '880011223344';
const NEW_CATALOG = '555000111222333';

let app: INestApplication;
let db: PrismaClient;
let graph: Server;
let founder: Agent;
let owner: Agent;
let exec: Agent;
let accountId = '';
let chatId = '';
const settingsSet: URLSearchParams[] = [];
const sent: Record<string, unknown>[] = [];
let wamid = 0;
const created: Record<string, unknown>[] = [];
const updated: { id: string; body: Record<string, unknown> }[] = [];
const wabaCatalogs: Record<string, unknown>[] = [];
let nextProductId = 7000000001;
const PRODUCTS: Record<string, unknown>[] = [
  {
    id: '6000000001',
    retailer_id: 'golden-visa',
    name: 'Golden visa (10 years)',
    price: 'AED 12,500.00',
    image_url: 'https://cdn.example/gv.jpg',
    availability: 'in stock',
  },
  {
    id: '6000000002',
    retailer_id: 'mainland-llc',
    name: 'Mainland company setup',
    price: 'AED 18,000.00',
    availability: 'in stock',
  },
  {
    id: '6000000003',
    retailer_id: 'freezone',
    name: 'Freezone licence',
    price: 'AED 9,900.00',
    availability: 'out of stock',
  },
];

function startGraph(): Promise<string> {
  graph = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? '/', 'http://graph.test');
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        send(401, { error: { message: 'Invalid OAuth access token', code: 190 } });
        return;
      }
      const path = url.pathname.replace(/^\/v[\d.]+\//, '');
      if (req.method === 'GET' && path === PHONE_ID) {
        send(200, { id: PHONE_ID, display_phone_number: '+971 4 555 0166', verified_name: 'MB' });
        return;
      }
      if (path === `${WABA}/subscribed_apps`) {
        send(
          200,
          req.method === 'POST'
            ? { success: true }
            : { data: [{ whatsapp_business_api_data: { id: APP_ID } }] },
        );
        return;
      }
      if (path === `${PHONE_ID}/whatsapp_commerce_settings`) {
        if (req.method === 'POST') {
          settingsSet.push(url.searchParams);
          send(200, { success: true });
          return;
        }
        const last = settingsSet.at(-1);
        send(200, {
          data: [
            {
              is_cart_enabled: last ? last.get('is_cart_enabled') === 'true' : true,
              is_catalog_visible: last ? last.get('is_catalog_visible') === 'true' : false,
              id: '727705352028726',
            },
          ],
        });
        return;
      }
      if (req.method === 'GET' && path === `${CATALOG}/products`) {
        expect(url.searchParams.get('fields')).toContain('retailer_id');
        send(200, { data: PRODUCTS, paging: { cursors: {} } });
        return;
      }
      const json = () =>
        JSON.parse(Buffer.concat(chunks).toString() || '{}') as Record<string, unknown>;
      if (req.method === 'POST' && path === `${CATALOG}/products`) {
        const body = json();
        created.push(body);
        const id = String(nextProductId++);
        PRODUCTS.push({ ...body, id, price: `AED ${String(Number(body.price) / 100)}` });
        send(200, { id });
        return;
      }
      const item = PRODUCTS.find((p) => p.id === path);
      if (item && req.method === 'POST') {
        const body = json();
        updated.push({ id: path, body });
        Object.assign(item, body, { price: `AED ${String(Number(body.price) / 100)}` });
        send(200, { success: true });
        return;
      }
      if (item && req.method === 'DELETE') {
        PRODUCTS.splice(PRODUCTS.indexOf(item), 1);
        send(200, { success: true });
        return;
      }
      if (
        req.method === 'GET' &&
        path === WABA &&
        url.searchParams.get('fields') === 'owner_business_info'
      ) {
        send(200, { owner_business_info: { id: BUSINESS, name: 'Mignas' }, id: WABA });
        return;
      }
      if (req.method === 'POST' && path === `${BUSINESS}/owned_product_catalogs`) {
        expect(json()).toEqual({ name: 'Mignas services' });
        send(200, { id: NEW_CATALOG });
        return;
      }
      if (req.method === 'POST' && path === `${WABA}/product_catalogs`) {
        wabaCatalogs.push(json());
        send(200, { success: true });
        return;
      }
      if (req.method === 'GET' && path === `${NEW_CATALOG}/products`) {
        send(200, { data: [] });
        return;
      }
      if (req.method === 'GET' && path === '999/products') {
        send(400, { error: { message: 'Unsupported get request.', code: 100 } });
        return;
      }
      if (req.method === 'POST' && path === `${PHONE_ID}/messages`) {
        sent.push(JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>);
        wamid += 1;
        send(200, {
          messaging_product: 'whatsapp',
          contacts: [{ input: CUSTOMER, wa_id: CUSTOMER }],
          messages: [{ id: `wamid.CAT${String(wamid)}` }],
        });
        return;
      }
      send(404, { error: { message: 'Unknown path', code: 100 } });
    });
  });
  return new Promise((resolve) => {
    graph.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${String((graph.address() as AddressInfo).port)}`);
    });
  });
}

async function staff(email: string, roleKey: string, departmentKey?: string): Promise<Agent> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  const dept = departmentKey
    ? await db.department.findFirstOrThrow({ where: { key: departmentKey } })
    : null;
  await db.user.upsert({
    where: { organizationId_email: { organizationId: org.id, email } },
    update: {},
    create: {
      organizationId: org.id,
      branchId: branch.id,
      departmentId: dept?.id ?? null,
      email,
      displayName: email.split('@')[0] ?? email,
      status: 'active',
      passwordHash: await hashPassword(PASSWORD),
      roles: { create: { roleId: role.id } },
    },
  });
  return (await signInAndEnroll(app, email, PASSWORD)).agent;
}

async function webhook(field: string, value: Record<string, unknown>): Promise<void> {
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: WABA, time: 1751247548, changes: [{ field, value }] }],
  });
  await request(app.getHttpServer() as never)
    .post('/api/v1/webhooks/meta')
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', signMetaPayload(payload, APP_SECRET))
    .send(payload)
    .expect(200);
  const rows = await db.webhookInbox.findMany({ where: { processedAt: null } });
  for (const r of rows) await processWebhookInbox(db, r.id);
}

function customerWrites(id: string, message: Record<string, unknown>): Promise<void> {
  return webhook('messages', {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: '97145550166', phone_number_id: PHONE_ID },
    contacts: [{ profile: { name: 'Catalogue Customer' }, wa_id: CUSTOMER }],
    messages: [
      { from: CUSTOMER, id, timestamp: String(Math.floor(Date.now() / 1000)), ...message },
    ],
  });
}

const products = (a: Agent, body: Record<string, unknown>) =>
  a
    .post(`/api/v1/inbox/conversations/${chatId}/products`)
    .send({ clientId: crypto.randomUUID(), ...body });

beforeAll(async () => {
  applyTestEnv({ META_GRAPH_BASE_URL: await startGraph(), WEBHOOK_BASE_URL: undefined });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  founder = await staff('cat.founder@demo.test', 'founder');
  owner = await staff('cat.owner@demo.test', 'owner');
  exec = await staff('cat.exec@demo.test', 'staff', 'sales');
  await founder
    .put('/api/v1/whatsapp/app')
    .send({ appId: APP_ID, appSecret: APP_SECRET })
    .expect(204);
  const res = await founder.post('/api/v1/whatsapp/accounts').send({
    name: 'Catalogue number',
    wabaId: WABA,
    phoneNumberId: PHONE_ID,
    accessToken: TOKEN,
    departmentKey: 'sales',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  accountId = (res.body as { id: string }).id;
  await customerWrites('wamid.CATIN1', { type: 'text', text: { body: 'What do you offer?' } });
  const chats = (
    await owner
      .get('/api/v1/inbox/conversations')
      .query({ view: 'all', channelAccountId: accountId })
      .expect(200)
  ).body as ConversationSummary[];
  chatId = chats[0]?.id ?? '';
  expect(chatId).not.toBe('');
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
  await new Promise((r) => graph.close(r));
});

describe('catalogue in chats', () => {
  it('only management links a catalogue; a wrong ID is refused with Meta’s words', async () => {
    const link = { catalogId: CATALOG, showCatalog: true, cart: true };
    await owner.put(`/api/v1/inbox/channels/${accountId}/catalog`).send(link).expect(403);
    await exec.put(`/api/v1/inbox/channels/${accountId}/catalog`).send(link).expect(403);
    const bad = await founder
      .put(`/api/v1/inbox/channels/${accountId}/catalog`)
      .send({ ...link, catalogId: '99999' });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('catalogId');

    // Before linking, sending products explains what is missing.
    await products(owner, { mode: 'products', retailerIds: ['golden-visa'] }).expect(503);

    const res = await founder.put(`/api/v1/inbox/channels/${accountId}/catalog`).send(link);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const v = res.body as CatalogView;
    expect(v).toMatchObject({ catalogId: CATALOG, showCatalog: true, cart: true, problem: null });
    expect(settingsSet.at(-1)?.get('is_catalog_visible')).toBe('true');
    expect(settingsSet.at(-1)?.get('is_cart_enabled')).toBe('true');
    const audit = await db.auditLog.findFirst({
      where: { action: 'channel.catalog_updated', entityId: accountId },
    });
    expect(audit).not.toBeNull();
  });

  it('anyone who can reply sees the products of the chat’s catalogue', async () => {
    const v = (await owner.get(`/api/v1/inbox/conversations/${chatId}/catalog`).expect(200))
      .body as CatalogView;
    expect(v.canEdit).toBe(false);
    expect(v.products).toEqual([
      {
        retailerId: 'golden-visa',
        name: 'Golden visa (10 years)',
        price: 'AED 12,500.00',
        imageUrl: 'https://cdn.example/gv.jpg',
        available: true,
      },
      {
        retailerId: 'mainland-llc',
        name: 'Mainland company setup',
        price: 'AED 18,000.00',
        imageUrl: null,
        available: true,
      },
      {
        retailerId: 'freezone',
        name: 'Freezone licence',
        price: 'AED 9,900.00',
        imageUrl: null,
        available: false,
      },
    ]);
  });

  it('sends one product, several, and the whole catalogue in Meta’s shapes', async () => {
    const one = await products(owner, {
      mode: 'products',
      retailerIds: ['golden-visa'],
      body: 'Here it is',
    });
    expect(one.status, JSON.stringify(one.body)).toBe(201);
    expect(sent.at(-1)).toMatchObject({
      messaging_product: 'whatsapp',
      to: CUSTOMER,
      type: 'interactive',
      interactive: {
        type: 'product',
        body: { text: 'Here it is' },
        action: { catalog_id: CATALOG, product_retailer_id: 'golden-visa' },
      },
    });
    expect((one.body as MessageView).content).toMatchObject({
      kind: 'products',
      items: [
        { retailerId: 'golden-visa', name: 'Golden visa (10 years)', price: 'AED 12,500.00' },
      ],
    });

    await products(owner, {
      mode: 'products',
      retailerIds: ['golden-visa', 'mainland-llc'],
    }).expect(400);
    await products(owner, {
      mode: 'products',
      retailerIds: ['golden-visa', 'mainland-llc'],
      header: 'Our UAE services',
      body: 'Pick what suits you',
      footer: 'Mignas LLC',
    }).expect(201);
    expect(sent.at(-1)).toMatchObject({
      interactive: {
        type: 'product_list',
        header: { type: 'text', text: 'Our UAE services' },
        body: { text: 'Pick what suits you' },
        footer: { text: 'Mignas LLC' },
        action: {
          catalog_id: CATALOG,
          sections: [
            {
              title: 'Our UAE services',
              product_items: [
                { product_retailer_id: 'golden-visa' },
                { product_retailer_id: 'mainland-llc' },
              ],
            },
          ],
        },
      },
    });

    await products(owner, {
      mode: 'catalog',
      body: 'Browse everything we offer',
      retailerIds: ['golden-visa'],
    }).expect(201);
    expect(sent.at(-1)).toMatchObject({
      interactive: {
        type: 'catalog_message',
        body: { text: 'Browse everything we offer' },
        action: {
          name: 'catalog_message',
          parameters: { thumbnail_product_retailer_id: 'golden-visa' },
        },
      },
    });

    // A product that is not in the catalogue is refused before anything is sent.
    const before = sent.length;
    await products(owner, { mode: 'products', retailerIds: ['not-a-product'] }).expect(400);
    expect(sent.length).toBe(before);
  });

  it('a customer’s cart arrives as an order', async () => {
    await customerWrites('wamid.CATIN2', {
      type: 'order',
      order: {
        catalog_id: CATALOG,
        text: 'I would like these',
        product_items: [
          { product_retailer_id: 'golden-visa', quantity: 2, item_price: 12500, currency: 'AED' },
        ],
      },
    });
    const page = (await owner.get(`/api/v1/inbox/conversations/${chatId}/messages`).expect(200))
      .body as MessagePage;
    const order = page.messages.find((m) => m.content.kind === 'order');
    expect(order?.content).toEqual({
      kind: 'order',
      catalogId: CATALOG,
      text: 'I would like these',
      items: [{ retailerId: 'golden-visa', quantity: 2, itemPrice: 12500, currency: 'AED' }],
    });
  });
});

describe('catalogue products from the CRM (ADR 0063)', () => {
  const base = () => `/api/v1/inbox/channels/${accountId}/catalog`;
  const product = (a: Agent, path: string, data: Record<string, unknown>, photo?: Buffer) => {
    const r = a.post(`${base()}/${path}`).field('data', JSON.stringify(data));
    return photo ? r.attach('file', photo, { filename: 'p.png', contentType: 'image/png' }) : r;
  };
  // A 1×1 PNG.
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );

  it('owners list the products with ids; consultants may not', async () => {
    await exec.get(`${base()}/products`).expect(403);
    const v = (await owner.get(`${base()}/products`).expect(200)).body as CatalogManageView;
    expect(v.catalogId).toBe(CATALOG);
    expect(v.canLink).toBe(false);
    expect(v.items.map((p) => [p.id, p.retailerId, p.availability])).toEqual([
      ['6000000001', 'golden-visa', 'in stock'],
      ['6000000002', 'mainland-llc', 'in stock'],
      ['6000000003', 'freezone', 'out of stock'],
    ]);
  });

  it('adds a product with an uploaded photo Meta can fetch', async () => {
    const data = {
      retailerId: 'investor-visa',
      name: 'Investor visa',
      description: 'Two-year investor visa',
      price: '7,500.50',
      currency: 'aed',
      url: 'https://www.example.com/investor',
    };
    await product(exec, 'products', data, PNG).expect(403);
    // A photo is needed, and the code must be new.
    await product(owner, 'products', data).expect(400);
    await product(owner, 'products', { ...data, retailerId: 'golden-visa' }, PNG).expect(400);
    const res = await product(owner, 'products', data, PNG);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const sentToMeta = created.at(-1) ?? {};
    expect(sentToMeta).toMatchObject({
      retailer_id: 'investor-visa',
      name: 'Investor visa',
      description: 'Two-year investor visa',
      price: 750050,
      currency: 'AED',
      availability: 'in stock',
      condition: 'new',
      url: 'https://www.example.com/investor',
    });
    const imageUrl = String(sentToMeta.image_url);
    const m = /\/api\/v1\/catalog\/images\/([A-Za-z0-9_-]{32}\.png)$/.exec(imageUrl);
    expect(m, imageUrl).not.toBeNull();
    // Public, without a session, exactly the stored bytes.
    const img = await request(app.getHttpServer() as never)
      .get(`/api/v1/catalog/images/${m?.[1] ?? ''}`)
      .buffer(true)
      .expect(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(Buffer.compare(img.body as Buffer, PNG)).toBe(0);
    await request(app.getHttpServer() as never)
      .get('/api/v1/catalog/images/../../etc.png')
      .expect(404);
    await request(app.getHttpServer() as never)
      .get(`/api/v1/catalog/images/${'a'.repeat(32)}.png`)
      .expect(404);
    expect(
      (res.body as CatalogManageView).items.find((p) => p.retailerId === 'investor-visa')?.name,
    ).toBe('Investor visa');
    const audit = await db.auditLog.findFirst({
      where: { action: 'catalog.product_created', entityId: accountId },
    });
    expect(audit).not.toBeNull();
    // A file that is not a photo is refused.
    await product(
      owner,
      'products',
      { ...data, retailerId: 'not-a-photo' },
      Buffer.from('%PDF-1.7 not an image'),
    ).expect(400);
  });

  it('changes a product, keeping its photo and code', async () => {
    const before = PRODUCTS.find((p) => p.retailer_id === 'mainland-llc');
    const res = await product(owner, 'products/6000000002', {
      retailerId: 'mainland-llc',
      name: 'Mainland company (LLC)',
      price: '19000',
      currency: 'AED',
      availability: 'out of stock',
      imageUrl: 'https://cdn.example/llc.jpg',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(updated.at(-1)).toMatchObject({
      id: '6000000002',
      body: {
        name: 'Mainland company (LLC)',
        price: 1900000,
        availability: 'out of stock',
        image_url: 'https://cdn.example/llc.jpg',
      },
    });
    expect(updated.at(-1)?.body).not.toHaveProperty('retailer_id');
    expect(before?.name).toBe('Mainland company (LLC)');
    // The code cannot change; a product of another catalogue is not found.
    await product(owner, 'products/6000000002', {
      retailerId: 'renamed',
      name: 'x',
      price: '1',
      currency: 'AED',
    }).expect(400);
    await product(owner, 'products/6999999999', {
      retailerId: 'x',
      name: 'x',
      price: '1',
      currency: 'AED',
    }).expect(404);
  });

  it('removes a product', async () => {
    await exec.delete(`${base()}/products/6000000003`).expect(403);
    const v = (await owner.delete(`${base()}/products/6000000003`).expect(200))
      .body as CatalogManageView;
    expect(v.items.some((p) => p.retailerId === 'freezone')).toBe(false);
    const audit = await db.auditLog.findFirst({
      where: { action: 'catalog.product_deleted', entityId: accountId },
    });
    expect(audit).not.toBeNull();
  });

  it('only management makes a new catalogue, connected to the WhatsApp account and linked', async () => {
    await owner.post(`${base()}/new`).send({ name: 'Mignas services' }).expect(403);
    // One is linked already.
    await founder.post(`${base()}/new`).send({ name: 'Mignas services' }).expect(409);
    await founder
      .put(`/api/v1/inbox/channels/${accountId}/catalog`)
      .send({ catalogId: null, showCatalog: false, cart: true })
      .expect(200);
    const res = await founder.post(`${base()}/new`).send({ name: 'Mignas services' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((res.body as CatalogManageView).catalogId).toBe(NEW_CATALOG);
    expect(wabaCatalogs.at(-1)).toEqual({ catalog_id: NEW_CATALOG });
    expect(settingsSet.at(-1)?.get('is_catalog_visible')).toBe('true');
    const account = await db.channelAccount.findUniqueOrThrow({ where: { id: accountId } });
    expect(account.catalogId).toBe(NEW_CATALOG);
  });
});

describe('contact cards in chats', () => {
  it('sends a contact in Meta’s shape and keeps it in the chat', async () => {
    const res = await owner.post(`/api/v1/inbox/conversations/${chatId}/contacts`).send({
      clientId: crypto.randomUUID(),
      contacts: [{ name: 'Sara (visa desk)', phones: ['+971 50 123 4567', '04 555 0100'] }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(sent.at(-1)).toMatchObject({
      to: CUSTOMER,
      type: 'contacts',
      contacts: [
        {
          name: { formatted_name: 'Sara (visa desk)' },
          phones: [{ phone: '+971 50 123 4567', wa_id: '971501234567' }, { phone: '04 555 0100' }],
        },
      ],
    });
    expect((res.body as MessageView).content).toEqual({
      kind: 'contacts',
      contacts: [{ name: 'Sara (visa desk)', phones: ['+971 50 123 4567', '04 555 0100'] }],
    });
    await owner
      .post(`/api/v1/inbox/conversations/${chatId}/contacts`)
      .send({ clientId: crypto.randomUUID(), contacts: [{ name: 'No phone', phones: [] }] })
      .expect(400);
  });
});
