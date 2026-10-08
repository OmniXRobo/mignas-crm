#!/usr/bin/env node
// Rebrands the whole kit (crm/ and mobile/) from the brand it carries now to the one in brand.json.
//
//   node rebrand.mjs            show what would change, change nothing
//   node rebrand.mjs --apply    make the changes
//
// The brand the kit carries now is recorded in .applied-brand.json. Every name, domain, email,
// phone and app id in it is replaced, in one pass per file, by the matching value in brand.json,
// so running it twice, or rebranding again later, is safe. Colours, fonts, time zone and currency
// are not text swaps: CUSTOMIZE.md says how Claude applies them.
// No packages needed: Node 20 or newer.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const APPLY = process.argv.includes('--apply');
const TARGET_FILE = join(ROOT, 'brand.json');
const APPLIED_FILE = join(ROOT, '.applied-brand.json');

/** Text fields swapped everywhere, in this order of preference when two could match. */
const TEXT_FIELDS = [
  'mobileAppId',
  'contactEmail',
  'crmNameArabic',
  'companyLegalNameArabic',
  'companyShortNameArabic',
  'crmName',
  'companyLegalName',
  'companyShortName',
  'domain',
  'phone',
];
/** Address fields, swapped only in the web app's translation files (they are common words elsewhere). */
const ADDRESS_FIELDS = ['addressLong', 'addressLongArabic', 'addressShort', 'addressShortArabic'];
const MESSAGE_FILES = /^crm\/apps\/web\/src\/messages\/[a-z]+\.json$/;

const SKIP_DIRS = new Set(['node_modules', '.git', '.next', '.turbo', 'dist', 'build', '.gradle', 'Pods', 'DerivedData', 'coverage', 'test-results', 'playwright-report']);
const SKIP_FILES = new Set(['pnpm-lock.yaml', 'package-lock.json', 'brand.json', '.applied-brand.json', 'rebrand.mjs']);
const BINARY = /\.(png|jpe?g|gif|webp|ico|icns|jar|apk|aab|zip|gz|pdf|woff2?|ttf|otf|mp3|mp4|ogg|wav|keystore|jks)$/i;

function fail(msg) {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    fail(`${relative(ROOT, file)} could not be read: ${e.message}`);
  }
}

function validate(b) {
  const problems = [];
  for (const f of [...TEXT_FIELDS, ...ADDRESS_FIELDS]) {
    const v = b[f];
    if (typeof v !== 'string' || v.trim() === '') problems.push(`${f} is empty`);
    else if (/["\\`<>{}$|^*?()[\]]/.test(v)) problems.push(`${f} has a character that is not allowed (" \\ \` < > { } $ | ^ * ? ( ) [ ]): ${v}`);
  }
  if (b.domain && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(b.domain)) problems.push(`domain should look like yourcompany.com (no https://, no www.): ${b.domain}`);
  if (b.contactEmail && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(b.contactEmail)) problems.push(`contactEmail is not an email: ${b.contactEmail}`);
  if (b.mobileAppId && !/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){2,}$/.test(b.mobileAppId)) problems.push(`mobileAppId should look like com.yourcompany.crm (lower case, dots): ${b.mobileAppId}`);
  if (b.crmName && b.crmName.length > 40) problems.push('crmName must be 40 characters or fewer (Google Authenticator shows it)');
  if (problems.length) fail(`brand.json needs fixing:\n  - ${problems.join('\n  - ')}`);
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) {
      if (!SKIP_DIRS.has(name)) walk(p, out);
    } else if (!SKIP_FILES.has(name) && !BINARY.test(name)) out.push(p);
  }
  return out;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function replacer(from, to, fields) {
  const pairs = fields.filter((f) => from[f] !== to[f]).map((f) => [from[f], to[f]]);
  if (!pairs.length) return null;
  pairs.sort((a, b) => b[0].length - a[0].length);
  const map = new Map(pairs);
  const re = new RegExp(pairs.map(([f]) => escapeRe(f)).join('|'), 'g');
  return (text) => text.replace(re, (m) => map.get(m));
}

const from = readJson(APPLIED_FILE);
const to = readJson(TARGET_FILE);
validate(to);

const swapText = replacer(from, to, TEXT_FIELDS);
const swapAddress = replacer(from, to, ADDRESS_FIELDS);
const changed = [];
for (const file of walk(ROOT)) {
  const rel = relative(ROOT, file).split('\\').join('/');
  const before = readFileSync(file);
  if (before.includes(0)) continue; // binary
  let text = before.toString('utf8');
  if (swapText) text = swapText(text);
  if (swapAddress && MESSAGE_FILES.test(rel)) text = swapAddress(text);
  if (text !== before.toString('utf8')) {
    changed.push(rel);
    if (APPLY) writeFileSync(file, text);
  }
}

// Android keeps Java sources in folders named after the app id.
const moves = [];
if (from.mobileAppId !== to.mobileAppId) {
  const javaRoot = join(ROOT, 'mobile/android/app/src/main/java');
  const src = join(javaRoot, ...from.mobileAppId.split('.'));
  const dest = join(javaRoot, ...to.mobileAppId.split('.'));
  if (existsSync(src)) {
    moves.push([src, dest]);
    if (APPLY) {
      mkdirSync(dirname(dest), { recursive: true });
      renameSync(src, dest);
      // Remove the old, now empty parent folders.
      for (let d = dirname(src); d.startsWith(javaRoot) && d !== javaRoot; d = dirname(d)) {
        if (readdirSync(d).length) break;
        rmdirSync(d);
      }
    }
  }
}

// The logo: one file serves the web app, favicons and the phone app.
let logoCopied = false;
if (to.logoFile) {
  const logo = resolve(ROOT, to.logoFile);
  if (!existsSync(logo)) fail(`logoFile not found: ${to.logoFile}`);
  if (!logo.toLowerCase().endsWith('.png')) fail('logoFile must be a PNG (ideally square, 1024 px or more, clear background)');
  const targets = ['crm/brand/logo-transparent.png', 'mobile/www/logo.png'].map((p) => join(ROOT, p));
  if (targets.some((t) => resolve(t) !== logo && !readFileSync(t).equals(readFileSync(logo)))) {
    logoCopied = true;
    if (APPLY) for (const t of targets) if (resolve(t) !== logo) copyFileSync(logo, t);
  }
}

console.log(`${APPLY ? 'Changed' : 'Would change'} ${changed.length} files:`);
for (const f of changed) console.log(`  ${f}`);
for (const [s, d] of moves) console.log(`${APPLY ? 'Moved' : 'Would move'} ${relative(ROOT, s)} → ${relative(ROOT, d)}`);
if (logoCopied) console.log(`${APPLY ? 'Copied' : 'Would copy'} ${to.logoFile} → crm/brand/logo-transparent.png and mobile/www/logo.png`);

if (!APPLY) {
  console.log('\nNothing was changed. Run again with --apply to make these changes.');
} else {
  writeFileSync(APPLIED_FILE, `${JSON.stringify(to, null, 2)}\n`);
  console.log('\n✓ Done. .applied-brand.json now records this brand.');
  if (logoCopied) console.log('Next: rebuild the icons (CUSTOMIZE.md, step 4): `pnpm icons` in crm/, `npm run assets` in mobile/.');
}
