import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { createPrismaClient, hashPassword, type PrismaClient } from '@flydesk/db';
import type {
  IbSettings,
  LicenceView,
  OrderView,
  ProductView,
  StaffLicenceView,
  StaffPaymentView,
  StaffProductView,
  TradingAccountView,
  WalletView,
} from '@flydesk/shared';
import { sweepPayments } from '@flydesk/store';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { type Agent, applyTestEnv, browser, PORTAL_ORIGIN, signInAndEnroll } from './harness.js';

/**
 * The EA store over real HTTP (ADR 0031): catalogue, crypto checkout confirmed from a stand-in
 * TronGrid, licences and the EAs' online check, IB accounts, the MT5 agent and the live feed.
 */
const PASSWORD = 'a long enough password 1';
const TRANSFER = 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const USDT_HEX = 'a614f803b6fd780986a42c78ec9c7f77e6ded13c';
const WALLET_HEX = '7a'.repeat(20);

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function tronAddress(hex20: string): string {
  const body = Buffer.from(`41${hex20}`, 'hex');
  const sha = (b: Buffer) => createHash('sha256').update(b).digest();
  const raw = Buffer.concat([body, sha(sha(body)).subarray(0, 4)]);
  let n = BigInt(`0x${raw.toString('hex')}`);
  let s = '';
  while (n > 0n) {
    s = B58.charAt(Number(n % 58n)) + s;
    n /= 58n;
  }
  return s;
}
const WALLET = tronAddress(WALLET_HEX);

/** Transactions the stand-in TronGrid knows: hash → USDT sent to our wallet (6 decimals). */
const chain = new Map<string, { units: bigint; at: number }>();
let tron: Server;

function startTron(): Promise<string> {
  tron = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      const send = (body: unknown) =>
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (req.method !== 'POST' || req.url !== '/walletsolidity/gettransactioninfobyid') {
        res.writeHead(404).end();
        return;
      }
      const { value } = JSON.parse(raw) as { value: string };
      const tx = chain.get(value);
      if (!tx) {
        send({});
        return;
      }
      send({
        id: value,
        blockNumber: 70_000_001,
        blockTimeStamp: tx.at,
        receipt: { result: 'SUCCESS' },
        log: [
          {
            address: USDT_HEX,
            topics: [
              TRANSFER,
              `${'0'.repeat(24)}${'11'.repeat(20)}`,
              `${'0'.repeat(24)}${WALLET_HEX}`,
            ],
            data: tx.units.toString(16).padStart(64, '0'),
          },
        ],
      });
    });
  });
  return new Promise((resolve) => {
    tron.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${String((tron.address() as AddressInfo).port)}`);
    });
  });
}

let app: INestApplication;
let db: PrismaClient;
let founder: Agent;
let admin: Agent;
let staffMember: Agent;
let client: Agent;
let tronUrl = '';
let productId = '';
let ibProductId = '';
let walletId = '';
let presetId = '';
let perfId = '';

const http = () => request(app.getHttpServer() as never);
const txid = (n: number) => n.toString(16).padStart(64, '0');

async function staff(email: string, roleKey: string, departmentKey?: string): Promise<Agent> {
  const org = await db.organization.findFirstOrThrow();
  const branch = await db.branch.findFirstOrThrow();
  const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
  const dept = departmentKey
    ? await db.department.findFirstOrThrow({ where: { key: departmentKey } })
    : null;
  await db.user.create({
    data: {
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

async function latestOtp(to: string): Promise<string> {
  const api = inject('mailpitApi');
  for (let i = 0; i < 20; i++) {
    const res = await fetch(`${api}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`);
    const body = (await res.json()) as { messages: { Subject: string }[] };
    const code = body.messages[0]?.Subject.match(/^(\d{6}) is your/)?.[1];
    if (code) return code;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('OTP email not received');
}

const keyring = async () => {
  const { parseKeyring } = await import('@flydesk/db');
  return parseKeyring(`1:${inject('encryptionKey')}`, 1);
};

beforeAll(async () => {
  tronUrl = await startTron();
  applyTestEnv({ TRON_API_URL: tronUrl });
  app = await createApp({ logger: false });
  await app.init();
  db = createPrismaClient({ connectionString: inject('databaseUrl'), max: 2 });
  founder = await staff('st.founder@demo.test', 'founder');
  admin = await staff('st.admin@demo.test', 'admin');
  staffMember = await staff('st.staff@demo.test', 'staff', 'sales');
});

afterAll(async () => {
  await db.$disconnect();
  await app.close();
  await new Promise((r) => tron.close(r));
});

describe('catalogue', () => {
  it('lets Owners and the Founder add EAs, not Admins', async () => {
    const product = {
      slug: 'gold-scalper',
      name: 'Gold Scalper',
      model: 'GS v4',
      tagline: 'XAUUSD on M5',
      status: 'active',
      priceMonthly: 4999,
      priceYearly: 39_900,
      priceLifetime: null,
      installGuide: '1. Open MT5.\n2. File > Open Data Folder.\n3. Copy the EA into MQL5/Experts.',
    };
    await admin.post('/api/v1/store/products').send(product).expect(403);
    const res = await founder.post('/api/v1/store/products').send(product).expect(201);
    productId = (res.body as { id: string }).id;
    await founder.post('/api/v1/store/products').send(product).expect(400);
    const ib = await founder
      .post('/api/v1/store/products')
      .send({ slug: 'ib-trend', name: 'IB Trend', model: 'IBT 1', status: 'active', ibFree: true })
      .expect(201);
    ibProductId = (ib.body as { id: string }).id;
    await founder
      .post('/api/v1/store/products')
      .send({ slug: 'no-price', name: 'No Price', model: 'NP', status: 'active' })
      .expect(400);
  });

  it('stores performance sheets and presets; Admins can read the list', async () => {
    const pdf = await founder
      .post(`/api/v1/store/products/${productId}/files`)
      .field('kind', 'performance')
      .attach('file', Buffer.from('%PDF-1.4\n%test\n'), 'Gold Scalper 2026.pdf')
      .expect(201);
    perfId = (pdf.body as { id: string }).id;
    const set = await founder
      .post(`/api/v1/store/products/${productId}/files`)
      .field('kind', 'preset')
      .attach('file', Buffer.from('Lots=0.01\r\nRisk=1\r\n'), 'GS-low-risk.set')
      .expect(201);
    presetId = (set.body as { id: string }).id;
    await founder
      .post(`/api/v1/store/products/${productId}/files`)
      .field('kind', 'performance')
      .attach('file', Buffer.from('not a pdf'), 'notes.txt')
      .expect(400);
    const list = await admin.get('/api/v1/store/products').expect(200);
    const gs = (list.body as StaffProductView[]).find((p) => p.id === productId);
    expect(gs?.files.map((f) => f.kind).sort()).toEqual(['performance', 'preset']);
  });

  it('refuses a wallet address that does not match its network', async () => {
    await founder
      .post('/api/v1/store/wallets')
      .send({ network: 'TRC20', address: '0x55d398326f99059fF775485246999027B3197955' })
      .expect(400);
    const w = await founder
      .post('/api/v1/store/wallets')
      .send({ network: 'TRC20', address: WALLET, label: 'Main' })
      .expect(201);
    walletId = (w.body as WalletView).id;
    await founder
      .put('/api/v1/store/ib')
      .send({
        brokers: [
          { broker: 'Example Markets', link: 'https://broker.example/ib?ref=omnix' },
          { broker: 'Other FX', link: 'https://other.example/a/1' },
        ],
        note: null,
      })
      .expect(204);
  });
});

describe('client checkout', () => {
  it('lets a client sign up and sign in with an emailed code', async () => {
    client = browser(app, PORTAL_ORIGIN);
    await client
      .post('/api/v1/portal/auth/signup')
      .send({ email: 'trader@example.test', displayName: 'Omar Trader', phone: '+971501234567' })
      .expect(202, { sent: true });
    const code = await latestOtp('trader@example.test');
    await client
      .post('/api/v1/portal/auth/otp/verify')
      .send({ email: 'trader@example.test', code })
      .expect(204);
    const ib = await client.get('/api/v1/portal/store/ib').expect(200);
    expect((ib.body as IbSettings).brokers).toEqual([
      { broker: 'Example Markets', link: 'https://broker.example/ib?ref=omnix' },
      { broker: 'Other FX', link: 'https://other.example/a/1' },
    ]);
  });

  it('shows performance sheets to everyone but presets only to licence holders', async () => {
    const res = await client.get('/api/v1/portal/store/products').expect(200);
    const gs = (res.body as ProductView[]).find((p) => p.id === productId);
    expect(gs?.files.map((f) => f.kind)).toEqual(['performance']);
    expect(gs?.owned).toBe(false);
    await client.get(`/api/v1/portal/store/files/${perfId}`).expect(200);
    await client.get(`/api/v1/portal/store/files/${presetId}`).expect(403);
  });

  let order: OrderView;
  it('reuses an unpaid order for the same plan', async () => {
    const a = await client
      .post('/api/v1/portal/store/orders')
      .send({ productId, period: 'monthly' })
      .expect(201);
    const b = await client
      .post('/api/v1/portal/store/orders')
      .send({ productId, period: 'monthly' })
      .expect(201);
    order = a.body as OrderView;
    expect((b.body as OrderView).id).toBe(order.id);
    expect(order.amountMinor).toBe(4999);
    await client
      .post('/api/v1/portal/store/orders')
      .send({ productId, period: 'lifetime' })
      .expect(400);
  });

  it('confirms a payment on the chain at once and reveals the licence key', async () => {
    chain.set(txid(1), { units: 49_990_000n, at: Date.now() });
    const res = await client
      .post(`/api/v1/portal/store/orders/${order.id}/payments`)
      .field('walletId', walletId)
      .field('txHash', txid(1).toUpperCase())
      .expect(201);
    const paid = res.body as OrderView;
    expect(paid.status).toBe('paid');
    expect(paid.payments[0]).toMatchObject({
      status: 'confirmed',
      verifiedBy: 'chain',
      receivedMinor: 4999,
      explorerUrl: `https://tronscan.org/#/transaction/${txid(1)}`,
    });
    const lic = await client.get('/api/v1/portal/store/licences').expect(200);
    const [l] = lic.body as LicenceView[];
    expect(l?.key).toMatch(/^OMX-/);
    expect(l?.status).toBe('active');
    expect(new Date(l?.expiresAt ?? 0).getTime()).toBeGreaterThan(Date.now() + 27 * 86_400_000);
    await client.get(`/api/v1/portal/store/files/${presetId}`).expect(200);
    const guide = await client
      .get(`/api/v1/portal/store/products/${productId}/install-guide`)
      .expect(200);
    expect(guide.text).toContain(`Your licence key: ${l?.key ?? 'missing'}`);
    expect(guide.headers['content-disposition']).toContain('How to install Gold Scalper.txt');
  });

  it('never accepts the same transaction twice', async () => {
    const o = await client
      .post('/api/v1/portal/store/orders')
      .send({ productId, period: 'yearly' })
      .expect(201);
    await client
      .post(`/api/v1/portal/store/orders/${(o.body as OrderView).id}/payments`)
      .field('walletId', walletId)
      .field('txHash', txid(1))
      .expect(409);
  });

  it('sends an underpayment to staff, who can confirm it to extend the licence', async () => {
    const o = await client
      .post('/api/v1/portal/store/orders')
      .send({ productId, period: 'monthly' })
      .expect(201);
    chain.set(txid(2), { units: 30_000_000n, at: Date.now() });
    const res = await client
      .post(`/api/v1/portal/store/orders/${(o.body as OrderView).id}/payments`)
      .field('walletId', walletId)
      .field('txHash', txid(2))
      .expect(201);
    const pending = res.body as OrderView;
    expect(pending.status).toBe('verifying');
    expect(pending.payments[0]?.checkNote).toBe(
      'Received 30.00 USDT, but the order is 49.99 USDT.',
    );
    expect(pending.payments[0]?.autoChecking).toBe(false);

    // Staff only see clients whose chat they hold; this client has no chat yet.
    const mine = await staffMember.get('/api/v1/store/payments?queue=review').expect(200);
    expect(mine.body).toEqual([]);
    const queue = await founder.get('/api/v1/store/payments?queue=review').expect(200);
    const p = (queue.body as StaffPaymentView[])[0];
    expect(p?.client.email).toBe('trader@example.test');

    const before = (
      (await client.get('/api/v1/portal/store/licences').expect(200)).body as LicenceView[]
    )[0];
    await founder
      .post(`/api/v1/store/payments/${p?.id ?? ''}/decision`)
      .send({ action: 'confirm' })
      .expect(204);
    const after = (
      (await client.get('/api/v1/portal/store/licences').expect(200)).body as LicenceView[]
    )[0];
    expect(after?.key).toBe(before?.key);
    expect(new Date(after?.expiresAt ?? 0).getTime()).toBeGreaterThan(
      new Date(before?.expiresAt ?? 0).getTime() + 27 * 86_400_000,
    );
    await founder
      .post(`/api/v1/store/payments/${p?.id ?? ''}/decision`)
      .send({ action: 'confirm' })
      .expect(409);
  });

  it('keeps checking a transaction the chain has not finalised, then confirms it', async () => {
    const o = await client
      .post('/api/v1/portal/store/orders')
      .send({ productId, period: 'yearly' })
      .expect(201);
    const res = await client
      .post(`/api/v1/portal/store/orders/${(o.body as OrderView).id}/payments`)
      .field('walletId', walletId)
      .field('txHash', txid(3))
      .expect(201);
    expect((res.body as OrderView).payments[0]).toMatchObject({
      status: 'checking',
      autoChecking: true,
      checkNote: 'Not confirmed on the Tron network yet.',
    });
    chain.set(txid(3), { units: 399_000_000n, at: Date.now() });
    await db.payment.updateMany({ where: { txHash: txid(3) }, data: { nextCheckAt: new Date() } });
    const r = await sweepPayments({
      prisma: db,
      keyring: await keyring(),
      chain: { tronApiUrl: tronUrl, bscRpcUrl: tronUrl, ethRpcUrl: tronUrl },
    });
    expect(r.confirmed).toBe(1);
    const done = await client.get(`/api/v1/portal/store/orders/${(o.body as OrderView).id}`);
    expect((done.body as OrderView).status).toBe('paid');
  });

  it('takes a receipt picture for staff when there is no transaction id', async () => {
    const o = await client
      .post('/api/v1/portal/store/orders')
      .send({ productId: productId, period: 'monthly' })
      .expect(201);
    await client
      .post(`/api/v1/portal/store/orders/${(o.body as OrderView).id}/payments`)
      .field('walletId', walletId)
      .expect(400);
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const res = await client
      .post(`/api/v1/portal/store/orders/${(o.body as OrderView).id}/payments`)
      .field('walletId', walletId)
      .attach('receipt', png, { filename: 'receipt.png', contentType: 'image/png' })
      .expect(201);
    const pay = (res.body as OrderView).payments[0];
    expect(pay?.hasReceipt).toBe(true);
    await founder.get(`/api/v1/store/payments/${pay?.id ?? ''}/receipt`).expect(200);
    await founder
      .post(`/api/v1/store/payments/${pay?.id ?? ''}/decision`)
      .send({ action: 'reject', reason: 'No transfer found to our wallet.' })
      .expect(204);
    const back = await client.get(`/api/v1/portal/store/orders/${(o.body as OrderView).id}`);
    expect((back.body as OrderView).status).toBe('awaiting_payment');
    expect((back.body as OrderView).payments[0]?.rejectReason).toBe(
      'No transfer found to our wallet.',
    );
  });
});

describe('licence check for the EAs', () => {
  it('ties a key to the first MT5 account and refuses others', async () => {
    const [l] = (await client.get('/api/v1/portal/store/licences').expect(200))
      .body as LicenceView[];
    const key = l?.key ?? '';
    const ok = await http()
      .post('/api/v1/licences/check')
      .send({ key: key.toLowerCase(), account: '5001234', product: 'gold-scalper' })
      .expect(200);
    expect(ok.body).toMatchObject({ valid: true, product: 'Gold Scalper', model: 'GS v4' });
    const other = await http()
      .post('/api/v1/licences/check')
      .send({ key, account: '5009999' })
      .expect(200);
    expect(other.body).toMatchObject({ valid: false, reason: 'other_account' });
    const wrong = await http()
      .post('/api/v1/licences/check')
      .send({ key, account: '5001234', product: 'ib-trend' })
      .expect(200);
    expect(wrong.body).toMatchObject({ valid: false, reason: 'wrong_product' });
    const unknown = await http()
      .post('/api/v1/licences/check')
      .send({ key: 'OMX-AAAAA-AAAAA-AAAAA-AAAAA', account: '5001234' })
      .expect(200);
    expect(unknown.body).toMatchObject({ valid: false, reason: 'unknown' });
  });

  it('staff see only the start of a key, and only Owners and the Founder cancel licences', async () => {
    const list = await admin.get('/api/v1/store/licences?status=active').expect(200);
    const l = (list.body as StaffLicenceView[])[0];
    expect(l).toBeDefined();
    expect(l).not.toHaveProperty('key');
    expect(l?.keyPrefix).toMatch(/^OMX-[0-9A-Z]{5}$/);
    await admin
      .post(`/api/v1/store/licences/${l?.id ?? ''}/revoke`)
      .send({ reason: 'test' })
      .expect(403);
    await founder.post(`/api/v1/store/licences/${l?.id ?? ''}/release`).expect(204);
    const [mine] = (await client.get('/api/v1/portal/store/licences').expect(200))
      .body as LicenceView[];
    const moved = await http()
      .post('/api/v1/licences/check')
      .send({ key: mine?.key ?? '', account: '5009999' })
      .expect(200);
    expect(moved.body).toMatchObject({ valid: true });
  });
});

describe('MT5 accounts, IB and the server agent', () => {
  let account: TradingAccountView;
  let token = '';

  it('waits for staff to confirm an IB account, then gives that account the EA free', async () => {
    const res = await client
      .post('/api/v1/portal/store/accounts')
      .send({
        broker: 'Example Markets',
        server: 'ExampleMarkets-Live',
        login: '7001234',
        password: 'mt5-master-pass',
        productId: ibProductId,
        viaIb: true,
      })
      .expect(201);
    account = res.body as TradingAccountView;
    expect(account).toMatchObject({ ibStatus: 'pending', setupStatus: 'none' });
    expect(JSON.stringify(res.body)).not.toContain('mt5-master-pass');
    await client
      .post('/api/v1/portal/store/accounts')
      .send({ broker: 'XM', server: 'ExampleMarkets-Live', login: '7001234', password: 'abcd' })
      .expect(409);

    await staffMember
      .post(`/api/v1/store/accounts/${account.id}/ib`)
      .send({ verified: true })
      .expect(403);
    await admin
      .post(`/api/v1/store/accounts/${account.id}/ib`)
      .send({ verified: true, note: 'Seen in the broker IB portal' })
      .expect(204);
    const [a] = (await client.get('/api/v1/portal/store/accounts').expect(200))
      .body as TradingAccountView[];
    expect(a?.setupStatus).toBe('queued');
    const lic = (await client.get('/api/v1/portal/store/licences').expect(200))
      .body as LicenceView[];
    const ib = lic.find((l) => l.source === 'ib');
    // Free for one month on an IB account (IB_FREE_PERIOD).
    expect(ib).toMatchObject({ accountLogin: '7001234', status: 'active' });
    const days = (new Date(ib?.expiresAt ?? 0).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(27);
    expect(days).toBeLessThan(32);
  });

  it('hands the agent the job, with the password, and records its progress', async () => {
    await admin.post('/api/v1/store/agents').send({ name: 'Contabo MT5' }).expect(403);
    const created = await founder
      .post('/api/v1/store/agents')
      .send({ name: 'Contabo MT5' })
      .expect(201);
    token = (created.body as { token: string }).token;
    await http().get('/api/v1/agent/jobs').expect(401);
    const jobs = await http()
      .get('/api/v1/agent/jobs')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(jobs.body).toEqual([
      expect.objectContaining({
        accountId: account.id,
        action: 'install',
        login: '7001234',
        password: 'mt5-master-pass',
        product: expect.objectContaining({ slug: 'ib-trend' }) as unknown,
      }),
    ]);
    await http()
      .post(`/api/v1/agent/accounts/${account.id}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'running' })
      .expect(204);
    await http()
      .post('/api/v1/agent/heartbeat')
      .set('Authorization', `Bearer ${token}`)
      .send({ running: [account.id] })
      .expect(204);
    const [a] = (await client.get('/api/v1/portal/store/accounts').expect(200))
      .body as TradingAccountView[];
    expect(a).toMatchObject({ setupStatus: 'running', setupNote: 'Running on our server.' });
  });

  it('stops the EA when the client asks', async () => {
    await client
      .patch(`/api/v1/portal/store/accounts/${account.id}`)
      .send({ running: false })
      .expect(200);
    const jobs = await http()
      .get('/api/v1/agent/jobs')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(jobs.body).toEqual([
      { accountId: account.id, action: 'stop', server: 'ExampleMarkets-Live', login: '7001234' },
    ]);
  });
});

describe('live dashboard', () => {
  it('shows clients the snapshot our feed EA posts', async () => {
    const created = await founder
      .post('/api/v1/store/live-feeds')
      .send({ name: 'OmniX Gold Live' })
      .expect(201);
    const token = (created.body as { token: string }).token;
    const snapshot = {
      account: {
        login: '9001',
        server: 'Example-Live',
        currency: 'USD',
        balance: 10_000,
        equity: 10_250.5,
        margin: 120,
        freeMargin: 10_130.5,
        profit: 250.5,
      },
      positions: [
        {
          ticket: '1',
          symbol: 'XAUUSD',
          type: 'buy',
          volume: 0.1,
          openPrice: 2400.1,
          currentPrice: 2425.6,
          profit: 250.5,
          openTime: '2026-10-08T08:00:00Z',
        },
      ],
      deals: [],
    };
    await http().post('/api/v1/live-feed/push').send(snapshot).expect(401);
    await http()
      .post('/api/v1/live-feed/push')
      .set('Authorization', `Bearer ${token}`)
      .send(snapshot)
      .expect(204);
    const live = await client.get('/api/v1/portal/store/live').expect(200);
    expect(live.body).toEqual([
      expect.objectContaining({
        name: 'OmniX Gold Live',
        online: true,
        snapshot: expect.objectContaining({ positions: snapshot.positions }) as unknown,
        history: [expect.objectContaining({ equity: 10_250.5 })] as unknown,
      }),
    ]);
  });

  it('shows clients which EA runs on each live account, and clears it when emptied', async () => {
    const feeds = (await founder.get('/api/v1/store/live-feeds').expect(200)).body as {
      id: string;
      eaName: string | null;
    }[];
    const feed = feeds[0];
    if (!feed) throw new Error('no feed');
    expect(feed.eaName).toBeNull();
    await founder
      .patch(`/api/v1/store/live-feeds/${feed.id}`)
      .send({ eaName: '  XAUUSD AI Analyzing Bot v2.1.1 ' })
      .expect(204);
    let live = (await client.get('/api/v1/portal/store/live').expect(200)).body as {
      eaName: string | null;
    }[];
    expect(live[0]?.eaName).toBe('XAUUSD AI Analyzing Bot v2.1.1');
    await founder.patch(`/api/v1/store/live-feeds/${feed.id}`).send({ eaName: '' }).expect(204);
    live = (await client.get('/api/v1/portal/store/live').expect(200)).body as {
      eaName: string | null;
    }[];
    expect(live[0]?.eaName).toBeNull();
  });

  it('lets only the Founder give a feed an MT5 account, which the agent runs as a live screen', async () => {
    const owner = await staff('st.owner@demo.test', 'owner');
    const feeds = (await founder.get('/api/v1/store/live-feeds').expect(200)).body as {
      id: string;
      mt5: unknown;
    }[];
    const feed = feeds[0];
    if (!feed) throw new Error('no feed');
    expect(feed.mt5).toBeNull();
    const account = {
      login: '5551234',
      server: 'MEXAtlantic-Real',
      password: 'Investor#2026',
      passwordKind: 'investor',
      symbol: 'XAUUSD',
    };
    await owner.put(`/api/v1/store/live-feeds/${feed.id}/mt5`).send(account).expect(403);
    await founder
      .put(`/api/v1/store/live-feeds/${feed.id}/mt5`)
      .send({ ...account, password: undefined })
      .expect(400);
    await founder.put(`/api/v1/store/live-feeds/${feed.id}/mt5`).send(account).expect(204);

    // Nobody but the Founder sees the account; the password never comes back to anyone.
    const seenByOwner = (await owner.get('/api/v1/store/live-feeds').expect(200)).body as {
      mt5: unknown;
    }[];
    expect(seenByOwner[0]?.mt5).toBeNull();
    const seen = (await founder.get('/api/v1/store/live-feeds').expect(200)).body as {
      mt5: Record<string, unknown> | null;
    }[];
    expect(seen[0]?.mt5).toMatchObject({ login: '5551234', slot: 1, status: 'starting' });
    expect(JSON.stringify(seen)).not.toContain('Investor#2026');

    const agent = await founder.post('/api/v1/store/agents').send({ name: 'Screens' }).expect(201);
    const auth = `Bearer ${(agent.body as { token: string }).token}`;
    await http().get('/api/v1/agent/screens').expect(401);
    const screens = await http()
      .get('/api/v1/agent/screens')
      .set('Authorization', auth)
      .expect(200);
    expect(screens.body).toEqual([
      expect.objectContaining({
        id: feed.id,
        slot: 1,
        login: '5551234',
        password: 'Investor#2026',
        passwordKind: 'investor',
      }),
    ]);
    const version = (screens.body as { version: number }[])[0]?.version ?? 0;

    // Not on the dashboard until the agent says the screen is running.
    let live = (await client.get('/api/v1/portal/store/live').expect(200)).body as {
      screen: boolean;
    }[];
    expect(live[0]?.screen).toBe(false);
    await http()
      .post(`/api/v1/agent/screens/${feed.id}/status`)
      .set('Authorization', auth)
      .send({ status: 'running' })
      .expect(204);
    live = (await client.get('/api/v1/portal/store/live').expect(200)).body as {
      screen: boolean;
    }[];
    expect(live[0]?.screen).toBe(true);

    // Replacing the account (password kept) restarts the screen with a new version.
    await founder
      .put(`/api/v1/store/live-feeds/${feed.id}/mt5`)
      .send({ ...account, login: '5559999', password: undefined, passwordKind: 'master' })
      .expect(204);
    const replaced = await http()
      .get('/api/v1/agent/screens')
      .set('Authorization', auth)
      .expect(200);
    expect(replaced.body).toEqual([
      expect.objectContaining({
        login: '5559999',
        password: 'Investor#2026',
        passwordKind: 'master',
        version: version + 1,
      }),
    ]);

    // Deleting the account is the Founder's alone, and the agent then stops the screen.
    await owner.delete(`/api/v1/store/live-feeds/${feed.id}/mt5`).expect(403);
    await owner.delete(`/api/v1/store/live-feeds/${feed.id}`).expect(403);
    await founder.delete(`/api/v1/store/live-feeds/${feed.id}/mt5`).expect(204);
    await http().get('/api/v1/agent/screens').set('Authorization', auth).expect(200).expect([]);
    live = (await client.get('/api/v1/portal/store/live').expect(200)).body as {
      screen: boolean;
    }[];
    expect(live[0]?.screen).toBe(false);
  });
});
