import { createHmac } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { expect, type Page, test } from '@playwright/test';
import { expectAccessible, freshCode, loadFounder, shot, signInPassword } from './helpers';

/**
 * The Founder's WhatsApp connection screen. Runs after phase0.spec.ts on the same database. The
 * number uses a made-up token, so Meta (or the sandbox network) refuses it and the screen must
 * say so plainly rather than pretend it worked.
 */
test.describe.configure({ mode: 'serial' });

// A fake microphone, so the voice recorder can be tested without a real one.
test.use({
  launchOptions: {
    ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}),
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
  permissions: ['microphone'],
});

const API = process.env.E2E_API_URL ?? 'http://localhost:4000';

async function signInFounder(page: Page) {
  const f = loadFounder();
  await signInPassword(page, f.email, f.password);
  await page.getByLabel(/6-digit code/i).fill(await freshCode(f.secret));
  await expect(page.getByRole('heading', { name: /welcome/i })).toBeVisible();
}

test('the Founder saves the Meta app and gets the values to paste into Meta', async ({ page }) => {
  await signInFounder(page);
  await page.goto('/settings');
  await page.getByRole('link', { name: 'Open WhatsApp connection' }).click();
  await expect(page.getByRole('heading', { name: 'WhatsApp connection' })).toBeVisible();
  await expect(page.getByText('Save the app first.')).toBeVisible();
  await page.getByLabel('App ID').fill('1234567890123');
  await page.getByRole('button', { name: 'Save app' }).click();
  await expect(page.getByText('Paste the App Secret.')).toBeVisible();
  await page.getByLabel('App Secret', { exact: true }).fill('abc');
  await page.getByRole('button', { name: 'Save app' }).click();
  await expect(page.getByText('Copy the App Secret exactly as Meta shows it')).toBeVisible();
  await page.getByLabel('App Secret', { exact: true }).fill('abcdef0123456789abcdef0123456789');
  await page.getByRole('button', { name: 'Save app' }).click();
  await expect(page.getByText('Saved. Leave empty to keep it.').first()).toBeVisible();
  await expect(page.getByText('http://localhost:3000/api/v1/webhooks/meta')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy Verify token' })).toBeVisible();
  await shot(page, 'whatsapp-setup-light-en');
  await expectAccessible(page);
});

test('a number with a wrong token is saved but clearly not connected', async ({ page }) => {
  await signInFounder(page);
  await page.goto('/settings/whatsapp');
  const form = page.locator('form').filter({ hasText: 'Phone number ID' });
  await form.getByLabel('WhatsApp Business Account ID').fill('12ab');
  await form.getByRole('button', { name: 'Save and check' }).click();
  await expect(form.getByText('Digits only, copied from Meta').first()).toBeVisible();
  await form.getByLabel('WhatsApp Business Account ID').fill('500600700800');
  await form.getByLabel('Phone number ID').fill('100200300400');
  await form.getByLabel('Access token').fill('EAAG-this-is-not-a-real-token-000');
  await form.getByRole('button', { name: 'Save and check' }).click();
  await expect(page.getByText(/Not connected yet/)).toBeVisible({ timeout: 30_000 });
  await shot(page, 'whatsapp-number-failed-light-en');
  // The number appears in its own row first, then again in the Catalogue card below.
  await expect(page.getByText('Mignas WhatsApp').first()).toBeVisible();
  await expectAccessible(page);
});

test('the connection screen in Arabic and dark mode', async ({ page }) => {
  await signInFounder(page);
  await page.goto('/settings');
  await page.getByText('Dark', { exact: true }).click();
  await page.getByText('العربية', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.goto('/settings/whatsapp');
  await expect(page.getByRole('heading', { name: 'ربط واتساب' })).toBeVisible();
  await shot(page, 'whatsapp-setup-dark-ar');
  await expectAccessible(page);
  await page.goto('/settings');
  await page.getByText('English', { exact: true }).click();
  await page.getByText('Light', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});

/** A signed WhatsApp webhook, exactly as Meta would send it for the number saved above. */
async function customerWrites(
  page: Page,
  wamid: string,
  body: string,
  who: { name: string; waId: string } = { name: 'Ravi Kumar', waId: '971501234567' },
  sentAt = new Date(),
  referral?: Record<string, string>,
) {
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '500600700800',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '97145550100', phone_number_id: '100200300400' },
              contacts: [{ profile: { name: who.name }, wa_id: who.waId }],
              messages: [
                {
                  from: who.waId,
                  id: wamid,
                  timestamp: String(Math.floor(sentAt.getTime() / 1000)),
                  type: 'text',
                  text: { body },
                  ...(referral ? { referral } : {}),
                },
              ],
            },
          },
        ],
      },
    ],
  });
  const signature = `sha256=${createHmac('sha256', 'abcdef0123456789abcdef0123456789').update(payload).digest('hex')}`;
  const res = await page.request.post(`${API}/api/v1/webhooks/meta`, {
    headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': signature },
    data: payload,
  });
  expect(res.status()).toBe(200);
}

test('a customer message appears in the inbox and a failed reply is shown honestly', async ({
  page,
}) => {
  await signInFounder(page);
  await customerWrites(page, 'wamid.E2E-1', 'Hello, I need a UK visa');
  await page.getByRole('link', { name: 'Chats' }).first().click();
  const row = page.getByRole('button', { name: /Ravi Kumar/ });
  // The worker files the webhook in the background; the list checks every few seconds.
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText('Hello, I need a UK visa');
  await row.click();
  const log = page.getByRole('log', { name: 'Messages' });
  await expect(log.getByText('Hello, I need a UK visa')).toBeVisible();
  await shot(page, 'inbox-chat-light-en');
  await expectAccessible(page);

  // The saved token is made up, so Meta refuses the message; the chat must say so.
  await page.getByLabel('Type a message').fill('Sure, which UK visa do you need?');
  await page.getByLabel('Type a message').press('Enter');
  await expect(log.getByText('Sure, which UK visa do you need?')).toBeVisible();
  await expect(log.getByText(/Not delivered\./)).toBeVisible({ timeout: 30_000 });
  await shot(page, 'inbox-failed-send-light-en');
});

test('notes, closing a chat, and the inbox in Arabic dark mode', async ({ page }) => {
  await signInFounder(page);
  await page.goto('/inbox');
  await page.getByRole('button', { name: /Ravi Kumar/ }).click();
  await page.getByRole('button', { name: 'Contact info' }).click();
  const panel = page.getByRole('complementary', { name: 'Contact info' });
  await expect(panel.getByText('+971501234567')).toBeVisible();
  await panel.getByLabel('Add note').fill('Wants a UK visitor visa for December');
  await panel.getByRole('button', { name: 'Add note' }).click();
  await expect(panel.getByText('Wants a UK visitor visa for December')).toBeVisible();
  await shot(page, 'inbox-contact-info-light-en');
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Close chat' }).click();
  await expect(page.getByText('Chat closed.', { exact: false }).first()).toBeVisible();
  await page.getByRole('combobox', { name: 'Show' }).selectOption('resolved');
  await expect(page.getByRole('button', { name: /Ravi Kumar/ }).first()).toBeVisible();

  await page.goto('/settings');
  await page.getByText('Dark', { exact: true }).click();
  await page.getByText('العربية', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await customerWrites(page, 'wamid.E2E-2', 'مرحبا، هل من جديد؟');
  await page.goto('/inbox');
  const row = page.getByRole('button', { name: /Ravi Kumar/ });
  await expect(row).toContainText('مرحبا', { timeout: 30_000 });
  await row.click();
  await expect(
    page.getByRole('log', { name: 'الرسائل' }).getByText('مرحبا، هل من جديد؟'),
  ).toBeVisible();
  await shot(page, 'inbox-chat-dark-ar');
  await expectAccessible(page);
  await page.goto('/settings');
  await page.getByText('English', { exact: true }).click();
  await page.getByText('Light', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});

/** A small solid-colour PNG, built here so the test needs no image files. */
function png(width: number, height: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3).fill(Buffer.from(rgb))]);
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const SARA = { name: 'Sara Ali', waId: '971509876543' };

async function openSara(page: Page) {
  await page.goto('/inbox');
  const row = page.getByRole('button', { name: /Sara Ali/ });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  return page.getByRole('log', { name: 'Messages' });
}

async function attach(page: Page, item: string) {
  await page.getByRole('button', { name: 'Attach' }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

test('photos and documents: staged with captions, kept even when Meta refuses, downloadable', async ({
  page,
}) => {
  await signInFounder(page);
  await customerWrites(page, 'wamid.E2E-3', 'Can you send the visa checklist?', SARA);
  const log = await openSara(page);
  await expect(log.getByText('Can you send the visa checklist?')).toBeVisible();

  // Photo: picked from the attach menu, previewed with a caption box before sending.
  const photoPick = page.waitForEvent('filechooser');
  await attach(page, 'Photos & videos');
  await (
    await photoPick
  ).setFiles({
    name: 'passport-photo.png',
    mimeType: 'image/png',
    buffer: png(64, 48, [0, 128, 105]),
  });
  const staged = page.getByRole('dialog', { name: 'Send 1 file' });
  await expect(staged).toBeVisible();
  await staged.getByLabel(/Caption for/).fill('Your photo for the application');
  await shot(page, 'inbox-send-photo-light-en');
  await expectAccessible(page);
  await staged.getByRole('button', { name: 'Send' }).click();
  await expect(log.getByText('Your photo for the application')).toBeVisible();
  // The token is made up, so Meta refuses; the photo is still kept and viewable.
  await expect(log.getByText(/Not delivered\./).last()).toBeVisible({ timeout: 30_000 });
  await log.getByRole('button', { name: 'Open photo' }).first().click();
  const viewer = page.getByRole('dialog');
  await expect(viewer.getByRole('img')).toBeVisible();
  await shot(page, 'inbox-photo-viewer-light-en');
  await page.keyboard.press('Escape');

  // Document: a PDF goes out as a document with its file name.
  const docPick = page.waitForEvent('filechooser');
  await attach(page, 'Document');
  await (
    await docPick
  ).setFiles({
    name: 'UK visa checklist.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'),
  });
  await page
    .getByRole('dialog', { name: 'Send 1 file' })
    .getByRole('button', { name: 'Send' })
    .click();
  await expect(log.getByText('UK visa checklist.pdf')).toBeVisible({ timeout: 30_000 });

  // A file WhatsApp does not take is refused before upload, with the reason.
  const badPick = page.waitForEvent('filechooser');
  await attach(page, 'Document');
  await (
    await badPick
  ).setFiles({
    name: 'setup.exe',
    mimeType: 'application/x-msdownload',
    buffer: Buffer.from('MZ'),
  });
  const refused = page.getByRole('dialog', { name: 'Send 1 file' });
  await expect(refused.getByText('WhatsApp does not accept this type of file.')).toBeVisible();
  await refused.getByRole('button', { name: 'Cancel' }).click();

  // Download from the message menu.
  const bubble = log.locator('.group').filter({ hasText: 'UK visa checklist.pdf' }).last();
  await bubble.hover();
  await bubble.getByRole('button', { name: 'Message options' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Download' }).click();
  expect((await download).suggestedFilename()).toBe('UK visa checklist.pdf');

  // Both files show in the contact's "Media and documents".
  await page.getByRole('button', { name: 'Contact info' }).click();
  const panel = page.getByRole('complementary', { name: 'Contact info' });
  await expect(panel.getByText('Media and documents')).toBeVisible();
  await expect(panel.getByText('UK visa checklist.pdf')).toBeVisible();
  await expect(panel.getByRole('link', { name: /passport-photo/ })).toBeVisible();
  await shot(page, 'inbox-files-panel-light-en');
  await expectAccessible(page);
});

test('quick replies: added once, then typed with / and filled with the name', async ({ page }) => {
  await signInFounder(page);
  await openSara(page);
  await attach(page, 'Quick replies');
  const dialog = page.getByRole('dialog', { name: 'Quick replies' });
  await dialog.getByRole('button', { name: 'Add quick reply' }).click();
  await dialog.getByLabel('Shortcut').fill('Hello World');
  await dialog.getByLabel('Message').fill('Hello {name}, thank you for contacting Mignas.');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText(/lowercase|letters/i).first()).toBeVisible();
  await dialog.getByLabel('Shortcut').fill('hello');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('/hello')).toBeVisible();
  await shot(page, 'inbox-quick-replies-light-en');
  await expectAccessible(page);
  await page.keyboard.press('Escape');

  const box = page.getByLabel('Type a message');
  await box.fill('/hel');
  const option = page.getByRole('option', { name: /\/hello/ });
  await expect(option).toBeVisible();
  await shot(page, 'inbox-quick-reply-popup-light-en');
  await box.press('Enter');
  await expect(box).toHaveValue('Hello Sara, thank you for contacting Mignas.');
  await box.fill('');
});

test('location, reply and forward', async ({ page }) => {
  await signInFounder(page);
  const log = await openSara(page);

  await attach(page, 'Location');
  const dialog = page.getByRole('dialog', { name: 'Send a location' });
  await dialog.getByLabel('Map link or coordinates').fill('somewhere in Dubai');
  await dialog.getByRole('button', { name: 'Send' }).click();
  await expect(dialog.getByText('Paste a map link or coordinates such as')).toBeVisible();
  await dialog
    .getByLabel('Map link or coordinates')
    .fill('https://www.google.com/maps/@25.1972,55.2744,17z');
  await dialog.getByLabel('Place name (optional)').fill('Mignas office');
  await shot(page, 'inbox-location-light-en');
  await expectAccessible(page);
  await dialog.getByRole('button', { name: 'Send' }).click();
  await expect(log.getByText('Mignas office')).toBeVisible({ timeout: 30_000 });

  // Reply to the customer's message: the quote shows above the box.
  const theirs = log.locator('.group').filter({ hasText: 'Can you send the visa checklist?' });
  await theirs.hover();
  await theirs.getByRole('button', { name: 'Message options' }).click();
  await page.getByRole('menuitem', { name: 'Reply' }).click();
  await expect(page.getByText(/Replying to Sara Ali/)).toBeVisible();
  await page.getByRole('button', { name: 'Cancel reply' }).click();

  // Forward it to another chat; Meta refuses the made-up token, and the result says so.
  await theirs.hover();
  await theirs.getByRole('button', { name: 'Message options' }).click();
  await page.getByRole('menuitem', { name: 'Forward' }).click();
  const fwd = page.getByRole('dialog', { name: 'Forward message' });
  await fwd.getByRole('checkbox', { name: /Ravi Kumar/ }).check();
  await expect(fwd.getByText('1 of 5 chosen')).toBeVisible();
  await shot(page, 'inbox-forward-light-en');
  await expectAccessible(page);
  await fwd.getByRole('button', { name: 'Forward' }).click();
  await expect(fwd).toBeHidden({ timeout: 30_000 });
  await expect(page.getByText(/Sent to 0, not sent to 1/).first()).toBeVisible();
});

test('voice note: recorded in the browser and sent as a WhatsApp voice message', async ({
  page,
}) => {
  await signInFounder(page);
  const log = await openSara(page);
  await page.getByRole('button', { name: 'Record a voice message' }).click();
  const recorder = page.getByRole('group', { name: 'Recording' });
  await expect(recorder).toBeVisible();
  await page.waitForTimeout(2_000);
  await shot(page, 'inbox-recording-light-en');
  await recorder.getByRole('button', { name: /Send/ }).click();
  await expect(log.locator('audio').last()).toBeAttached({ timeout: 30_000 });
});

test('an Admin hands several chats to one colleague from one screen', async ({ page }) => {
  await signInFounder(page);
  await page.goto('/inbox');
  await page.getByRole('link', { name: 'Assign chats' }).click();
  await expect(page.getByRole('heading', { name: 'Assign chats' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Show' }).selectOption({ label: 'All open chats' });
  await page.getByRole('checkbox', { name: 'Select chat with Sara Ali' }).check();
  await page.getByRole('checkbox', { name: 'Select chat with Ravi Kumar' }).check();
  const bar = page.getByRole('region', { name: 'Assign the selected chats' });
  await expect(bar.getByText('2 chats selected')).toBeVisible();
  const to = bar.getByLabel('Assign to');
  await to.selectOption({ index: 1 });
  const colleague = ((await to.locator('option:checked').textContent()) ?? '').replace(
    / \(.*$/,
    '',
  );
  await shot(page, 'inbox-assign-light-en');
  await expectAccessible(page);
  await bar.getByRole('button', { name: 'Assign 2 chats' }).click();
  await expect(page.getByText(`2 chats now with ${colleague}.`).first()).toBeVisible();
  await expect(bar.getByText('No chats selected')).toBeVisible();
  // Their name now shows 2 open chats, and filtering by them lists both.
  await page
    .getByRole('combobox', { name: 'Show' })
    .selectOption({ label: `${colleague} (2 open chats)` });
  await expect(page.getByRole('checkbox', { name: /Select chat with/ })).toHaveCount(2);
  // Hand them back to the waiting list for the tests below.
  await page.getByRole('checkbox', { name: 'Select all 2 chats shown' }).check();
  await to.selectOption({ label: 'Back to waiting (nobody)' });
  await bar.getByRole('button', { name: 'Assign 2 chats' }).click();
  await expect(page.getByText('2 chats are waiting to be taken again.').first()).toBeVisible();
});

/** A real WebRTC offer from the browser, standing in for the customer's phone. */
async function customerOffer(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const pc = new RTCPeerConnection();
    pc.addTransceiver('audio');
    await pc.setLocalDescription(await pc.createOffer());
    const sdp = pc.localDescription?.sdp ?? '';
    pc.close();
    return sdp;
  });
}

async function customerCalls(page: Page, callId: string, sdp: string) {
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: '500600700800',
        changes: [
          {
            field: 'calls',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '97145550100', phone_number_id: '100200300400' },
              contacts: [{ profile: { name: SARA.name }, wa_id: SARA.waId }],
              calls: [
                {
                  id: callId,
                  from: SARA.waId,
                  to: '97145550100',
                  event: 'connect',
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  direction: 'USER_INITIATED',
                  session: { sdp_type: 'offer', sdp },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  const signature = `sha256=${createHmac('sha256', 'abcdef0123456789abcdef0123456789').update(payload).digest('hex')}`;
  const res = await page.request.post(`${API}/api/v1/webhooks/meta`, {
    headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': signature },
    data: payload,
  });
  expect(res.status()).toBe(200);
}

test('an incoming WhatsApp call rings anywhere in the app; answering or declining is honest', async ({
  page,
}) => {
  await signInFounder(page);
  await page.goto('/settings');
  // The call rings on any page, not only in Chats.
  await customerCalls(page, 'wacid.E2E-1', await customerOffer(page));
  const card = page.getByRole('dialog', { name: 'WhatsApp voice call' });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.getByText('Sara Ali')).toBeVisible();
  await expect(card.getByText('Incoming call…')).toBeVisible();
  await shot(page, 'call-incoming-light-en');
  await expectAccessible(page);
  // The saved token is made up, so Meta refuses to connect; the app says so and stops ringing.
  await card.getByRole('button', { name: 'Answer' }).click();
  await expect(page.getByText(/WhatsApp did not connect the call/).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(card).toBeHidden();

  await customerCalls(page, 'wacid.E2E-2', await customerOffer(page));
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByRole('button', { name: 'Decline' }).click();
  await expect(card).toBeHidden({ timeout: 10_000 });

  // Calling needs Meta's approval for the number; with this made-up token Meta refuses.
  await page.goto('/settings/whatsapp');
  const calls = page.getByRole('switch', { name: 'WhatsApp calls' });
  await expect(calls).not.toBeChecked();
  await calls.click();
  await expect(page.getByText(/Meta did not change the calling setting/).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(calls).not.toBeChecked();
  await shot(page, 'whatsapp-calling-switch-light-en');
  // So the chat offers no Call button.
  await openSara(page);
  await expect(page.getByRole('button', { name: 'Call the customer' })).toHaveCount(0);
});

test('the attach menu and file preview in Arabic dark mode', async ({ page }) => {
  await signInFounder(page);
  await page.goto('/settings');
  await page.getByText('Dark', { exact: true }).click();
  await page.getByText('العربية', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.goto('/inbox');
  await page.getByRole('button', { name: /Sara Ali/ }).click();
  await page.getByRole('button', { name: 'إرفاق' }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await shot(page, 'inbox-attach-menu-dark-ar');
  // The open menu hides the page from screen readers (as it should), so scan once it is closed.
  await page.keyboard.press('Escape');
  await expectAccessible(page);
  await page.getByRole('button', { name: 'معلومات جهة الاتصال' }).click();
  await shot(page, 'inbox-files-panel-dark-ar');
  await expectAccessible(page);
  await page.goto('/settings');
  await page.getByText('English', { exact: true }).click();
  await page.getByText('Light', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});

test('after 24 hours the chat offers templates, and says plainly when WhatsApp gives none', async ({
  page,
}) => {
  await signInFounder(page);
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 3600 * 1000);
  await customerWrites(
    page,
    'wamid.E2E-OLD1',
    'Is my Schengen visa ready?',
    { name: 'Huda Saleh', waId: '971501239999' },
    twoDaysAgo,
  );
  await page.goto('/inbox');
  const row = page.getByRole('button', { name: /Huda Saleh/ });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  await expect(page.getByText(/More than 24 hours since the customer last wrote/)).toBeVisible();
  // The CRM does not block: WhatsApp decides (ADR 0055). Typing stays possible.
  await expect(page.getByLabel('Type a message')).toBeVisible();
  await page.getByRole('button', { name: 'Send a template' }).click();
  const dialog = page.getByRole('dialog', { name: 'Templates' });
  await expect(dialog).toBeVisible();
  // The made-up token means Meta gives no templates; the dialog must say why, not show a blank.
  await expect(dialog.getByText(/Could not copy templates from WhatsApp/)).toBeVisible({
    timeout: 30_000,
  });
  await expect(dialog.getByText(/No templates yet/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Refresh' })).toBeVisible();
  await shot(page, 'inbox-templates-empty-light-en');
  await expectAccessible(page);
  await page.keyboard.press('Escape');

  // Inside the 24 hours, templates are still one click away in the attach menu.
  await page.goto('/settings');
  await page.getByText('Dark', { exact: true }).click();
  await page.getByText('العربية', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await openSara(page);
  await page.getByRole('button', { name: 'إرفاق' }).click();
  await page.getByRole('menuitem', { name: 'القوالب' }).click();
  await expect(page.getByRole('dialog', { name: 'القوالب' })).toBeVisible();
  await shot(page, 'inbox-templates-dark-ar');
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await page.goto('/settings');
  await page.getByText('English', { exact: true }).click();
  await page.getByText('Light', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});

test('a new customer message appears at once, without waiting for the next check', async ({
  page,
}) => {
  await signInFounder(page);
  // The page reports when live updates are connected; the screens then check only every 30 s.
  const ready = page.waitForResponse((r) => r.url().endsWith('/api/v1/live') && r.status() === 200);
  const log = await openSara(page);
  await ready;
  // Let the first refresh after connecting settle, so only a live update can show the message.
  await page.waitForTimeout(1500);
  await customerWrites(page, 'wamid.E2E-LIVE1', 'Live: is my appointment confirmed?', {
    name: 'Sara Ali',
    waId: '971509876543',
  });
  await expect(log.getByText('Live: is my appointment confirmed?')).toBeVisible({
    timeout: 6_000,
  });
  // The chat list too (the first "Sara Ali" button is her row; the second is the chat header).
  const row = page.getByRole('button', { name: /Sara Ali/ }).first();
  await expect(row).toContainText('Live: is my appointment confirmed?', { timeout: 6_000 });
});

test('new-message alerts on Chats and the tab, and the Unread and Waiting filters', async ({
  page,
}) => {
  await signInFounder(page);
  await page.goto('/settings');
  const card = page.getByRole('heading', { name: 'Chat alerts' });
  await expect(card).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Play a sound' })).toBeChecked();

  await page.getByRole('link', { name: 'Chats' }).first().click();
  await customerWrites(page, 'wamid.E2E-ALERT1', 'Is the embassy open on Friday?', {
    name: 'Nadia Rahman',
    waId: '971507770101',
  });
  const row = page.getByRole('button', { name: /Nadia Rahman/ }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  // The Chats link and the browser tab both carry the number of unread chats.
  await expect(page.getByRole('link', { name: /unread chats?/ }).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(page).toHaveTitle(/^\(\d+\) /);

  await page.getByRole('button', { name: 'Unread', exact: true }).click();
  await expect(row).toBeVisible();
  await row.click();
  await expect(
    page.getByRole('log', { name: 'Messages' }).getByText('Is the embassy open on Friday?'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Unread', exact: true }).click();
  await page.getByRole('button', { name: 'Waiting for reply' }).click();
  await expect(page.getByRole('button', { name: 'Waiting for reply' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(row).toBeVisible();
  await shot(page, 'inbox-filters-light-en');
});

test('new customers are handed out automatically to the people chosen', async ({ page }) => {
  await signInFounder(page);
  await page.goto('/inbox/assign');
  const share = page.locator('fieldset').first();
  await expect(page.getByRole('heading', { name: 'Share new chats automatically' })).toBeVisible();
  await expect(share.getByText('Off: new chats wait for someone to take them.')).toBeVisible();
  const box = share.getByRole('checkbox').first();
  const person = (
    (await box.locator('xpath=..').locator('span').first().textContent()) ?? ''
  ).trim();
  await box.check();
  await share.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('New chats now go to 1 person.').first()).toBeVisible();
  await expect(share.getByText(`New chats are shared among: ${person}.`)).toBeVisible();
  await shot(page, 'inbox-auto-assign-light-en');
  await expectAccessible(page);

  await customerWrites(page, 'wamid.E2E-AUTO1', 'First time writing to you', {
    name: 'Yusuf Karim',
    waId: '971507770102',
  });
  await page.goto('/inbox');
  const row = page.getByRole('button', { name: /Yusuf Karim/ }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText(`With ${person}`);

  // Back to the queue for the tests below.
  await page.goto('/inbox/assign');
  await share.getByRole('button', { name: 'Choose nobody' }).click();
  await share.getByRole('button', { name: 'Save' }).click();
  await expect(
    page.getByText('New chats will wait for someone to take them.').first(),
  ).toBeVisible();
});

test('customers from an ad go to the people chosen for that ad', async ({ page }) => {
  await signInFounder(page);
  const ad = {
    source_url: 'https://fb.me/e2e-ad',
    source_id: '120210000000777',
    source_type: 'ad',
    headline: 'UK visit visa in 15 days',
    body: 'Tap to chat with our visa team',
  };
  await page.goto('/inbox/assign');
  await expect(page.getByRole('heading', { name: 'New chats by ad' })).toBeVisible();
  await expect(
    page.getByText('No customer has come from an ad yet.', { exact: false }),
  ).toBeVisible();

  await customerWrites(
    page,
    'wamid.E2E-AD1',
    'Is this offer still open?',
    { name: 'Farah Ad', waId: '971507770103' },
    new Date(),
    ad,
  );
  // The worker files the message a moment later; the ad appears once it has.
  const card = page.locator('fieldset', { hasText: 'UK visit visa in 15 days' });
  await expect(async () => {
    await page.reload();
    await expect(card).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(card.getByText(/1 chat/)).toBeVisible();
  await expect(card.getByRole('link', { name: 'Open the ad' })).toHaveAttribute(
    'href',
    'https://fb.me/e2e-ad',
  );
  const box = card.getByRole('checkbox').first();
  const person = (
    (await box.locator('xpath=..').locator('span').first().textContent()) ?? ''
  ).trim();
  await box.check();
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByText(`New chats are shared among: ${person}.`)).toBeVisible();
  await shot(page, 'inbox-ads-assign-light-en');
  await expectAccessible(page);

  await customerWrites(
    page,
    'wamid.E2E-AD2',
    'I saw your ad',
    { name: 'Karim Ad', waId: '971507770104' },
    new Date(),
    ad,
  );
  await page.goto('/inbox');
  const row = page.getByRole('button', { name: /Karim Ad/ }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText(`With ${person}`);
  await expect(row).toContainText('Ad');
  await row.click();
  await page.getByRole('button', { name: 'Contact info' }).click();
  const info = page.getByRole('complementary', { name: 'Contact info' });
  await expect(info.getByRole('link', { name: 'UK visit visa in 15 days' })).toBeVisible();
});

test('Clients lists everyone chatted with, filters by kind, and opens the chat', async ({
  page,
}) => {
  await signInFounder(page);
  await page.getByRole('link', { name: 'Clients' }).first().click();
  await expect(page.getByRole('heading', { name: 'Clients', level: 1 })).toBeVisible();
  const table = page.getByRole('table');
  await expect(table.getByRole('link', { name: /Yusuf Karim/ })).toBeVisible();
  await page.getByLabel('Search by name or phone').fill('7770102');
  await expect(table.getByRole('row')).toHaveCount(2);
  await page.getByRole('combobox', { name: 'Kind' }).selectOption({ label: 'Company' });
  await expect(page.getByText('No clients match.')).toBeVisible();
  await page.getByRole('combobox', { name: 'Kind' }).selectOption({ label: 'All kinds' });
  await shot(page, 'clients-light-en');
  await expectAccessible(page);
  await table.getByRole('link', { name: /Yusuf Karim/ }).click();
  await expect(page).toHaveURL(/\/inbox\?c=/);
  await expect(
    page.getByRole('log', { name: 'Messages' }).getByText('First time writing to you'),
  ).toBeVisible();
});

test('a new chat from a phone number, then labels to sort chats', async ({ page }) => {
  await signInFounder(page);
  await page.goto('/inbox');
  await page.getByRole('button', { name: 'New chat' }).click();
  const start = page.getByRole('dialog', { name: 'New chat' });
  // A local number without the country code is refused with a plain explanation.
  await start.getByLabel("Customer's WhatsApp number").fill('050 777 0001');
  await start.getByRole('button', { name: 'Open chat' }).click();
  await expect(start.getByText(/full number with the country code/)).toBeVisible();
  await start.getByLabel("Customer's WhatsApp number").fill('+971 50 777 0001');
  await start.getByLabel('Name (optional)').fill('Omar Haddad');
  await shot(page, 'inbox-new-chat-light-en');
  await expectAccessible(page);
  await start.getByRole('button', { name: 'Open chat' }).click();
  await expect(start).toHaveCount(0);
  await expect(page).toHaveURL(/\/inbox\?c=/);
  const chat = page.getByRole('region', { name: 'Omar Haddad' });
  await expect(chat).toBeVisible();
  // He has never written, so WhatsApp only allows a template first.
  await expect(chat.getByRole('button', { name: 'Send a template' })).toBeVisible();

  // The same number again opens the same chat rather than a second one.
  const firstUrl = page.url();
  await page.getByRole('button', { name: 'New chat' }).click();
  await start.getByLabel("Customer's WhatsApp number").fill('00971507770001');
  await start.getByRole('button', { name: 'Open chat' }).click();
  await expect(page).toHaveURL(firstUrl);

  // Labels: a manager adds one from the chat, ticks it, and it shows on the chat and in the list.
  await page.getByRole('button', { name: 'Contact info' }).click();
  const panel = page.getByRole('complementary', { name: 'Contact info' });
  await expect(panel.getByText('No labels on this chat.')).toBeVisible();
  await panel.getByRole('button', { name: 'Change' }).click();
  await page.getByRole('button', { name: 'Manage labels' }).click();
  const manage = page.getByRole('dialog', { name: 'Manage labels' });
  await manage.getByRole('button', { name: 'Add label' }).click();
  await manage.getByLabel('Label name').fill('New lead');
  await manage.getByRole('button', { name: 'Blue' }).click();
  await manage.getByRole('button', { name: 'Save' }).click();
  await expect(manage.getByText('New lead')).toBeVisible();
  // Names are unique, whatever the capitals.
  await manage.getByRole('button', { name: 'Add label' }).click();
  await manage.getByLabel('Label name').fill('new LEAD');
  await manage.getByRole('button', { name: 'Save' }).click();
  await expect(manage.getByText('A label with this name exists.')).toBeVisible();
  await manage.getByRole('button', { name: 'Cancel' }).click();
  await shot(page, 'inbox-labels-manage-light-en');
  await expectAccessible(page);
  await page.keyboard.press('Escape');

  const pick = page.getByRole('dialog', { name: 'Labels for this chat' });
  await pick.getByLabel('New lead').check();
  await pick.getByRole('button', { name: 'Save' }).click();
  await expect(pick).toHaveCount(0);
  await expect(panel.getByText('New lead')).toBeVisible();
  const row = page.getByRole('button', { name: /Omar Haddad/ }).first();
  await expect(row).toContainText('New lead');

  // The person's details can be fixed from the chat.
  await panel.getByRole('button', { name: 'Edit details' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit details' });
  await edit.getByLabel('Kind of contact').selectOption({ label: 'Client' });
  await edit.getByLabel('Preferred language').selectOption({ label: 'Arabic' });
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(edit).toHaveCount(0);
  await expect(panel.getByText('Client', { exact: true })).toBeVisible();
  await expect(panel.getByText('Arabic', { exact: true })).toBeVisible();

  // Filtering by the label leaves only the labelled chats.
  await page.getByLabel('Filter by label').selectOption({ label: 'New lead (1)' });
  await expect(page.getByRole('button', { name: /Omar Haddad/ }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Sara Ali/ })).toHaveCount(0);
  await page.getByLabel('Filter by label').selectOption({ label: 'All labels' });
  await expect(page.getByRole('button', { name: /Sara Ali/ }).first()).toBeVisible();

  // The same screens in Arabic and dark mode.
  await page.goto('/settings');
  await page.getByText('Dark', { exact: true }).click();
  await page.getByText('العربية', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.goto(firstUrl);
  await page.getByRole('button', { name: 'معلومات جهة الاتصال' }).click();
  await expect(
    page.getByRole('complementary', { name: 'معلومات جهة الاتصال' }).getByText('New lead'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'محادثة جديدة' }).click();
  await expect(page.getByRole('dialog', { name: 'محادثة جديدة' })).toBeVisible();
  await shot(page, 'inbox-new-chat-dark-ar');
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await page.goto('/settings');
  await page.getByText('English', { exact: true }).click();
  await page.getByText('Light', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});
