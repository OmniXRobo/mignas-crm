import { z } from 'zod';

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

/** Every variable the API reads. Documented in the repo-root .env.example. */
export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  /** Browser origins allowed to call state-changing endpoints (staff app and client portal). */
  STAFF_ORIGIN: z.url(),
  PORTAL_ORIGIN: z.url(),
  /** Account name shown in Google Authenticator next to the user's email. */
  TOTP_ISSUER: z.string().min(1).max(40).default('Mignas CRM'),
  FIELD_ENCRYPTION_KEYS: z.string().min(1),
  FIELD_ENCRYPTION_ACTIVE_KEY: z.coerce.number().int().positive(),
  COOKIE_SECURE: bool.default(true),
  /** Trust X-Forwarded-For from this many proxy hops (Caddy = 1). */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(1),
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default('Mignas <no-reply@mignasllc.com>'),
  OPENAPI_ENABLED: bool.default(false),
  /** Meta Graph API (docs/integrations/meta-whatsapp.md). Only tests point the base URL elsewhere. */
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
  /**
   * Zoom and Google Meet links (docs/integrations/meeting-links.md). Each business enters its own
   * account in Settings; only tests point these addresses elsewhere.
   */
  ZOOM_OAUTH_URL: z.url().default('https://zoom.us/oauth/token'),
  ZOOM_API_BASE_URL: z.url().default('https://api.zoom.us/v2'),
  GOOGLE_TOKEN_URL: z.url().default('https://oauth2.googleapis.com/token'),
  GOOGLE_MEET_BASE_URL: z.url().default('https://meet.googleapis.com/v2'),
  /** LinkedIn Marketing API version (YYYYMM) for social posts and comments (ADR 0047). */
  LINKEDIN_API_VERSION: z
    .string()
    .regex(/^\d{6}$/)
    .default('202605'),
  /** Public address Meta calls for webhooks; defaults to the staff origin, which routes /api. */
  WEBHOOK_BASE_URL: z.url().optional(),
  /**
   * Public address of this API (…/api/v1) that Meta fetches catalogue product photos from
   * (ADR 0063); defaults to the staff origin + /api/v1. Same value as the worker's.
   */
  PUBLIC_API_URL: z.url({ protocol: /^https?$/ }).optional(),
  /** Chat files (MinIO). Without them, sending files shows "not configured". */
  S3_ENDPOINT: z.url().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_ACCESS_KEY: z.string().min(1).optional(),
  S3_SECRET_KEY: z.string().min(1).optional(),
  S3_MEDIA_BUCKET: z.string().default('flydesk-media'),
  /** ClamAV clamd; production always sets it (docker-compose.yml). Uploads fail closed when set. */
  /** Live updates from the worker (ADR 0020). Without it the browser falls back to checking often. */
  REDIS_URL: z.string().min(1).optional(),
  CLAMAV_HOST: z.string().min(1).optional(),
  CLAMAV_PORT: z.coerce.number().int().positive().default(3310),
  /** Converts recorded voice notes to Ogg Opus, the format WhatsApp plays as a voice message. */
  FFMPEG_PATH: z.string().default('ffmpeg'),
  /**
   * WhatsApp calls: ICE servers for the browser, as JSON, e.g.
   * [{"urls":"turn:turn.mignasllc.com:3478","username":"…","credential":"…"}]. Optional: Meta's
   * media servers are public, so most networks connect without one.
   */
  WEBRTC_ICE_SERVERS: z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (!v) return [];
      try {
        return z
          .array(
            z.object({
              urls: z.union([z.string(), z.array(z.string())]),
              username: z.string().optional(),
              credential: z.string().optional(),
            }),
          )
          .parse(JSON.parse(v));
      } catch {
        ctx.addIssue({
          code: 'custom',
          message: 'WEBRTC_ICE_SERVERS must be a JSON list of ICE servers',
        });
        return z.NEVER;
      }
    }),
  /**
   * Blockchain reads for crypto payments (ADR 0031, docs/integrations/crypto-payments.md). Public
   * endpoints by default; a TronGrid API key (free at trongrid.io) avoids its tight keyless limits.
   */
  TRON_API_URL: z.url().default('https://api.trongrid.io'),
  TRON_API_KEY: z
    .string()
    .optional()
    .transform((v) => v || undefined),
  BSC_RPC_URL: z.url().default('https://bsc-dataseed.bnbchain.org'),
  ETH_RPC_URL: z.url().default('https://ethereum-rpc.publicnode.com'),
  /**
   * Company email (ADR 0065). Test-only switches: allow a mail server on a private address, and
   * accept its self-signed certificate. Both are refused in production.
   */
  MAIL_ALLOW_PRIVATE_HOSTS: bool.default(false),
  MAIL_TLS_REJECT_UNAUTHORIZED: bool.default(true),
  /** Test-only switch. */
  RATE_LIMIT_DISABLED: bool.default(false),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'log', 'debug', 'verbose']).default('log'),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment:\n${lines.join('\n')}`);
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.RATE_LIMIT_DISABLED) {
    throw new Error('RATE_LIMIT_DISABLED must not be set in production');
  }
  if (
    parsed.data.NODE_ENV === 'production' &&
    (parsed.data.MAIL_ALLOW_PRIVATE_HOSTS || !parsed.data.MAIL_TLS_REJECT_UNAUTHORIZED)
  ) {
    throw new Error(
      'MAIL_ALLOW_PRIVATE_HOSTS and MAIL_TLS_REJECT_UNAUTHORIZED=false must not be set in production',
    );
  }
  if (parsed.data.NODE_ENV === 'production' && !parsed.data.COOKIE_SECURE) {
    throw new Error('COOKIE_SECURE must be true in production');
  }
  return parsed.data;
}

export const ENV = Symbol('ENV');
