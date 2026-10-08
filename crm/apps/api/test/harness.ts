import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent.js';
import { inject } from 'vitest';
import { hotp, base32Decode, timeStep } from '../src/auth/totp.js';

export const STAFF_ORIGIN = 'http://crm.demo.test';
export const PORTAL_ORIGIN = 'http://my.demo.test';

export function applyTestEnv(overrides: Record<string, string | undefined> = {}): void {
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: inject('databaseUrl'),
    STAFF_ORIGIN,
    PORTAL_ORIGIN,
    FIELD_ENCRYPTION_KEYS: `1:${inject('encryptionKey')}`,
    FIELD_ENCRYPTION_ACTIVE_KEY: '1',
    COOKIE_SECURE: 'false',
    TRUST_PROXY_HOPS: '0',
    SMTP_URL: inject('smtpUrl'),
    RATE_LIMIT_DISABLED: 'true',
    S3_ENDPOINT: inject('s3Endpoint'),
    S3_ACCESS_KEY: 'flydesk-test',
    S3_SECRET_KEY: 'flydesk-test-secret',
    S3_MEDIA_BUCKET: 'flydesk-media',
  });
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) Reflect.deleteProperty(process.env, k);
    else process.env[k] = v;
  }
}

export type Agent = TestAgent;

/** A browser-like client: keeps cookies and sends our Origin on every request. */
export function browser(app: INestApplication, origin = STAFF_ORIGIN): Agent {
  return request.agent(server(app)).set('Origin', origin);
}

/** Current TOTP code for a base32 secret, optionally a few steps ahead (avoids replay rejection). */
export function totpCode(secretBase32: string, stepsAhead = 0): string {
  return hotp(base32Decode(secretBase32), timeStep(Date.now()) + BigInt(stepsAhead));
}

export interface SignedInStaff {
  agent: Agent;
  secret: string;
  /** The exact code used to confirm enrolment (for replay tests). */
  enrollCode: string;
  /** Trusted-device token issued to this browser. */
  deviceToken: string;
}

/** Password + first-time TOTP enrolment, leaving an active session. */
export async function signInAndEnroll(
  app: INestApplication,
  email: string,
  password: string,
): Promise<SignedInStaff> {
  const agent = browser(app);
  const login = await agent.post('/api/v1/auth/login').send({ email, password }).expect(200);
  if ((login.body as { next: string }).next !== 'enroll')
    throw new Error(`expected enroll, got ${JSON.stringify(login.body)}`);
  const setup = await agent.post('/api/v1/auth/mfa/totp/setup').expect(200);
  const secret = (setup.body as { secretBase32: string }).secretBase32;
  const enrollCode = totpCode(secret);
  const confirm = await agent
    .post('/api/v1/auth/mfa/totp/confirm')
    .send({ code: enrollCode })
    .expect(204);
  return {
    agent,
    secret,
    enrollCode,
    deviceToken: cookieValue(confirm.headers['set-cookie'], 'fd_dev'),
  };
}

export function cookieValue(setCookie: string[] | string | undefined, name: string): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const hit = list.find((c) => c.startsWith(`${name}=`));
  if (!hit) throw new Error(`cookie ${name} not set`);
  return hit.slice(name.length + 1).split(';')[0] ?? '';
}

/** Typed accessor: Nest types getHttpServer() as any. */
export function server(app: INestApplication): Server {
  return app.getHttpServer() as Server;
}
