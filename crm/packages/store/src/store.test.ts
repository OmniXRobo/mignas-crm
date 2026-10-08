import { describe, expect, it } from 'vitest';
import { addressValid, normalizeTxHash, tronAddressToHex20, evmAddressToHex20 } from './address.js';
import {
  checkTransfer,
  DEFAULT_CHAIN_CONFIG,
  type FetchFn,
  judgeTransfer,
  minimumAccepted,
  unitsToCents,
} from './chain.js';
import {
  licenceKeyHash,
  licenceKeyPrefix,
  newLicenceKey,
  normalizeLicenceKey,
  periodEnd,
} from './licence.js';
import { nextDelayMs } from './sweep.js';

const TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const pad = (hex40: string): string => `0x${'0'.repeat(24)}${hex40}`;

/** A fake network: answers each request from `answer`, recording what was asked. */
function fakeFetch(answer: (url: string, body: { method?: string; value?: string }) => unknown): {
  fn: FetchFn;
  calls: {
    url: string;
    body: { method?: string; value?: string };
    headers: RequestInit['headers'];
  }[];
} {
  const calls: {
    url: string;
    body: { method?: string; value?: string };
    headers: RequestInit['headers'];
  }[] = [];
  return {
    calls,
    fn: (url, init) => {
      const body = JSON.parse(init.body as string) as { method?: string; value?: string };
      calls.push({ url, body, headers: init.headers ?? {} });
      return Promise.resolve(new Response(JSON.stringify(answer(url, body)), { status: 200 }));
    },
  };
}

describe('addresses', () => {
  it('reads the USDT contract address on Tron', () => {
    // Tron's own docs give the hex form 41a614f803b6fd780986a42c78ec9c7f77e6ded13c.
    expect(tronAddressToHex20('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t')).toBe(
      'a614f803b6fd780986a42c78ec9c7f77e6ded13c',
    );
  });
  it('refuses a Tron address with a wrong checksum or on the wrong network', () => {
    expect(tronAddressToHex20('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u')).toBeNull();
    expect(addressValid('TRC20', '0x55d398326f99059fF775485246999027B3197955')).toBe(false);
    expect(addressValid('BEP20', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t')).toBe(false);
    expect(evmAddressToHex20('0x55d398326f99059fF775485246999027B3197955')).toBe(
      '55d398326f99059ff775485246999027b3197955',
    );
  });
  it('normalizes transaction ids per network', () => {
    const h = 'AB'.repeat(32);
    expect(normalizeTxHash('TRC20', h)).toBe('ab'.repeat(32));
    expect(normalizeTxHash('TRC20', `0x${h}`)).toBe('ab'.repeat(32));
    expect(normalizeTxHash('BEP20', h)).toBe(`0x${'ab'.repeat(32)}`);
    expect(normalizeTxHash('ERC20', 'nope')).toBeNull();
  });
});

describe('licence keys', () => {
  it('are OMX- and four groups of five, all different', () => {
    const keys = new Set(Array.from({ length: 200 }, () => newLicenceKey()));
    expect(keys.size).toBe(200);
    for (const k of keys)
      expect(k).toMatch(/^OMX-([0-9A-HJKMNP-TV-Z]{5}-){3}[0-9A-HJKMNP-TV-Z]{5}$/);
  });
  it('match however the client types them', () => {
    const k = newLicenceKey();
    expect(licenceKeyHash(` ${k.toLowerCase()} `)).toBe(licenceKeyHash(k));
    expect(normalizeLicenceKey('omx-0o1il-aaaaa')).toBe('OMX-00111-AAAAA');
    expect(licenceKeyPrefix(k)).toBe(k.slice(0, 9));
  });
  it('run a calendar month or year, adding to time left on renewal', () => {
    const now = new Date('2026-01-31T10:00:00Z');
    expect(periodEnd('monthly', null, now)?.toISOString()).toBe('2026-02-28T10:00:00.000Z');
    expect(periodEnd('yearly', null, now)?.toISOString()).toBe('2027-01-31T10:00:00.000Z');
    expect(periodEnd('lifetime', null, now)).toBeNull();
    const left = new Date('2026-02-10T00:00:00Z');
    expect(periodEnd('monthly', left, now)?.toISOString()).toBe('2026-03-10T00:00:00.000Z');
    const past = new Date('2025-12-01T00:00:00Z');
    expect(periodEnd('monthly', past, now)?.toISOString()).toBe('2026-02-28T10:00:00.000Z');
  });
});

describe('amounts', () => {
  it('converts token units to cents for 6 and 18 decimals', () => {
    expect(unitsToCents(49_990_000n, 6)).toBe(4999);
    expect(unitsToCents(49_990_000_000_000_000_000n, 18)).toBe(4999);
    expect(unitsToCents(1n, 6)).toBe(0);
  });
  it('accepts up to 1% or USD 1 short, whichever is larger', () => {
    expect(minimumAccepted(5000)).toBe(4900);
    expect(minimumAccepted(50_000)).toBe(49_500);
  });
  it('judges a transfer against its order', () => {
    const order = { amountMinor: 5000, createdAt: new Date('2026-05-01T10:00:00Z') };
    const at = new Date('2026-05-01T10:05:00Z');
    expect(judgeTransfer({ receivedMinor: 5000, at }, order)).toEqual({ ok: true });
    expect(judgeTransfer({ receivedMinor: 4900, at }, order)).toEqual({ ok: true });
    expect(judgeTransfer({ receivedMinor: 4899, at }, order).ok).toBe(false);
    expect(judgeTransfer({ receivedMinor: 0, at }, order).ok).toBe(false);
    expect(
      judgeTransfer({ receivedMinor: 5000, at: new Date('2026-04-30T10:00:00Z') }, order).ok,
    ).toBe(false);
  });
  it('waits longer between checks, up to ten minutes', () => {
    expect(nextDelayMs(1)).toBe(20_000);
    expect(nextDelayMs(2)).toBe(40_000);
    expect(nextDelayMs(20)).toBe(600_000);
  });
});

describe('Tron check', () => {
  const ours = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'; // any valid address works as "our wallet"
  const oursHex = 'a614f803b6fd780986a42c78ec9c7f77e6ded13c';
  const tx = 'ab'.repeat(32);

  it('counts USDT sent to our wallet in a final transaction', async () => {
    const f = fakeFetch(() => ({
      id: tx,
      blockNumber: 70_000_000,
      blockTimeStamp: 1_777_000_000_000,
      receipt: { result: 'SUCCESS' },
      log: [
        {
          address: oursHex, // the USDT contract (same bytes as the wallet in this test)
          topics: [TOPIC.slice(2), pad('11'.repeat(20)).slice(2), pad(oursHex).slice(2)],
          data: (49_990_000).toString(16).padStart(64, '0'),
        },
        {
          address: '22'.repeat(20), // another token: ignored
          topics: [TOPIC.slice(2), pad('11'.repeat(20)).slice(2), pad(oursHex).slice(2)],
          data: (1_000_000).toString(16).padStart(64, '0'),
        },
      ],
    }));
    const r = await checkTransfer(
      { ...DEFAULT_CHAIN_CONFIG, tronApiKey: 'k' },
      { network: 'TRC20', txHash: tx, address: ours },
      f.fn,
    );
    expect(r).toEqual({
      state: 'found',
      receivedMinor: 4999,
      at: new Date(1_777_000_000_000),
      block: 70_000_000,
    });
    expect(f.calls[0]?.url).toBe('https://api.trongrid.io/walletsolidity/gettransactioninfobyid');
    expect(f.calls[0]?.body).toEqual({ value: tx });
    expect(f.calls[0]?.headers).toMatchObject({ 'TRON-PRO-API-KEY': 'k' });
  });
  it('waits while the transaction is not final', async () => {
    const f = fakeFetch(() => ({}));
    const r = await checkTransfer(
      DEFAULT_CHAIN_CONFIG,
      { network: 'TRC20', txHash: tx, address: ours },
      f.fn,
    );
    expect(r.state).toBe('pending');
  });
  it('reports a failed transaction', async () => {
    const f = fakeFetch(() => ({
      id: tx,
      blockNumber: 1,
      blockTimeStamp: 1,
      result: 'FAILED',
      receipt: { result: 'OUT_OF_ENERGY' },
    }));
    const r = await checkTransfer(
      DEFAULT_CHAIN_CONFIG,
      { network: 'TRC20', txHash: tx, address: ours },
      f.fn,
    );
    expect(r.state).toBe('failed');
  });
});

describe('BNB Smart Chain check', () => {
  const ours = '0x1111111111111111111111111111111111111111';
  const tx = `0x${'cd'.repeat(32)}`;
  const usdt = '0x55d398326f99059ff775485246999027b3197955';
  const receipt = {
    status: '0x1',
    blockNumber: '0x100',
    logs: [
      {
        address: usdt,
        topics: [TOPIC, pad('22'.repeat(20)), pad('11'.repeat(20))],
        data: `0x${49_990_000_000_000_000_000n.toString(16).padStart(64, '0')}`,
      },
    ],
  };

  it('counts USDT once there are enough confirmations', async () => {
    const f = fakeFetch((_, b) => {
      if (b.method === 'eth_getTransactionReceipt') return { result: receipt };
      if (b.method === 'eth_blockNumber') return { result: '0x10f' }; // 16 confirmations
      return { result: { timestamp: '0x69d00000' } };
    });
    const r = await checkTransfer(
      DEFAULT_CHAIN_CONFIG,
      { network: 'BEP20', txHash: tx, address: ours },
      f.fn,
    );
    expect(r).toEqual({
      state: 'found',
      receivedMinor: 4999,
      at: new Date(0x69d00000 * 1000),
      block: 256,
    });
    expect(f.calls.map((c) => c.body.method)).toEqual([
      'eth_getTransactionReceipt',
      'eth_blockNumber',
      'eth_getBlockByNumber',
    ]);
  });
  it('waits for confirmations, and for a receipt', async () => {
    const few = fakeFetch((_, b) =>
      b.method === 'eth_getTransactionReceipt' ? { result: receipt } : { result: '0x101' },
    );
    const r1 = await checkTransfer(
      DEFAULT_CHAIN_CONFIG,
      { network: 'BEP20', txHash: tx, address: ours },
      few.fn,
    );
    expect(r1).toEqual({
      state: 'pending',
      note: 'Waiting for BNB Smart Chain confirmations (2 of 15).',
    });
    const none = fakeFetch(() => ({ result: null }));
    const r2 = await checkTransfer(
      DEFAULT_CHAIN_CONFIG,
      { network: 'BEP20', txHash: tx, address: ours },
      none.fn,
    );
    expect(r2.state).toBe('pending');
  });
  it('finds nothing for a transfer to someone else', async () => {
    const f = fakeFetch((_, b) => {
      if (b.method === 'eth_getTransactionReceipt') return { result: receipt };
      if (b.method === 'eth_blockNumber') return { result: '0x200' };
      return { result: { timestamp: '0x1' } };
    });
    const r = await checkTransfer(
      DEFAULT_CHAIN_CONFIG,
      { network: 'BEP20', txHash: tx, address: '0x3333333333333333333333333333333333333333' },
      f.fn,
    );
    expect(r).toMatchObject({ state: 'found', receivedMinor: 0 });
  });
});
