import { createHmac } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/** RFC 6238 TOTP (SHA-1, 30 s, 6 digits), as Google Authenticator computes it. */
export function totp(secretBase32: string, stepsAhead = 0): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of secretBase32.replace(/\s|=/g, '').toUpperCase())
    bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g)?.map((b) => parseInt(b, 2)) ?? []);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + stepsAhead));
  const h = createHmac('sha1', key).update(counter).digest();
  const o = (h[h.length - 1] ?? 0) & 0xf;
  const n = (h.readUInt32BE(o) & 0x7fffffff) % 1_000_000;
  return n.toString().padStart(6, '0');
}

/**
 * Last 30 s step used per secret, kept on disk: spec files with different browser options run in
 * separate worker processes, and a code reused across them is refused as a replay.
 */
const STEPS = 'e2e/.state/totp-steps.json';

function readSteps(): Record<string, number> {
  try {
    return JSON.parse(readFileSync(STEPS, 'utf8')) as Record<string, number>;
  } catch {
    return {};
  }
}

/** A code the server has not seen yet: codes are single use, so wait for the next 30 s step. */
export async function freshCode(secret: string): Promise<string> {
  const steps = readSteps();
  const used = steps[secret] ?? -1;
  let step = Math.floor(Date.now() / 30_000);
  if (step <= used) {
    await new Promise((r) => setTimeout(r, (used + 1) * 30_000 - Date.now() + 200));
    step = Math.floor(Date.now() / 30_000);
  }
  mkdirSync('e2e/.state', { recursive: true });
  writeFileSync(STEPS, JSON.stringify({ ...readSteps(), [secret]: step }));
  return totp(secret);
}

export const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:3825';

/** Newest email to `to`, polled from Mailpit. */
export async function latestMail(to: string): Promise<{ Subject: string; Text: string }> {
  for (let i = 0; i < 40; i++) {
    const list = (await (
      await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`)
    ).json()) as { messages: { ID: string }[] };
    const id = list.messages[0]?.ID;
    if (id) return (await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json()) as never;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no email to ${to}`);
}

export async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: `e2e/.screenshots/${name}.png`, fullPage: true });
}

export async function signInPassword(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel(/email/i).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
}

/** Completes Google Authenticator setup on the enrol screen and returns the secret. */
export async function enroll(page: Page): Promise<string> {
  await expect(page.getByRole('heading', { name: /set up google authenticator/i })).toBeVisible();
  const key = (await page.locator('code').first().innerText()).replace(/\s/g, '');
  expect(key).toMatch(/^[A-Z2-7]{16,}$/);
  await page.getByLabel(/6-digit code/i).fill(await freshCode(key));
  return key;
}

/**
 * The Founder's sign-in details after the Phase 0 walkthrough, so later specs (run in the same
 * `playwright test` on the same database) can sign in as the Founder.
 */
export interface FounderState {
  email: string;
  password: string;
  secret: string;
}
const STATE = 'e2e/.state/founder.json';

export function saveFounder(state: FounderState): void {
  mkdirSync('e2e/.state', { recursive: true });
  writeFileSync(STATE, JSON.stringify(state));
}

export function loadFounder(): FounderState {
  return JSON.parse(readFileSync(STATE, 'utf8')) as FounderState;
}

/** axe accessibility scan; failures name the offending elements so they can be fixed quickly. */
export async function expectAccessible(page: Page): Promise<void> {
  // Let opening dialogs and button transitions finish first: axe measures colours as they are at
  // that instant, and a half-faded button reads as low contrast. Endless animations are skipped.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming().endTime)))
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
  const result = await new AxeBuilder({ page }).analyze();
  expect(
    result.violations.map(
      (v) =>
        `${v.id}: ${v.help} (${v.nodes.map((n) => `${n.html.slice(0, 120)} ${n.failureSummary ?? ''}`).join('; ')})`,
    ),
  ).toEqual([]);
}
