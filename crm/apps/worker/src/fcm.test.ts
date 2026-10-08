import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FcmClient, fcmBody, parseServiceAccount, type PushMessage } from './fcm.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const key = {
  type: 'service_account',
  project_id: 'demo-crm-test',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  client_email: 'push@demo-crm-test.iam.gserviceaccount.com',
  token_uri: 'https://oauth2.googleapis.com/token',
};
const message: PushMessage = {
  token: 'device-token',
  platform: 'android',
  title: 'Ravi Kumar',
  body: 'Hello',
  tag: 'chat-1',
  data: { conversationId: 'chat-1', url: '/inbox?c=chat-1' },
};

describe('Firebase service account', () => {
  it('reads the downloaded JSON key as is or base64-encoded', () => {
    const json = JSON.stringify(key);
    expect(parseServiceAccount(json).project_id).toBe('demo-crm-test');
    expect(parseServiceAccount(Buffer.from(json).toString('base64')).client_email).toBe(
      key.client_email,
    );
    expect(() => parseServiceAccount('{"type":"user"}')).toThrow();
  });
});

describe('FCM v1 send', () => {
  it('signs a JWT for the messaging scope, reuses the token and posts the message', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = ((url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url === key.token_uri)
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: 'ya29.x', expires_in: 3600 })),
        );
      return Promise.resolve(new Response('{"name":"projects/demo-crm-test/messages/1"}'));
    }) as unknown as typeof fetch;
    const client = new FcmClient(parseServiceAccount(JSON.stringify(key)), fake);
    expect(await client.send(message)).toBe('sent');
    expect(await client.send(message)).toBe('sent');
    expect(calls.map((c) => c.url)).toEqual([
      key.token_uri,
      'https://fcm.googleapis.com/v1/projects/demo-crm-test/messages:send',
      'https://fcm.googleapis.com/v1/projects/demo-crm-test/messages:send',
    ]);

    const form = calls[0]?.init.body as URLSearchParams;
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [h, c, sig] = (form.get('assertion') ?? '').split('.');
    const claims = JSON.parse(Buffer.from(c ?? '', 'base64url').toString()) as Record<
      string,
      unknown
    >;
    expect(claims).toMatchObject({
      iss: key.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: key.token_uri,
    });
    expect(
      verify(
        'RSA-SHA256',
        Buffer.from(`${h}.${c}`),
        publicKey,
        Buffer.from(sig ?? '', 'base64url'),
      ),
    ).toBe(true);
    expect((calls[1]?.init.headers as Record<string, string>).authorization).toBe('Bearer ya29.x');
    expect(JSON.parse(calls[1]?.init.body as string)).toEqual(fcmBody(message));
  });

  it('reports a token Firebase no longer knows, and throws on other errors', async () => {
    let status = 404;
    const errors: Record<number, string> = {
      404: '{"error":{"status":"NOT_FOUND","details":[{"errorCode":"UNREGISTERED"}]}}',
      503: '{"error":{"status":"UNAVAILABLE"}}',
    };
    const fake = ((url: string) =>
      Promise.resolve(
        url === key.token_uri
          ? new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }))
          : new Response(errors[status], { status }),
      )) as unknown as typeof fetch;
    const client = new FcmClient(parseServiceAccount(JSON.stringify(key)), fake);
    expect(await client.send(message)).toBe('invalid_token');
    status = 503;
    await expect(client.send(message)).rejects.toThrow(/503/);
  });

  it('asks Android for the sound channel and iOS for the default sound', () => {
    const body = fcmBody(message) as {
      message: {
        android: { priority: string; notification: Record<string, unknown> };
        apns: { payload: { aps: Record<string, unknown> } };
      };
    };
    expect(body.message.android.priority).toBe('HIGH');
    expect(body.message.android.notification).toMatchObject({
      channel_id: 'chats',
      sound: 'default',
      tag: 'chat-1',
    });
    expect(body.message.apns.payload.aps).toMatchObject({ sound: 'default' });
  });
});
