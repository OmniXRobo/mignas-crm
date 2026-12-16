import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * SSRF guard for the company mail server (ADR 0063): the API only ever opens IMAP and SMTP
 * connections to public addresses. The name is resolved once and the connection goes to that
 * address (TLS still checks the certificate against the name), so DNS cannot be switched to an
 * internal address between the check and the connection.
 */
const PRIVATE_V4 = new BlockList();
const PRIVATE_V6 = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  PRIVATE_V4.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  PRIVATE_V6.addSubnet(net, bits, 'ipv6');

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  if (family === 4) return PRIVATE_V4.check(address, 'ipv4');
  // IPv4-mapped (::ffff:a.b.c.d): judged by the IPv4 address it carries. Kept in separate lists
  // because a v6 rule for ::ffff:0:0/96 would also match every plain IPv4 address.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return PRIVATE_V4.check(mapped, 'ipv4');
  if (/^::ffff:/i.test(address)) return true;
  return PRIVATE_V6.check(address, 'ipv6');
}

export class MailHostError extends Error {}

/** The address to connect to for `host`, refusing private, loopback and reserved ones. */
export async function resolveMailHost(host: string, allowPrivate: boolean): Promise<string> {
  let addresses: { address: string }[];
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new MailHostError(`The server name ${host} could not be found.`);
  }
  const first = addresses[0];
  if (!first) throw new MailHostError(`The server name ${host} could not be found.`);
  if (!allowPrivate && addresses.some((a) => isPrivateAddress(a.address)))
    throw new MailHostError(`${host} points to a private address, which is not allowed.`);
  return first.address;
}
