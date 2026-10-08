import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { applyTestEnv, browser, server } from './harness.js';

/** A fresh server runs migrations before the seed; the API must boot and say what is missing. */
let app: INestApplication;

beforeAll(async () => {
  applyTestEnv({ DATABASE_URL: inject('unseededDatabaseUrl') });
  app = await createApp({ logger: false });
  await app.init();
});

afterAll(async () => {
  await app.close();
});

describe('unseeded database', () => {
  it('stays alive but reports not ready', async () => {
    await request(server(app)).get('/api/v1/health').expect(200, { status: 'ok' });
    const ready = await request(server(app)).get('/api/v1/health/ready').expect(503);
    expect((ready.body as { detail: string }).detail).toMatch(/seed/i);
  });

  it('answers sign-in with a not-configured problem instead of crashing', async () => {
    const res = await browser(app)
      .post('/api/v1/auth/login')
      .send({ email: 'founder@demo.test', password: 'correct horse battery' })
      .expect(503);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
  });
});
