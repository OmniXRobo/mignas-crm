import { createServer } from 'node:http';
import { createPrismaClient, parseKeyring } from '@flydesk/db';
import { ObjectStore } from '@flydesk/inbox';
import { LIVE_CHANNEL, type LiveEvent, type LiveTopic } from '@flydesk/shared';
import { Redis } from 'ioredis';
import { loadEnv } from './env.js';
import { createLog } from './log.js';
import { baileysFactory } from './qr/baileys-socket.js';
import { QrGateway } from './qr/gateway.js';
import { Lease } from './qr/lease.js';

/**
 * The QR WhatsApp gateway (ADR 0073): the same image as the worker, started with
 * `node dist/qr-main.js`. It is its own process so a deploy or crash of the ordinary worker does
 * not drop the consultants' phones, and so its unofficial client stays away from everything else.
 */
const env = loadEnv();
const log = createLog(env.LOG_LEVEL, 'whatsapp-qr');
if (!env.FIELD_ENCRYPTION_KEYS || !env.FIELD_ENCRYPTION_ACTIVE_KEY)
  throw new Error('FIELD_ENCRYPTION_KEYS and FIELD_ENCRYPTION_ACTIVE_KEY are required');

const prisma = createPrismaClient({
  connectionString: env.DATABASE_URL,
  max: env.DATABASE_POOL_MAX,
});
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
redis.on('error', (e: Error) => {
  log.warn('redis', { error: e.message });
});

const storage = env.S3_ENDPOINT && env.S3_ACCESS_KEY && env.S3_SECRET_KEY;
if (!storage) log.warn('chat files off: S3_* not set');
else if (!env.CLAMAV_HOST) log.warn('chat files are stored without a virus scan: CLAMAV_HOST');

const gateway = new QrGateway({
  prisma,
  keyring: parseKeyring(env.FIELD_ENCRYPTION_KEYS, env.FIELD_ENCRYPTION_ACTIVE_KEY),
  connect: baileysFactory(log),
  media:
    env.S3_ENDPOINT && env.S3_ACCESS_KEY && env.S3_SECRET_KEY
      ? {
          store: new ObjectStore({
            endpoint: env.S3_ENDPOINT,
            region: env.S3_REGION,
            accessKey: env.S3_ACCESS_KEY,
            secretKey: env.S3_SECRET_KEY,
            bucket: env.S3_MEDIA_BUCKET,
          }),
          clamav: env.CLAMAV_HOST ? { host: env.CLAMAV_HOST, port: env.CLAMAV_PORT } : null,
        }
      : null,
  live: (topics: LiveTopic[]) => {
    redis
      .publish(LIVE_CHANNEL, JSON.stringify({ topics } satisfies LiveEvent))
      .catch(() => undefined);
  },
  log,
});
const lease = new Lease(redis);

let holding = false;
let lastRound = 0;
let stopping = false;
let timer: NodeJS.Timeout | undefined;

/** Renewed on its own clock, so a slow round never lets a second gateway in. */
async function renew(): Promise<void> {
  const held = await lease.hold();
  if (held !== holding) log.info(held ? 'gateway active' : 'gateway standing by');
  const lost = holding && !held;
  holding = held;
  if (lost) await gateway.release();
}

const renewing = setInterval(() => void renew(), 5_000);

async function round(): Promise<void> {
  try {
    if (holding) await gateway.tick();
    lastRound = Date.now();
  } catch (e) {
    log.error('gateway round failed', { error: String(e) });
  }
  if (!stopping) timer = setTimeout(() => void round(), 1_000);
}

const health = createServer((req, res) => {
  const ok = Date.now() - lastRound < 120_000;
  res.writeHead(req.url === '/health' ? (ok ? 200 : 503) : 404, {
    'content-type': 'application/json',
  });
  res.end(
    JSON.stringify({
      status: ok ? 'ok' : 'error',
      active: holding,
      phones: [...gateway.connections.values()].filter((c) => c.open).length,
    }),
  );
}).listen(env.WORKER_HEALTH_PORT);

async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  log.info('stopping', { signal });
  clearTimeout(timer);
  clearInterval(renewing);
  health.close();
  await gateway.stop();
  await lease.release();
  redis.disconnect();
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
// The library can reject outside our calls (a socket dying mid-query); one phone's trouble must
// not take the others down.
process.on('unhandledRejection', (e) => {
  log.error('unhandled rejection', { error: String(e) });
});

await renew();
await round();
log.info('whatsapp qr gateway started');
