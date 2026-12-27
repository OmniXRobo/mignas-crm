import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { LIVE_CHANNEL, type LiveEvent, type LiveTopic, QR_LEASE_KEY } from '@flydesk/shared';
import { Redis } from 'ioredis';
import { ENV, type Env } from '../config/env.js';

type Listener = (topics: LiveTopic[]) => void;

const TOPICS: ReadonlySet<string> = new Set<LiveTopic>(['inbox', 'calls', 'typing', 'social']);

/** How long "is replying" lasts after the last keystroke ping. */
export const TYPING_TTL_MS = 6_000;

/**
 * Live updates (ADR 0020). Changes made through this API and by the worker (new WhatsApp
 * messages, ticks, calls) are published on Redis; every API instance passes them to the browsers
 * it holds open. Without Redis only this instance's own changes are passed on.
 */
@Injectable()
export class LiveService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Live');
  private readonly listeners = new Set<Listener>();
  /** Without Redis: chat id → user id → expiry (ms). */
  private readonly typingLocal = new Map<string, Map<string, number>>();
  private pub: Redis | null = null;
  private sub: Redis | null = null;

  constructor(@Inject(ENV) private readonly env: Env) {}

  async onModuleInit(): Promise<void> {
    if (!this.env.REDIS_URL) {
      this.log.warn('REDIS_URL not set: live updates from the worker are off');
      return;
    }
    // Lazy, with retries forever: a Redis restart only pauses live updates.
    const options = { lazyConnect: true, maxRetriesPerRequest: 1, enableOfflineQueue: false };
    this.pub = new Redis(this.env.REDIS_URL, options);
    this.sub = new Redis(this.env.REDIS_URL, { ...options, enableOfflineQueue: true });
    for (const c of [this.pub, this.sub])
      c.on('error', (e: Error) => {
        this.log.warn(`redis: ${e.message}`);
      });
    this.sub.on('message', (_channel: string, raw: string) => {
      this.deliver(raw);
    });
    try {
      await Promise.all([this.pub.connect(), this.sub.connect()]);
      await this.sub.subscribe(LIVE_CHANNEL);
    } catch (e) {
      this.log.warn(`redis not reachable yet: ${String(e)}`);
    }
  }

  onModuleDestroy(): void {
    this.pub?.disconnect();
    this.sub?.disconnect();
  }

  get connected(): boolean {
    return this.sub?.status === 'ready';
  }

  listen(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  get listening(): number {
    return this.listeners.size;
  }

  /** Never throws: a change must not fail because live updates are down. */
  publish(topics: LiveTopic[]): void {
    const raw = JSON.stringify({ topics } satisfies LiveEvent);
    if (this.pub?.status === 'ready' && this.sub?.status === 'ready') {
      this.pub.publish(LIVE_CHANNEL, raw).catch(() => {
        this.deliver(raw);
      });
      return;
    }
    this.deliver(raw);
  }

  /** Whether the QR WhatsApp gateway (ADR 0073) is up: it renews this key while it runs. */
  async gatewayRunning(): Promise<boolean> {
    if (this.pub?.status !== 'ready') return false;
    return this.pub.exists(QR_LEASE_KEY).then(Boolean, () => false);
  }

  /** Marks a colleague as writing in a chat, shared across API instances through Redis. */
  async setTyping(conversationId: string, userId: string): Promise<void> {
    const until = Date.now() + TYPING_TTL_MS;
    const key = `flydesk:typing:${conversationId}`;
    if (this.pub?.status === 'ready') {
      try {
        await this.pub.multi().hset(key, userId, String(until)).pexpire(key, TYPING_TTL_MS).exec();
        return;
      } catch {
        // Falls through to this instance's memory.
      }
    }
    const m = this.typingLocal.get(conversationId) ?? new Map<string, number>();
    m.set(userId, until);
    this.typingLocal.set(conversationId, m);
  }

  /** Ids of colleagues still writing in a chat. */
  async typing(conversationId: string): Promise<string[]> {
    const now = Date.now();
    let entries: [string, number][] = [];
    if (this.pub?.status === 'ready') {
      try {
        const raw = await this.pub.hgetall(`flydesk:typing:${conversationId}`);
        entries = Object.entries(raw).map(([k, v]) => [k, Number(v)]);
      } catch {
        entries = [];
      }
    }
    const local = this.typingLocal.get(conversationId);
    for (const [k, v] of local ?? []) {
      if (v > now) entries.push([k, v]);
      else local?.delete(k);
    }
    if (local && !local.size) this.typingLocal.delete(conversationId);
    return [...new Set(entries.filter(([, until]) => until > now).map(([id]) => id))];
  }

  private deliver(raw: string): void {
    let topics: LiveTopic[];
    try {
      const e = JSON.parse(raw) as Partial<LiveEvent>;
      topics = (Array.isArray(e.topics) ? e.topics : []).filter((t): t is LiveTopic =>
        TOPICS.has(t),
      );
    } catch {
      return;
    }
    if (!topics.length) return;
    for (const fn of this.listeners) fn(topics);
  }
}
