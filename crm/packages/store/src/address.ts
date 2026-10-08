import { createHash } from 'node:crypto';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

const sha = (b: Uint8Array): Buffer => createHash('sha256').update(b).digest();

function base58Decode(s: string): Uint8Array | null {
  let n = 0n;
  for (const ch of s) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) return null;
    n = n * 58n + BigInt(v);
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const ch of s) {
    if (ch !== '1') break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

/**
 * A Tron address ("T…", Base58Check of 0x41 + 20 bytes) as the 20-byte hex that appears in
 * TRC20 Transfer event topics. Null when the address or its checksum is wrong.
 */
export function tronAddressToHex20(address: string): string | null {
  const raw = base58Decode(address.trim());
  if (!raw || raw.length !== 25 || raw[0] !== 0x41) return null;
  const body = raw.subarray(0, 21);
  const check = sha(sha(body)).subarray(0, 4);
  if (!check.equals(Buffer.from(raw.subarray(21)))) return null;
  return Buffer.from(raw.subarray(1, 21)).toString('hex');
}

/** An EVM address (BEP20/ERC20) as lower-case 20-byte hex, or null when malformed. */
export function evmAddressToHex20(address: string): string | null {
  const a = address.trim();
  return /^0x[0-9a-fA-F]{40}$/.test(a) ? a.slice(2).toLowerCase() : null;
}

export type Network = 'TRC20' | 'BEP20' | 'ERC20';
export const NETWORKS: readonly Network[] = ['TRC20', 'BEP20', 'ERC20'];

/** Checks a wallet address belongs to the network it is listed under. */
export function addressValid(network: Network, address: string): boolean {
  return network === 'TRC20'
    ? tronAddressToHex20(address) !== null
    : evmAddressToHex20(address) !== null;
}

/** Transaction ids: 64 hex chars on Tron, 0x + 64 hex on EVM chains. Normalized for storage. */
export function normalizeTxHash(network: Network, txHash: string): string | null {
  const t = txHash.trim();
  if (network === 'TRC20') {
    const h = t.replace(/^0x/i, '');
    return /^[0-9a-fA-F]{64}$/.test(h) ? h.toLowerCase() : null;
  }
  const h = t.startsWith('0x') || t.startsWith('0X') ? t.slice(2) : t;
  return /^[0-9a-fA-F]{64}$/.test(h) ? `0x${h.toLowerCase()}` : null;
}

/** Where a client (or staff) can look the transaction up themselves. */
export function explorerTxUrl(network: Network, txHash: string): string {
  switch (network) {
    case 'TRC20':
      return `https://tronscan.org/#/transaction/${txHash}`;
    case 'BEP20':
      return `https://bscscan.com/tx/${txHash}`;
    case 'ERC20':
      return `https://etherscan.io/tx/${txHash}`;
  }
}
