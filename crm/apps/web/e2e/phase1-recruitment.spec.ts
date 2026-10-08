import { type Browser, expect, type Page, test } from '@playwright/test';
import {
  enroll,
  expectAccessible,
  freshCode,
  latestMail,
  loadFounder,
  shot,
  signInPassword,
} from './helpers';

/**
 * Recruitment walkthrough. Runs after phase0.spec.ts on the same database: the Founder invites an
 * HR Manager and a Sales Manager; HR opens a job, adds a candidate and schedules an interview with
 * the Sales Manager on the panel; the Sales Manager fills the scorecard; HR sees it and hires.
 */
test.describe.configure({ mode: 'serial' });

const HR = { name: 'Huda Hr', email: 'huda.hr@demo.test', password: 'hr manager long password' };
const PANEL = {
  name: 'Sami Manager',
  email: 'sami.manager@demo.test',
  password: 'sales manager long password',
};
const people = new Map<string, string>(); // email → authenticator secret

async function founderInvites(
  page: Page,
  person: { name: string; email: string },
  dept: string,
  role: string,
) {
  const f = loadFounder();
  await signInPassword(page, f.email, f.password);
  await page.getByLabel(/6-digit code/i).fill(await freshCode(f.secret));
  await expect(page.getByRole('heading', { name: /welcome/i })).toBeVisible();
  await page.goto('/users');
  await page.getByRole('button', { name: /add staff/i }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Full name').fill(person.name);
  await dialog.getByLabel('An email').check();
  await dialog.getByLabel('Email', { exact: true }).fill(person.email);
  await dialog.getByLabel('Department').selectOption(dept);
  await dialog.getByLabel(role, { exact: true }).check();
  await dialog.getByLabel('Send an invite link').check();
  await dialog.getByRole('button', { name: /send invite/i }).click();
  await expect(dialog.getByText(`We emailed the link to ${person.email}.`)).toBeVisible();
}

async function onboard(browser: Browser, person: { email: string; password: string }) {
  const mail = await latestMail(person.email);
  const link = mail.Text.match(/https?:\/\/\S+\/invite\/\S+/)?.[0] ?? '';
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(new URL(link).pathname);
  await page.getByLabel('New password').fill(person.password);
  await page.getByLabel('Repeat password').fill(person.password);
  await page.getByRole('button', { name: /set password/i }).click();
  await page.getByRole('link', { name: /go to sign in/i }).click();
  await signInPassword(page, person.email, person.password);
  people.set(person.email, await enroll(page));
  await expect(page.getByRole('heading', { name: /welcome/i })).toBeVisible();
  await ctx.close();
}

async function signIn(page: Page, person: { email: string; password: string }) {
  await signInPassword(page, person.email, person.password);
  await page.getByLabel(/6-digit code/i).fill(await freshCode(people.get(person.email) ?? ''));
  await expect(page.getByRole('heading', { name: /welcome/i })).toBeVisible();
}

test('the Founder invites an HR Manager and a Sales Manager', async ({ page, browser }) => {
  await founderInvites(page, HR, 'hr', 'HR Manager');
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();
  await page.getByRole('button', { name: /add staff/i }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Full name').fill(PANEL.name);
  await dialog.getByLabel('An email').check();
  await dialog.getByLabel('Email', { exact: true }).fill(PANEL.email);
  await dialog.getByLabel('Department').selectOption('sales');
  await dialog.getByLabel('Sales Manager', { exact: true }).check();
  await dialog.getByLabel('Send an invite link').check();
  await dialog.getByRole('button', { name: /send invite/i }).click();
  await expect(dialog.getByText(`We emailed the link to ${PANEL.email}.`)).toBeVisible();
  await onboard(browser, HR);
  await onboard(browser, PANEL);
});

test('HR opens a job and adds a walk-in candidate to it', async ({ page }) => {
  await signIn(page, HR);
  await page.getByRole('navigation').first().getByRole('link', { name: 'Recruitment' }).click();
  await expect(page.getByText('No jobs yet. Open the first one with New job.')).toBeVisible();
  await page.getByRole('button', { name: 'New job' }).click();
  const job = page.getByRole('dialog');
  await job.getByLabel('Job title').fill('Visa Consultant');
  await job.getByLabel('Department').selectOption('visa_ops');
  await job.getByLabel('Location').fill('Dubai, Al Barsha');
  await job.getByLabel('Openings').fill('3');
  await shot(page, 'recruitment-new-job-light-en');
  await job.getByRole('button', { name: 'Save' }).click();
  await expect(job).toBeHidden();
  const card = page.getByRole('link', { name: /Visa Consultant/ });
  await expect(card).toContainText('3 openings');
  await expect(card).toContainText('0 in progress');

  await page.getByRole('button', { name: 'Add candidate' }).click();
  const cand = page.getByRole('dialog');
  await cand.getByLabel('Full name').fill('Aisha Rahman');
  await cand.getByLabel('Mobile number').fill('050 111 2233');
  await cand.getByRole('button', { name: 'Save' }).click();
  // A local number is refused with a plain hint.
  await expect(cand.getByText('Use international format, e.g. +971501234567')).toBeVisible();
  await cand.getByLabel('Mobile number').fill('+971 50 111 2233');
  await cand.getByLabel('Email').fill('aisha@example.com');
  await cand.getByLabel('Nationality').fill('India');
  await cand.getByLabel('Expected salary (AED a month)').fill('6500');
  await cand.getByLabel('Source').selectOption('walk_in');
  await cand.getByLabel('Tags').fill('arabic, experienced');
  await cand.getByLabel('Apply to job').selectOption({ label: 'Visa Consultant' });
  await shot(page, 'recruitment-add-candidate-light-en');
  await cand.getByRole('button', { name: 'Save' }).click();

  await expect(page.getByRole('heading', { name: 'Aisha Rahman' })).toBeVisible();
  await expect(page.getByText('+971501112233')).toBeVisible();
  await expect(page.getByText('6,500')).toBeVisible();
  await page.getByLabel('Move to').selectOption({ label: 'Screening' });
  await expect(page.getByText('Moved to Screening', { exact: true })).toBeVisible();
  await expectAccessible(page);
});

test('HR schedules an interview with the Sales Manager on the panel', async ({ page }) => {
  await signIn(page, HR);
  await page.goto('/recruitment?tab=candidates');
  await page.getByRole('link', { name: 'Aisha Rahman' }).click();
  await page.getByRole('button', { name: 'Schedule interview' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Round')).toHaveValue('Interview 1');
  await expect(dialog.getByText('Time zone: Asia/Dubai')).toBeVisible();
  await dialog.getByLabel('Where').selectOption('video');
  await dialog.getByRole('button', { name: 'Schedule interview' }).click();
  await expect(dialog.getByText('Add the video call link.')).toBeVisible();
  await dialog.getByLabel('Video call link').fill('https://meet.example.com/demo');
  await dialog.getByLabel('Sami Manager').check();
  await dialog.getByLabel('Huda Hr').check();
  await shot(page, 'recruitment-schedule-light-en');
  await dialog.getByRole('button', { name: 'Schedule interview' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/Interview 1 · /)).toBeVisible();
  await shot(page, 'recruitment-candidate-light-en');

  // The job board shows her in Screening.
  await page.getByRole('link', { name: 'Visa Consultant' }).first().click();
  const column = page.getByRole('region', { name: 'Screening' });
  await expect(column.getByRole('link', { name: 'Aisha Rahman' })).toBeVisible();
  await shot(page, 'recruitment-board-light-en');
  await expectAccessible(page);
});

test('HR uploads a CV, downloads it, and a disguised file is refused', async ({ page }) => {
  await signIn(page, HR);
  await page.goto('/recruitment?tab=candidates');
  await page.getByRole('link', { name: 'Aisha Rahman' }).click();
  const docs = page.getByRole('heading', { name: 'CV and documents' }).locator('..');
  await expect(docs.getByText('No CV yet.')).toBeVisible();
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
  await docs
    .getByText('Upload file')
    .setInputFiles({ name: 'Aisha Rahman CV.pdf', mimeType: 'application/pdf', buffer: pdf });
  await expect(docs.getByRole('link', { name: 'Aisha Rahman CV.pdf', exact: true })).toBeVisible();
  await expect(docs.getByText(/CV · .* · Huda Hr/)).toBeVisible();
  const download = page.waitForEvent('download');
  await docs.getByRole('link', { name: 'Download Aisha Rahman CV.pdf' }).click();
  expect((await download).suggestedFilename()).toBe('Aisha Rahman CV.pdf');

  // A program renamed to .pdf is refused with a plain explanation.
  await docs.getByLabel('Type of document').selectOption('other');
  await docs.getByText('Upload file').setInputFiles({
    name: 'passport.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('MZ not really a pdf'),
  });
  await expect(docs.getByText(/Upload a PDF, Word document, or a JPG or PNG photo/)).toBeVisible();
  await shot(page, 'recruitment-cv-light-en');
  await expectAccessible(page);

  // WhatsApp reminders need a connected number; until then the dialog says so plainly.
  await page.getByRole('button', { name: 'WhatsApp reminder' }).click();
  const remind = page.getByRole('dialog', { name: 'WhatsApp reminder' });
  await expect(remind.getByText(/No WhatsApp number is connected yet/)).toBeVisible();
  await expectAccessible(page);
  await page.keyboard.press('Escape');
});

test('the Sales Manager sees only the interview and fills the scorecard', async ({ page }) => {
  await signIn(page, PANEL);
  const nav = page.getByRole('navigation').first();
  await expect(nav.getByRole('link', { name: 'Interviews' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Recruitment' })).toHaveCount(0);
  await nav.getByRole('link', { name: 'Interviews' }).click();
  await expect(page.getByText('Aisha Rahman')).toBeVisible();
  // Panel members see the name, not the candidate file.
  await expect(page.getByRole('link', { name: 'Aisha Rahman' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Join call' })).toBeVisible();
  await page.getByRole('button', { name: 'Fill scorecard' }).click();
  const dialog = page.getByRole('dialog');
  const save = dialog.getByRole('button', { name: 'Save' });
  await expect(save).toBeDisabled();
  for (const [criterion, score] of [
    ['Communication', 4],
    ['Experience', 3],
    ['Attitude', 5],
    ['Languages', 4],
  ] as const)
    await dialog.getByRole('radio', { name: `${criterion}: ${String(score)} of 5` }).click();
  await dialog.getByText('Yes', { exact: true }).click();
  await dialog.getByLabel('Comments').fill('Clear, confident, good with clients.');
  await shot(page, 'interviews-scorecard-light-en');
  await save.click();
  await expect(page.getByText('Scorecard saved', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit my scorecard' })).toBeVisible();
  await expectAccessible(page);
  await page.goto('/recruitment');
  await expect(page.getByText('You do not have access to this page.')).toBeVisible();
});

test('HR reads the scorecard and hires, in Arabic and dark mode', async ({ page }) => {
  await signIn(page, HR);
  await page.goto('/recruitment?tab=candidates');
  await page.getByRole('link', { name: 'Aisha Rahman' }).click();
  await expect(page.getByText('Clear, confident, good with clients.')).toBeVisible();
  await expect(page.getByText('Communication: 4 of 5')).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Hired').check();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Hired', { exact: true }).first()).toBeVisible();

  await page.goto('/settings');
  await page.getByText('Dark', { exact: true }).click();
  await page.getByText('العربية', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.goto('/recruitment');
  await expect(page.getByRole('heading', { name: 'التوظيف' })).toBeVisible();
  await shot(page, 'recruitment-jobs-dark-ar');
  await expectAccessible(page);
  await page.getByRole('link', { name: /Visa Consultant/ }).click();
  await expect(page.getByRole('region', { name: 'فرز' })).toBeVisible();
  await shot(page, 'recruitment-board-dark-ar');
  await page.goto('/interviews');
  await page.getByRole('tab', { name: 'آخر 30 يومًا' }).click();
  await page.getByRole('tab', { name: 'القادمة' }).click();
  await expect(page.getByText('Aisha Rahman')).toBeVisible();
  await shot(page, 'interviews-dark-ar');
  await expectAccessible(page);
  await page.goto('/settings');
  await page.getByText('English', { exact: true }).click();
  await page.getByText('Light', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});

test('a job on the careers page gets an application from the public', async ({ page, browser }) => {
  await signIn(page, HR);
  await page.goto('/recruitment');
  await page.getByRole('link', { name: /Visa Consultant/ }).click();
  await page.getByRole('button', { name: 'Edit job' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Description').fill('Help our clients with UAE and Schengen visas.');
  await dialog.getByLabel('Show on the careers page').check();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();

  // A visitor, signed out.
  const ctx = await browser.newContext();
  const visitor = await ctx.newPage();
  await visitor.goto('/careers');
  await expect(visitor.getByRole('heading', { name: 'Careers at OmniX Global Ai' })).toBeVisible();
  await expectAccessible(visitor);
  await visitor.getByRole('link', { name: /Visa Consultant/ }).click();
  await expect(visitor.getByText('Help our clients with UAE and Schengen visas.')).toBeVisible();
  await visitor.getByLabel('Full name').fill('Rashid Applicant');
  await visitor.getByLabel('Mobile (WhatsApp) with country code').fill('+971 50 444 5566');
  await visitor.getByLabel('Email (optional)').fill('rashid@example.com');
  await visitor.getByLabel('CV (optional)').setInputFiles({
    name: 'rashid-cv.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'),
  });
  await visitor.getByRole('button', { name: 'Send application' }).click();
  await expect(
    visitor.getByText('Please tick the box so we can process your application.'),
  ).toBeVisible();
  await visitor.getByRole('checkbox').check();
  await shot(visitor, 'careers-apply-light-en');
  await visitor.getByRole('button', { name: 'Send application' }).click();
  await expect(visitor.getByText('Thank you, we received your application')).toBeVisible();
  await visitor.getByRole('button', { name: 'العربية' }).click();
  await expect(visitor.locator('html')).toHaveAttribute('dir', 'rtl');
  await visitor.goto('/careers');
  await expect(
    visitor.getByRole('heading', { name: 'الوظائف في أومنيكس جلوبال إيه آي' }),
  ).toBeVisible();
  await shot(visitor, 'careers-ar');
  await expectAccessible(visitor);
  await ctx.close();

  await page.goto('/recruitment?tab=candidates');
  await page.getByRole('link', { name: 'Rashid Applicant' }).click();
  await expect(page.getByText('sent from the careers page').first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'rashid-cv.pdf', exact: true })).toBeVisible();
});
