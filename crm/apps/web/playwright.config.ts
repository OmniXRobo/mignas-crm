import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests run against a live stack: API on :4000 (with Mailpit for email) and this app on
 * :3000. See docs/RUNBOOK.md "Running the end-to-end tests". The portal is served at my.localhost.
 */
const executablePath = process.env.PW_CHROMIUM_PATH;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // Authenticator codes are single use per 30 s step, so some tests wait for the next step.
  timeout: 120_000,
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
