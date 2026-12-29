import { expect, type Page, test } from '@playwright/test';
import { expectAccessible, freshCode, loadFounder, signInPassword } from './helpers';

/**
 * Social media management, simplified (ADR 0061): its screens, groups imported from a platform
 * export with a preview, a manual post with a photo, a daily schedule in Dubai time, and the
 * schedule and its history. Runs after phase0 on the same database.
 */
test.describe.configure({ mode: 'serial' });

async function signInFounder(page: Page) {
  const f = loadFounder();
  await signInPassword(page, f.email, f.password);
  await page.getByLabel(/6-digit code/i).fill(await freshCode(f.secret));
  await expect(page.getByRole('heading', { name: /welcome/i })).toBeVisible();
}

const RUN = String(Date.now()).slice(-6);

/** The shape of Facebook's "Download your information" groups file: names, nested, no links. */
const EXPORT = JSON.stringify({
  groups_joined_v2: [
    {
      title: `You became a member of Dubai Restaurant Owners ${RUN}`,
      timestamp: 1765000000,
      data: [{ name: `Dubai Restaurant Owners ${RUN}` }],
    },
    {
      title: `You became a member of UAE Business Sales ${RUN}`,
      timestamp: 1765000100,
      data: [{ name: `UAE Business Sales ${RUN}` }],
    },
  ],
});

/** A 1×1 PNG photo. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test('the screens, groups from an export, and a daily post', async ({ page }) => {
  await signInFounder(page);
  await page.goto('/social/manage?tab=accounts');
  const tabs = page.getByRole('tablist', { name: 'Social media' }).getByRole('tab');
  await expect(tabs).toHaveText([
    'Connected Accounts',
    'Content Library',
    'Create Post',
    'Scheduled Posts',
    'Publishing History',
    'Report',
  ]);
  await expect(page.getByRole('heading', { name: 'Connected accounts' })).toBeVisible();
  await expectAccessible(page);

  // Import JSON File: a preview first, then save.
  await page.getByRole('button', { name: 'Import JSON File' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import groups' });
  await dialog.getByLabel('File', { exact: true }).setInputFiles({
    name: 'group_membership_activity.json',
    mimeType: 'application/json',
    buffer: Buffer.from(EXPORT),
  });
  await expect(dialog.getByText(/2 groups found: 2 new/)).toBeVisible();
  await expect(dialog.getByText(`Dubai Restaurant Owners ${RUN}`)).toBeVisible();
  await dialog.getByRole('button', { name: 'Save 2 groups' }).click();
  await expect(dialog.getByText(/Saved: 2 new/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText(`UAE Business Sales ${RUN}`)).toBeVisible();

  // A file that is not JSON says what is wrong.
  await page.getByRole('button', { name: 'Refresh Groups' }).click();
  const refresh = page.getByRole('dialog', { name: 'Refresh groups' });
  await refresh.getByLabel('File', { exact: true }).setInputFiles({
    name: 'groups.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"groups_joined_v2": [ {"title": '),
  });
  await expect(refresh.getByText(/not valid JSON/)).toBeVisible();
  await refresh.getByRole('button', { name: 'Cancel' }).click();

  // Create Manual Post, with a photo for every platform.
  await page.getByRole('tab', { name: 'Create Post' }).click();
  await page.getByRole('button', { name: /Create Manual Post/ }).click();
  await page.getByLabel('Title').fill(`Restaurant for sale ${RUN}`);
  await page.getByLabel('Caption').fill('A profitable restaurant in Dubai is for sale.');
  await page.getByLabel('Hashtags').fill('#Dubai #ForSale');
  await page.getByLabel('WhatsApp link').fill('+971 50 000 0000');
  await page.getByRole('button', { name: 'Save to Content Library' }).click();
  await expect(page.getByRole('heading', { name: 'Photos and videos' })).toBeVisible();
  await page
    .locator('label', { hasText: 'Add photos or videos' })
    .locator('input[type=file]')
    .setInputFiles({ name: 'front.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText('front.png')).toBeVisible();

  // Where and when: two groups, every day for three days at 10:00 Dubai time.
  await page.getByRole('checkbox', { name: `Dubai Restaurant Owners ${RUN}` }).check();
  await page.getByRole('checkbox', { name: `UAE Business Sales ${RUN}` }).check();
  await page.getByRole('radio', { name: 'Yes' }).check();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(new Date());
  const end = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(
    new Date(Date.now() + 2 * 86_400_000),
  );
  await page.getByLabel('From date').fill(today);
  await page.getByLabel('To date').fill(end);
  await page.getByLabel('Daily time').fill('10:00');
  await expect(page.getByText('Times are in Asia/Dubai.')).toBeVisible();
  await page.getByRole('button', { name: 'Save daily schedule' }).click();

  // Scheduled Posts shows it, and it can be paused and resumed.
  await expect(page.getByRole('heading', { name: 'Schedules' })).toBeVisible();
  const row = page.getByRole('listitem').filter({ hasText: `Restaurant for sale ${RUN}` });
  await expect(row.getByText(`Every day at 10:00, from ${today} to ${end}`)).toBeVisible();
  await row.getByRole('button', { name: 'Pause' }).click();
  await expect(row.getByText('Paused')).toBeVisible();
  await row.getByRole('button', { name: 'Resume' }).click();
  await expect(row.getByText('Active')).toBeVisible();
  await expectAccessible(page);

  await page.getByRole('tab', { name: 'Publishing History' }).click();
  await expect(page.getByRole('heading', { name: 'Publishing history' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Manual Action Required/ })).toBeVisible();
});

test('the report opens by day and by chosen days, and downloads', async ({ page }) => {
  await signInFounder(page);
  await page.goto('/social/manage?tab=report');
  const table = page.getByRole('region', { name: 'By platform' });
  for (const name of ['Facebook', 'Instagram', 'TikTok', 'LinkedIn', 'X', 'YouTube'])
    await expect(table.getByRole('button', { name, exact: true })).toBeVisible();
  // No account is connected here: a figure nobody has is said to be missing, not zero.
  await expect(
    table.getByRole('row', { name: /Threads/ }).getByText('Not connected'),
  ).toBeVisible();
  await expect(page.getByText(/Asia\/Dubai/)).toBeVisible();
  await expectAccessible(page);

  const query = 'period=custom&from=2026-01-01&to=2026-01-31';
  const csv = await page.request.get(`/api/v1/social/report/export.csv?${query}`);
  expect(csv.headers()['content-type']).toContain('text/csv');
  const pdf = await page.request.get(`/api/v1/social/report/export.pdf?${query}`);
  expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-');

  await page.getByRole('tab', { name: 'Choose days' }).click();
  await page.getByLabel('From').fill('2026-01-01');
  await page.getByLabel('To', { exact: true }).fill('2026-01-31');
  await expect(page.getByRole('link', { name: 'PDF' })).toHaveAttribute('href', /period=custom/);
});
