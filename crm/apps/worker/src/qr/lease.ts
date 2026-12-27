import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { QR_LEASE_KEY } from '@flydesk/shared';

const TTL_MS = 20_000;
const RENEW = `if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`;
const RELEASE = `if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1]) else return 0 end`;

/**
 * Only one gateway may hold the phones' sessions: two at once would log each other out and damage
 * the encryption keys. The key also tells the staff app that the service runs.
 */
export class Lease {
  private readonly token = randomUUID();
  private until = 0;

  constructor(
    private readonly redis: Redis,
    private readonly key = QR_LEASE_KEY,
  ) {}

  /** Takes or renews it. When Redis is down, a held lease lasts until it would have run out. */
  async hold(): Promise<boolean> {
    const at = Date.now();
    try {
      const mine =
        this.until > 0 && Number(await this.redis.eval(RENEW, 1, this.key, this.token, TTL_MS));
      const got = mine
        ? true
        : (await this.redis.set(this.key, this.token, 'PX', TTL_MS, 'NX')) === 'OK';
      this.until = got ? at + TTL_MS : 0;
    } catch {
      // Judged by the clock below.
    }
    return Date.now() < this.until - 2_000;
  }

  async release(): Promise<void> {
    if (!this.until) return;
    this.until = 0;
    await this.redis.eval(RELEASE, 1, this.key, this.token).catch(() => undefined);
  }
}
