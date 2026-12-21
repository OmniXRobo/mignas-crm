import { z } from 'zod';

/** Every variable the worker reads. Documented in the repo-root .env.example. */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(5),
  REDIS_URL: z.string().min(1),
  WORKER_HEALTH_PORT: z.coerce.number().int().positive().default(4100),
  /** Time zone for nightly schedules (the business runs on Dubai time). */
  SCHEDULE_TIMEZONE: z.string().default('Asia/Dubai'),
  /** Needed to read the WhatsApp token when fetching media. */
  FIELD_ENCRYPTION_KEYS: z.string().min(1).optional(),
  FIELD_ENCRYPTION_ACTIVE_KEY: z.coerce.number().int().positive().optional(),
  META_GRAPH_VERSION: z
    .string()
    .regex(/^v\d+\.\d$/)
    .default('v25.0'),
  META_GRAPH_BASE_URL: z.url().default('https://graph.facebook.com'),
  /**
   * Buffer's GraphQL API and upload service for X posts (ADR 0070). The key is entered per
   * business in Settings; only tests point these addresses elsewhere.
   */
  BUFFER_API_URL: z.url().default('https://api.buffer.com'),
  BUFFER_UPLOADS_URL: z.url().default('https://uploads.buffer.com/uploads'),
  /** Chat files (MinIO). Without these, inbound media stays "not saved yet". */
  S3_ENDPOINT: z.url().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_ACCESS_KEY: z.string().min(1).optional(),
  S3_SECRET_KEY: z.string().min(1).optional(),
  S3_MEDIA_BUCKET: z.string().default('flydesk-media'),
  /** ClamAV clamd; production always sets it (docker-compose.yml). */
  CLAMAV_HOST: z.string().min(1).optional(),
  CLAMAV_PORT: z.coerce.number().int().positive().default(3310),
  /**
   * Firebase service-account key (JSON, or the JSON base64-encoded) for phone-app notifications
   * (ADR 0029). Without it, notifications are off.
   */
  FCM_SERVICE_ACCOUNT: z.string().min(1).optional(),
  /** Blockchain reads for crypto payments (ADR 0031); same variables as the API. */
  TRON_API_URL: z.url().default('https://api.trongrid.io'),
  TRON_API_KEY: z.string().min(1).optional(),
  BSC_RPC_URL: z.url().default('https://bsc-dataseed.bnbchain.org'),
  ETH_RPC_URL: z.url().default('https://ethereum-rpc.publicnode.com'),
  /**
   * Social posts (ADR 0047): the public https address of the API (…/api/v1), from which Instagram
   * fetches post images. Without it Instagram posts fail with that reason.
   */
  PUBLIC_API_URL: z.url({ protocol: /^https$/ }).optional(),
  /** LinkedIn Marketing API version (YYYYMM); supported about a year after release. */
  LINKEDIN_API_VERSION: z
    .string()
    .regex(/^\d{6}$/)
    .default('202605'),
  /** Accepts the API's Nest level names too, so one LOG_LEVEL can serve both. */
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'log', 'info', 'debug', 'verbose'])
    .default('info')
    .transform((v) =>
      v === 'fatal' ? 'error' : v === 'log' ? 'info' : v === 'verbose' ? 'debug' : v,
    ),
});

export type WorkerEnv = z.infer<typeof schema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): WorkerEnv {
  // Compose passes an unset optional variable as "" (e.g. ${FCM_SERVICE_ACCOUNT:-}): treat it as unset.
  const set = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ''));
  const parsed = schema.safeParse(set);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment:\n${lines.join('\n')}`);
  }
  return parsed.data;
}
