import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { enroll, freshCode, latestMail, saveFounder, shot, signInPassword } from './helpers';

/**
 * Phase 0 walkthrough on a freshly seeded database (FOUNDER_EMAIL / FOUNDER_INITIAL_PASSWORD below).
 * Order matters: the Founder enrols and replaces the one-time password first, then invites a colleague.
 */
const FOUNDER = {
  email: process.env.E2E_FOUNDER_EMAIL ?? 'founder@demo.test',
  password: process.env.E2E_FOUNDER_PASSWORD ?? 'e2e founder password',
};
const STAFF = {
  email: 'amina.sales@demo.test',
  name: 'Amina Sales',
  password: 'a strong sales password',
};
const TEMP = {
  email: 'yusuf.sales@demo.test',
  name: 'Yusuf Sales',
  password: 'yusuf picked this one',
};

let founderSecret = '';

test.describe.configure({ mode: 'serial' });

async function signInFounderOnNewBrowser(page: Page) {
  await signInPassword(page, FOUNDER.email, FOUNDER.password);
  await page.getByLabel(/6-digit code/i).fill(await freshCode(founderSecret));
  await expect(page.getByRole('heading', { name: /welcome/i })).toBeVisible();
}

test('login page passes an accessibility check', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in to Mignas CRM' })).toBeVisible();
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  await shot(page, 'login-light-en');
});

test('the eye button shows and hides the password', async ({ page }) => {
  await page.goto('/login');
  const field = page.getByLabel('Password', { exact: true });
  await field.fill('check what I typed');
  await expect(field).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(field).toHaveAttribute('type', 'text');
  await expect(field).toHaveValue('check what I typed');
  await shot(page, 'login-password-shown');
  await page.getByRole('button', { name: 'Hide password' }).click();
  await expect(field).toHaveAttribute('type', 'password');
});

test('wrong password shows a plain error', async ({ page }) => {
  await signInPassword(page, FOUNDER.email, 'not the password at all');
  await expect(
    page.getByRole('alert').filter({ hasText: 'Email or password is incorrect.' }),
  ).toBeVisible();
});

test('first sign-in sets up Google Authenticator and lands on Home', async ({ page }) => {
  await signInPassword(page, FOUNDER.email, FOUNDER.password);
  await shot(page, 'enroll-light-en');
  founderSecret = await enroll(page);
  // The seed's password is one-time: the Founder must replace it before reaching anything.
  await expect(page.getByRole('heading', { name: /choose your own password/i })).toBeVisible();
  await shot(page, 'first-password-light-en');
  const own = 'a sentence I picked myself';
  await page.getByLabel('Current password').fill(FOUNDER.password);
  await page.getByLabel('New password', { exact: true }).fill(own);
  await page.getByLabel('New password again').fill(own);
  await page.getByRole('button', { name: /change password/i }).click();
  FOUNDER.password = own;
  await expect(page.getByRole('heading', { name: /welcome/i })).toBeVisible();
  saveFounder({ ...FOUNDER, secret: founderSecret });
  for (const item of ['Users', 'Roles', 'Audit log', 'Features', 'Settings'])
    await expect(
      page.getByRole('navigation').first().getByRole('link', { name: item }),
    ).toBeVisible();
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  await shot(page, 'home-light-en');
});

test('a new browser asks for the code once, then only the password', async ({ page }) => {
  await signInPassword(page, FOUNDER.email, FOUNDER.password);
  await expect(page.getByRole('heading', { name: /enter your code/i })).toBeVisible();
  await shot(page, 'code-light-en');
  await page.getByLabel(/6-digit code/i).fill(await freshCode(founderSecret));
  await expect(page.getByRole('heading', { name: /welcome/i })).toBeVisible();
  await page
    .getByRole('button', { name: /sign out/i })
    .first()
    .click();
  await expect(page).toHaveURL(/\/login/);
  await signInPassword(page, FOUNDER.email, FOUNDER.password);
  await expect(page.getByRole('heading', { name: /welcome/i })).toBeVisible();
});

test('invite a colleague who then sets a password and an authenticator', async ({
  page,
  browser,
}) => {
  await signInFounderOnNewBrowser(page);
  await page.getByRole('link', { name: 'Users' }).first().click();
  await page.getByRole('button', { name: /add staff/i }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Full name').fill(STAFF.name);
  await dialog.getByLabel('An email').check();
  await dialog.getByLabel('Email', { exact: true }).fill(STAFF.email);
  await dialog.getByLabel('Department', { exact: true }).selectOption('sales');
  await dialog.getByLabel('Staff', { exact: true }).check();
  await dialog.getByLabel('Send an invite link').check();
  await shot(page, 'invite-dialog-light-en');
  await dialog.getByRole('button', { name: /send invite/i }).click();
  await expect(dialog.getByText(`We emailed the link to ${STAFF.email}.`)).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).last().click();
  await expect(page.getByRole('cell', { name: new RegExp(STAFF.name) })).toBeVisible();
  await shot(page, 'users-light-en');

  const mail = await latestMail(STAFF.email);
  const link = mail.Text.match(/https?:\/\/\S+\/invite\/\S+/)?.[0];
  expect(link).toBeTruthy();
  const ctx = await browser.newContext();
  const colleague = await ctx.newPage();
  await colleague.goto(new URL(link ?? '').pathname);
  await colleague.getByLabel('New password').fill(STAFF.password);
  await colleague.getByLabel('Repeat password').fill(STAFF.password);
  await colleague.getByRole('button', { name: /set password/i }).click();
  await colleague.getByRole('link', { name: /go to sign in/i }).click();
  await signInPassword(colleague, STAFF.email, STAFF.password);
  await enroll(colleague);
  await expect(colleague.getByRole('heading', { name: /welcome, amina/i })).toBeVisible();
  // An executive gets the consultant menu (ADR 0062): Dashboard, their leads, customers and
  // WhatsApp chats, their own performance report (ADR 0064), their company email (ADR 0065),
  // follow-ups and tasks, the everyday modules, the social inbox (only the social chats assigned
  // to them, ADR 0047), the EA store screens for their own clients, and My Profile.
  const nav = colleague.getByRole('navigation').first();
  await expect(nav.getByRole('link')).toHaveText([
    '',
    'Dashboard',
    'My Leads',
    'My Customers',
    'My performance',
    'My WhatsApp',
    'Email',
    'Follow-ups',
    'Tasks',
    'Appointments',
    'Attendance',
    'Files',
    'Social inbox',
    'EAs',
    'Payments',
    'Licences',
    'MT5 accounts',
    'My Profile',
  ]);
  await colleague.goto('/users');
  await expect(colleague.getByText('You do not have access to this page.')).toBeVisible();
  await ctx.close();
});

test('create a colleague with a temporary password, and give them a new one', async ({
  page,
  browser,
}) => {
  await signInFounderOnNewBrowser(page);
  await page.goto('/users');
  await page.getByRole('button', { name: /add staff/i }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Full name').fill(TEMP.name);
  await dialog.getByLabel('An email').check();
  await dialog.getByLabel('Email', { exact: true }).fill(TEMP.email);
  await dialog.getByLabel('Department', { exact: true }).selectOption('sales');
  await dialog.getByLabel('Staff', { exact: true }).check();
  await expect(dialog.getByLabel('Give them a temporary password')).toBeChecked();
  await dialog.getByRole('button', { name: /create account/i }).click();
  const field = dialog.getByLabel('Temporary password');
  await expect(field).toHaveValue(/^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/);
  const temporary = await field.inputValue();
  await shot(page, 'temp-password-light-en');
  await dialog.getByRole('button', { name: 'Close' }).last().click();
  const row = page.getByRole('row', { name: new RegExp(TEMP.name) });
  await expect(row.getByText('Temporary password')).toBeVisible();

  // A lost note: the Founder makes a new one and the first stops working.
  await row.getByRole('button', { name: 'New temporary password' }).click();
  const again = page.getByRole('dialog');
  await again.getByRole('button', { name: 'New temporary password' }).click();
  await expect(again.getByLabel('Temporary password')).not.toHaveValue(temporary);
  const second = await again.getByLabel('Temporary password').inputValue();
  await again.getByRole('button', { name: 'Close' }).last().click();

  const ctx = await browser.newContext();
  const colleague = await ctx.newPage();
  await signInPassword(colleague, TEMP.email, temporary);
  await expect(colleague.getByText('Email or password is incorrect.')).toBeVisible();
  await signInPassword(colleague, TEMP.email, second);
  await enroll(colleague);
  await expect(colleague.getByRole('heading', { name: /choose your own password/i })).toBeVisible();
  await colleague.getByLabel('Current password').fill(second);
  await colleague.getByLabel('New password', { exact: true }).fill(TEMP.password);
  await colleague.getByLabel('New password again').fill(TEMP.password);
  await colleague.getByRole('button', { name: /change password/i }).click();
  await expect(colleague.getByRole('heading', { name: /welcome, yusuf/i })).toBeVisible();
  await ctx.close();
  await page.reload();
  await expect(row.getByText('Active', { exact: true })).toBeVisible();
});

test('a staff ID with no email signs in with the ID', async ({ page, browser }) => {
  await signInFounderOnNewBrowser(page);
  await page.goto('/users');
  await page.getByRole('button', { name: /add staff/i }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Full name').fill('Rashid Visa');
  await expect(dialog.getByLabel('A staff ID (no email needed)')).toBeChecked();
  await dialog.getByLabel('Staff ID', { exact: true }).fill('rashid.v');
  await dialog.getByLabel('Department', { exact: true }).selectOption('support');
  await dialog.getByLabel('Staff', { exact: true }).check();
  await shot(page, 'staff-id-dialog-light-en');
  await dialog.getByRole('button', { name: /create account/i }).click();
  const password = await dialog.getByLabel('Temporary password').inputValue();
  await expect(dialog.getByLabel('Staff ID', { exact: true })).toHaveValue('rashid.v');
  await dialog.getByRole('button', { name: 'Close' }).last().click();
  await expect(page.getByText('Staff ID: rashid.v')).toBeVisible();

  const ctx = await browser.newContext();
  const colleague = await ctx.newPage();
  await signInPassword(colleague, 'rashid.v', password);
  await enroll(colleague);
  await colleague.getByLabel('Current password').fill(password);
  await colleague.getByLabel('New password', { exact: true }).fill('rashid picked this one');
  await colleague.getByLabel('New password again').fill('rashid picked this one');
  await colleague.getByRole('button', { name: /change password/i }).click();
  await expect(colleague.getByRole('heading', { name: /welcome, rashid/i })).toBeVisible();
  await ctx.close();
});

test('Founder resets a lost authenticator', async ({ page }) => {
  await signInFounderOnNewBrowser(page);
  await page.goto('/users');
  const row = page.getByRole('row', { name: new RegExp(STAFF.name) });
  await row.getByRole('button', { name: 'Reset authenticator' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reset authenticator' }).click();
  await expect(
    page.getByText(`Authenticator reset for ${STAFF.name}.`, { exact: true }),
  ).toBeVisible();
  await expect(row.getByText('Not set up')).toBeVisible();
});

test('Arabic, dark mode and another colour theme', async ({ page }) => {
  await signInFounderOnNewBrowser(page);
  await page.goto('/settings');
  await page.getByText('Dark', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');
  await shot(page, 'settings-dark-en');
  await page.getByText('Green and Gold').click();
  await expect(page.locator('html')).toHaveAttribute('data-color', 'green-gold');
  await page.getByText('العربية', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { name: 'الإعدادات' })).toBeVisible();
  await shot(page, 'settings-dark-ar-green-gold');
  await page.goto('/audit');
  await page.getByRole('button', { name: 'فحص السلامة' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'سليم' })).toBeVisible();
  await shot(page, 'audit-dark-ar');
  await page.goto('/');
  await shot(page, 'home-dark-ar');
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  // Put the Founder back to the defaults for the next run.
  await page.goto('/settings');
  await page.getByText('English', { exact: true }).click();
  await page.getByText('Mignas Navy and Gold').click();
  await page.getByText('Light', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});

test('client portal is only on the my. host', async ({ page }) => {
  const staff = await page.request.get('/portal/login');
  expect(staff.status()).toBe(404);
  await page.goto('http://my.localhost:3000/login');
  await expect(page.getByRole('heading', { name: /client portal/i })).toBeVisible();
  await shot(page, 'portal-login-light-en');
});

test('the Android app downloads from the portal host', async ({ page }) => {
  const res = await page.request.get('http://my.localhost:3000/downloads/android-app.apk');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('application/vnd.android.package-archive');
  expect(res.headers()['content-disposition']).toBe('attachment');
  const body = await res.body();
  expect(body.subarray(0, 2).toString()).toBe('PK');
});

test('the privacy policy is public on both hosts, in English and Arabic', async ({ page }) => {
  await page.goto('/privacy');
  await expect(page.getByRole('heading', { name: 'Privacy policy' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'WhatsApp' })).toBeVisible();
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  await page.goto('http://my.localhost:3000/privacy');
  await expect(page.getByRole('heading', { name: 'Privacy policy' })).toBeVisible();
  await page.getByRole('button', { name: /العربية|Arabic/ }).click();
  await expect(page.getByRole('heading', { name: 'سياسة الخصوصية' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await shot(page, 'privacy-ar');
});
