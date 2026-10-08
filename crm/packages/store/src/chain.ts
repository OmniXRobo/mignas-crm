import { evmAddressToHex20, type Network, tronAddressToHex20 } from './address.js';

/**
 * Reads USDT transfers straight from the blockchain (docs/integrations/crypto-payments.md):
 * - Tron: TronGrid `POST /walletsolidity/gettransactioninfobyid {value}`, which only answers for
 *   solidified (final) transactions; an empty object means "not final yet or unknown".
 * - BNB Smart Chain / Ethereum: standard JSON-RPC `eth_getTransactionReceipt`, `eth_blockNumber`
 *   and `eth_getBlockByNumber`.
 * Only the ERC-20/TRC-20 `Transfer(address,address,uint256)` events of the official USDT contract
 * count, and only those whose recipient is our wallet.
 */
export interface ChainConfig {
  tronApiUrl: string;
  /** Sent as TRON-PRO-API-KEY; TronGrid rate-limits keyless calls hard. */
  tronApiKey?: string | undefined;
  bscRpcUrl: string;
  ethRpcUrl: string;
}

export const DEFAULT_CHAIN_CONFIG: ChainConfig = {
  tronApiUrl: 'https://api.trongrid.io',
  bscRpcUrl: 'https://bsc-dataseed.bnbchain.org',
  ethRpcUrl: 'https://ethereum-rpc.publicnode.com',
};

/** keccak256("Transfer(address,address,uint256)"). */
const TRANSFER_TOPIC = 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

interface TokenSpec {
  contract: string;
  decimals: number;
  confirmations: number;
}

/** The official USDT contracts. Anything else sent to the wallet is not counted. */
export const USDT: Record<Network, TokenSpec> = {
  TRC20: { contract: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', decimals: 6, confirmations: 0 },
  BEP20: {
    contract: '0x55d398326f99059fF775485246999027B3197955',
    decimals: 18,
    confirmations: 15,
  },
  ERC20: {
    contract: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    decimals: 6,
    confirmations: 12,
  },
};

export type TransferCheck =
  | {
      state: 'found';
      /** USDT that reached our address in this transaction, in cents (USDT = USD 1:1). */
      receivedMinor: number;
      at: Date;
      block: number;
    }
  | { state: 'pending'; note: string }
  | { state: 'failed'; note: string };

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

const hex40 = (topic: string): string => topic.replace(/^0x/, '').slice(-40).toLowerCase();

/** Token base units → USD cents, rounded down. */
export function unitsToCents(units: bigint, decimals: number): number {
  const scale = 10n ** BigInt(decimals - 2);
  return Number(units / scale);
}

export async function checkTransfer(
  cfg: ChainConfig,
  input: { network: Network; txHash: string; address: string },
  fetchFn: FetchFn = fetch,
): Promise<TransferCheck> {
  return input.network === 'TRC20'
    ? checkTron(cfg, input.txHash, input.address, fetchFn)
    : checkEvm(cfg, input.network, input.txHash, input.address, fetchFn);
}

interface TronLog {
  address?: string;
  topics?: string[];
  data?: string;
}
interface TronInfo {
  id?: string;
  blockNumber?: number;
  blockTimeStamp?: number;
  result?: string;
  receipt?: { result?: string };
  log?: TronLog[];
  Error?: string;
}

async function checkTron(
  cfg: ChainConfig,
  txHash: string,
  address: string,
  fetchFn: FetchFn,
): Promise<TransferCheck> {
  const to = tronAddressToHex20(address);
  const contract = tronAddressToHex20(USDT.TRC20.contract);
  if (!to || !contract) return { state: 'failed', note: 'Our Tron wallet address is not valid.' };
  const res = await fetchFn(
    `${cfg.tronApiUrl.replace(/\/$/, '')}/walletsolidity/gettransactioninfobyid`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.tronApiKey ? { 'TRON-PRO-API-KEY': cfg.tronApiKey } : {}),
      },
      body: JSON.stringify({ value: txHash }),
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!res.ok) throw new Error(`TronGrid answered ${String(res.status)}`);
  const info = (await res.json()) as TronInfo;
  if (info.Error) throw new Error(`TronGrid: ${info.Error.slice(0, 200)}`);
  if (!info.id || info.blockNumber === undefined || info.blockTimeStamp === undefined)
    return { state: 'pending', note: 'Not confirmed on the Tron network yet.' };
  if (info.result === 'FAILED' || (info.receipt?.result && info.receipt.result !== 'SUCCESS'))
    return { state: 'failed', note: 'This transaction failed on the Tron network.' };
  let units = 0n;
  for (const log of info.log ?? []) {
    const t = log.topics ?? [];
    if (
      log.address?.toLowerCase() === contract &&
      t[0]?.replace(/^0x/, '').toLowerCase() === TRANSFER_TOPIC &&
      t[2] &&
      hex40(t[2]) === to &&
      log.data
    )
      units += BigInt(`0x${log.data.replace(/^0x/, '') || '0'}`);
  }
  return {
    state: 'found',
    receivedMinor: unitsToCents(units, USDT.TRC20.decimals),
    at: new Date(info.blockTimeStamp),
    block: info.blockNumber,
  };
}

interface EvmReceipt {
  status?: string;
  blockNumber?: string;
  logs?: { address?: string; topics?: string[]; data?: string }[];
}

async function rpc<T>(
  url: string,
  method: string,
  params: unknown[],
  fetchFn: FetchFn,
): Promise<T> {
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`${method} answered ${String(res.status)}`);
  const body = (await res.json()) as { result?: T; error?: { message?: string } };
  if (body.error) throw new Error(`${method}: ${String(body.error.message).slice(0, 200)}`);
  return body.result as T;
}

async function checkEvm(
  cfg: ChainConfig,
  network: 'BEP20' | 'ERC20',
  txHash: string,
  address: string,
  fetchFn: FetchFn,
): Promise<TransferCheck> {
  const spec = USDT[network];
  const chain = network === 'BEP20' ? 'BNB Smart Chain' : 'Ethereum';
  const url = network === 'BEP20' ? cfg.bscRpcUrl : cfg.ethRpcUrl;
  const to = evmAddressToHex20(address);
  if (!to) return { state: 'failed', note: `Our ${chain} wallet address is not valid.` };
  const contract = spec.contract.toLowerCase();

  const receipt = await rpc<EvmReceipt | null>(url, 'eth_getTransactionReceipt', [txHash], fetchFn);
  if (!receipt?.blockNumber) return { state: 'pending', note: `Not found on ${chain} yet.` };
  if (receipt.status !== '0x1')
    return { state: 'failed', note: `This transaction failed on ${chain}.` };
  const block = Number(BigInt(receipt.blockNumber));
  const head = Number(BigInt(await rpc<string>(url, 'eth_blockNumber', [], fetchFn)));
  const confirmations = head - block + 1;
  if (confirmations < spec.confirmations)
    return {
      state: 'pending',
      note: `Waiting for ${chain} confirmations (${String(Math.max(confirmations, 0))} of ${String(spec.confirmations)}).`,
    };
  let units = 0n;
  for (const log of receipt.logs ?? []) {
    const t = log.topics ?? [];
    if (
      log.address?.toLowerCase() === contract &&
      t[0]?.replace(/^0x/, '').toLowerCase() === TRANSFER_TOPIC &&
      t[2] &&
      hex40(t[2]) === to &&
      log.data
    )
      units += BigInt(log.data === '0x' ? '0' : log.data);
  }
  const blk = await rpc<{ timestamp?: string } | null>(
    url,
    'eth_getBlockByNumber',
    [receipt.blockNumber, false],
    fetchFn,
  );
  if (!blk?.timestamp) throw new Error(`${chain} block ${String(block)} has no timestamp`);
  return {
    state: 'found',
    receivedMinor: unitsToCents(units, spec.decimals),
    at: new Date(Number(BigInt(blk.timestamp)) * 1000),
    block,
  };
}

/**
 * The amount an order accepts: up to 1% or USD 1 short (whichever is larger), because some
 * exchanges take their withdrawal fee out of the amount sent.
 */
export function minimumAccepted(expectedMinor: number): number {
  return expectedMinor - Math.max(Math.ceil(expectedMinor / 100), 100);
}

/** Transfers made this long before the order are not accepted for it (clock differences). */
export const ORDER_TIME_GRACE_MS = 15 * 60_000;

export type Verdict = { ok: true } | { ok: false; note: string };

/** Decides whether a transfer found on the chain pays this order. */
export function judgeTransfer(
  found: { receivedMinor: number; at: Date },
  order: { amountMinor: number; createdAt: Date },
): Verdict {
  const usd = (c: number): string => (c / 100).toFixed(2);
  if (found.receivedMinor <= 0)
    return { ok: false, note: 'This transaction did not send USDT to our wallet.' };
  if (found.at.getTime() < order.createdAt.getTime() - ORDER_TIME_GRACE_MS)
    return { ok: false, note: 'This transaction was made before the order was placed.' };
  if (found.receivedMinor < minimumAccepted(order.amountMinor))
    return {
      ok: false,
      note: `Received ${usd(found.receivedMinor)} USDT, but the order is ${usd(order.amountMinor)} USDT.`,
    };
  return { ok: true };
}
