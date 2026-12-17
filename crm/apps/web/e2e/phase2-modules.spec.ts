import { expect, type Page, test } from '@playwright/test';
import { freshCode, loadFounder, signInPassword } from './helpers';

/**
 * Home shortcuts and the optional EA store module (ADR 0036). Runs after phase0 and phase1 on the
 * same database and leaves the store switched on, as the seed has it.
 */
test.describe.configure({ mode: 'serial' });

async function signInFounder(page: Page) {
  const f = loadFounder();
  await signInPassword(page, f.email, f.password);
  await page.getByLabel(/6-digit code/i).fill(await freshCode(f.secret));
  await expect(page.getByRole('heading', { name: /welcome/i })).toBeVisible();
}

async function setStore(page: Page, enabled: boolean) {
  const res = await page.request.patch('/api/v1/feature-flags/module.ea_store', {
    headers: { Origin: new URL(page.url()).origin },
    data: { enabled },
  });
  expect(res.status()).toBe(204);
}

test('every Home shortcut says what its page is for', async ({ page }) => {
  await signInFounder(page);
  const cards = page.getByRole('region', { name: 'Go to' }).getByRole('link');
  await expect(cards.first()).toBeVisible();
  // A page without its own line used to show the word "home" under its name.
  for (const card of await cards.all()) {
    const text = (await card.locator('p').nth(1).innerText()).trim();
    expect(text.length).toBeGreaterThan(10);
  }
});

test('with the store switched off its pages are not found', async ({ page }) => {
  await signInFounder(page);
  await setStore(page, false);
  try {
    // The web app re-reads the switched-on modules every 30 seconds.
    await expect(async () => {
      await page.goto('/store/settings');
      await expect(page.getByText('This page could not be found.')).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 60_000, intervals: [3000] });
    for (const path of ['/store', '/store/payments', '/store/licences', '/store/accounts']) {
      await page.goto(path);
      await expect(page.getByText('This page could not be found.')).toBeVisible();
    }
    await page.goto('/');
    await expect(
      page.getByRole('navigation').first().getByRole('link', { name: 'EAs' }),
    ).toHaveCount(0);
  } finally {
    await setStore(page, true);
  }
  await expect(async () => {
    await page.goto('/store');
    await expect(page.getByText('This page could not be found.')).toHaveCount(0, { timeout: 2000 });
  }).toPass({ timeout: 60_000, intervals: [3000] });
});

test('the client board opens as a wall screen with big status filters', async ({ page }) => {
  await signInFounder(page);
  await page.goto('/board');
  await page.getByRole('link', { name: 'Wall screen' }).click();
  await expect(page).toHaveURL(/\/board\/wall$/);
  await expect(page.getByRole('heading', { name: 'Client status' })).toBeVisible();
  const filters = page.getByRole('group', { name: 'Filter by status' });
  await expect(filters.getByRole('button', { name: /^All/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: 'Wall screen settings' }).click();
  await expect(page.getByText('Client details on the cards')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'Back to the client board' }).click();
  await expect(page).toHaveURL(/\/board$/);
});
