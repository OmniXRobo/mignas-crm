import { createSign } from 'node:crypto';
import { z } from 'zod';

/**
 * Firebase Cloud Messaging HTTP v1 (docs/integrations/firebase-fcm.md). Authenticates with the
 * service account's own key (OAuth 2.0 JWT bearer grant), so no Google SDK is needed.
 */
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const FCM_BASE = 'https://fcm.googleapis.com/v1';

const serviceAccountSchema = z.object({
  type: z.literal('service_account'),
  project_id: z.string().min(1),
  private_key: z.string().min(1),
  client_email: z.email(),
  token_uri: z.url().default('https://oauth2.googleapis.com/token'),
});
export type ServiceAccount = z.infer<typeof serviceAccountSchema>;

/** Accepts the downloaded JSON key as is, or base64-encoded (easier in a .env file). */
export function parseServiceAccount(raw: string): ServiceAccount {
  const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
  return serviceAccountSchema.parse(JSON.parse(text));
}

export interface PushMessage {
  token: string;
  platform: 'android' | 'ios';
  title: string;
  body: string;
  /** Same chat → same tag: a newer notification replaces the older one, like WhatsApp. */
  tag: string;
  data: Record<string, string>;
}

export type SendResult = 'sent' | 'invalid_token' | 'failed';

export interface PushSender {
  send(message: PushMessage): Promise<SendResult>;
}

/** The FCM v1 request body for one notification. Exported for tests. */
export function fcmBody(m: PushMessage): unknown {
  return {
    message: {
      token: m.token,
      notification: { title: m.title, body: m.body },
      data: m.data,
      android: {
        priority: 'HIGH',
        collapse_key: m.tag,
        notification: {
          // Created by the app with sound and vibration (MainActivity).
          channel_id: 'chats',
          sound: 'default',
          tag: m.tag,
          color: '#008069',
          icon: 'ic_stat_notify',
          default_vibrate_timings: true,
          notification_priority: 'PRIORITY_HIGH',
        },
      },
      apns: {
        headers: { 'apns-priority': '10', 'apns-collapse-id': m.tag.slice(0, 64) },
        payload: { aps: { sound: 'default', 'thread-id': m.tag } },
      },
    },
  };
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

export class FcmClient implements PushSender {
  private accessToken: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly account: ServiceAccount,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  get projectId(): string {
    return this.account.project_id;
  }

  private async token(): Promise<string> {
    const now = Date.now();
    if (this.accessToken && this.accessToken.expiresAt - 60_000 > now)
      return this.accessToken.value;
    const iat = Math.floor(now / 1000);
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64url(
      JSON.stringify({
        iss: this.account.client_email,
        scope: FCM_SCOPE,
        aud: this.account.token_uri,
        iat,
        exp: iat + 3600,
      }),
    );
    const signer = createSign('RSA-SHA256');
    signer.update(`${header}.${claims}`);
    const assertion = `${header}.${claims}.${b64url(signer.sign(this.account.private_key))}`;
    const res = await this.fetchImpl(this.account.token_uri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
    });
    if (!res.ok) throw new Error(`Google token request failed: ${res.status} ${await res.text()}`);
    const json = (await res.json()) as { access_token: string; expires_in: number };
    this.accessToken = { value: json.access_token, expiresAt: now + json.expires_in * 1000 };
    return json.access_token;
  }

  async send(m: PushMessage): Promise<SendResult> {
    const res = await this.fetchImpl(
      `${FCM_BASE}/projects/${this.account.project_id}/messages:send`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${await this.token()}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(fcmBody(m)),
      },
    );
    if (res.ok) return 'sent';
    const text = await res.text();
    // 404 / UNREGISTERED: the app was uninstalled or the token rotated.
    if (res.status === 404 || text.includes('UNREGISTERED')) return 'invalid_token';
    if (res.status === 400 && /registration token/i.test(text)) return 'invalid_token';
    if (res.status === 401) this.accessToken = null;
    throw new Error(`FCM send failed: ${res.status} ${text.slice(0, 300)}`);
  }
}
