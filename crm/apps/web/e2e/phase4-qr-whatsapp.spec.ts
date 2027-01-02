import { expect, type Page, test } from '@playwright/test';
import { expectAccessible, freshCode, loadFounder, shot, signInPassword } from './helpers';

/**
 * Consultants' WhatsApp by QR code (ADR 0073), the Founder's side. Runs after phase0.spec.ts on the
 * same database, without the gateway: the screen must say that the service is not running.
 */
async function signInFounder(page: Page) {
  const f = loadFounder();
  await signInPassword(page, f.email, f.password);
  await page.getByLabel(/6-digit code/i).fill(await freshCode(f.secret));
  await expect(page.getByRole('heading', { name: /welcome/i })).toBeVisible();
}

test('QR numbers stay off until the Founder accepts the risk', async ({ page }) => {
  await signInFounder(page);
  await page.goto('/settings/whatsapp');
  await expect(page.getByRole('heading', { name: 'Consultant WhatsApp (QR)' })).toBeVisible();
  await expect(page.getByText('This is not an official WhatsApp connection')).toBeVisible();
  const enable = page.getByRole('switch', { name: 'Allow linking by QR code' });
  await expect(enable).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Link a number' })).toHaveCount(0);
  await page.getByRole('checkbox', { name: /I understand that WhatsApp may block/ }).check();
  await enable.click();
  // Exact: for a moment the toast is also read out as "Notification Linking by …".
  await expect(page.getByText('Linking by QR code is on.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Link a number' })).toBeVisible();
  const older = page.getByRole('switch', { name: 'Copy older chats when a phone is linked' });
  await expect(older).toBeChecked();
  await expect(page.getByText(/private ones and older ones too/)).toBeVisible();
  await older.click();
  await expect(older).not.toBeChecked();
  await expect(page.getByText(/private ones and older ones too/)).toHaveCount(0);
  await older.click();
  await expect(older).toBeChecked();
  await shot(page, 'qr-whatsapp-setup-light-en');
  await expectAccessible(page);
});
