import { describe, expect, it } from 'vitest';
import { loadEnv } from './env.js';

describe('loadEnv', () => {
  it('treats an empty optional variable as unset, as compose passes it', () => {
    const env = loadEnv({
      DATABASE_URL: 'postgres://x',
      REDIS_URL: 'redis://x',
      FCM_SERVICE_ACCOUNT: '',
      CLAMAV_HOST: '',
    });
    expect(env.FCM_SERVICE_ACCOUNT).toBeUndefined();
    expect(env.CLAMAV_HOST).toBeUndefined();
  });

  it('still requires the database', () => {
    expect(() => loadEnv({ DATABASE_URL: '', REDIS_URL: 'redis://x' })).toThrow(/DATABASE_URL/);
  });
});
