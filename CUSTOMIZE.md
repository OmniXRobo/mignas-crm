# Customising the kit for a new company

Do these steps in order. Steps 1–4 are mechanical; steps 5–8 need judgement (Claude does them). After every step the checks in step 9 must stay green.

## 1. Fill in `brand.json`

| Field | What to put | Example |
|---|---|---|
| `companyLegalName` | Registered name, as on invoices | `Star Tours LLC` |
| `companyShortName` | Name customers use | `Star Tours` |
| `crmName` | Name of the app (≤ 40 characters; shown in Google Authenticator, the browser tab and the phone) | `Star Tours CRM` |
| `companyLegalNameArabic`, `companyShortNameArabic`, `crmNameArabic` | The same three in Arabic | `ستار تورز ذ.م.م` · `ستار تورز` · `نظام ستار تورز` |
| `domain` | The company's domain, no `https://`, no `www.` | `startours.ae` |
| `contactEmail` | Public email shown on the portal, careers and privacy pages | `info@startours.ae` |
| `phone` | Public phone / WhatsApp, as it should be printed | `+971 4 123 4567` |
| `addressShort`, `addressShortArabic` | City and country, short | `Dubai, UAE` · `دبي، الإمارات` |
| `addressLong`, `addressLongArabic` | City and country, long | `Dubai, United Arab Emirates` · `دبي، الإمارات العربية المتحدة` |
| `mobileAppId` | Phone app id: reversed domain + `.crm`, lower case. **Never change it after the first install on phones.** | `ae.startours.crm` |
| `logoFile` | Path (from this folder) to the company's logo: square PNG, clear background, 1024 px or more | `logo.png` |
| `colors.primary`, `colors.accent` | Main colour (buttons, header) and highlight colour | `#0B5FA5`, `#F2A900` |
| `font.latin`, `font.arabic` | Google font names | `Poppins`, `Cairo` |
| `timezone`, `baseCurrency` | IANA time zone and ISO currency | `Asia/Dubai`, `AED` |

Values may not contain `" \ \` < > { } $ | ^ * ? ( ) [ ]`. The script checks this.

The staff app is served at `crm.<domain>`, clients at `my.<domain>`, webhooks at `api.<domain>`, files at `files.<domain>`, jobs at `careers.<domain>`.

## 2. Preview, then apply

```sh
node rebrand.mjs           # lists every file it would change; changes nothing
node rebrand.mjs --apply   # makes the changes and records them in .applied-brand.json
```

It swaps the old names, domain, email, phone, Arabic names and app id in both `crm/` and `mobile/` (code, translations, tests, docs, Android and iOS projects), moves the Android Java folder to match the new app id, and copies the logo into `crm/brand/` and `mobile/www/`. Safe to run again; a later change of `brand.json` rebrands from the current state.

## 3. Search for anything left over

```sh
grep -rniI --exclude-dir=node_modules -e "demo travel" -e "demotravel" -e "ديمو" crm mobile
```

Should print nothing (on a second rebrand, search for the previous brand instead). Test-only addresses such as `founder@demo.test` are fine.

## 4. Rebuild the icons

```sh
cd crm && pnpm install && pnpm icons                 # web logo, favicons, PWA icons
cd ../mobile && npm ci && npm run assets && npx cap copy   # Android and iOS icons, splash screens
```

`npm run assets` also writes `mobile/icons/` and `manifest.json` files the app doesn't use; delete them.

## 5. Colours

The theme ids (`classic-green`, `green-gold`, …) are internal and stored per user, so keep them. Change the colours instead:

- `crm/packages/ui/src/tokens.ts`: rewrite the `classic-green` palette (light and dark) from `colors.primary` and `colors.accent`; adjust the three alternates or leave them. `pnpm --filter @flydesk/ui test` proves every text colour meets WCAG AA (4.5:1) and every UI colour 3:1; darken or lighten until it passes.
- The theme's label: `theme_classic-green` in `crm/apps/web/src/messages/en.json` and `ar.json` (for example "Star Tours Blue").
- Hard-coded copies of the main colour `#008069`: `crm/apps/web/src/app/layout.tsx` (browser bar), `crm/apps/web/src/app/manifest.ts`, `crm/apps/worker/src/fcm.ts` (notification accent), `mobile/capacitor.config.json` (status bar), `mobile/www/offline.html`, `mobile/android/app/src/main/res/values/colors.xml`.
- `crm/docs/ui/DESIGN_TOKENS.md`: record the new values.

## 6. Font

- `crm/apps/web/package.json`: replace `@fontsource-variable/inter` / `@fontsource/ibm-plex-sans-arabic` with the `@fontsource` packages for the new fonts (`pnpm --filter @flydesk/web add …`).
- `crm/apps/web/src/app/layout.tsx`: the font imports at the top.
- `crm/apps/web/src/app/globals.css`: `--font-sans`.
- Fonts are bundled with the app (no Google Fonts requests), which keeps the strict CSP intact.

## 7. Time zone and currency (only if not Asia/Dubai / AED)

Defaults live in `crm/packages/db/prisma/schema.prisma` (organization and user `timezone`, `baseCurrency`; change with a new migration, never by editing an old one), `crm/apps/worker/src/env.ts` and `crm/.env.example` (`SCHEDULE_TIMEZONE`), `crm/apps/web/src/i18n/request.ts`, `crm/apps/web/src/lib/format.ts`, `crm/apps/web/src/components/recruitment/reminder.tsx`, and the salary label "AED a month" in the translations and recruitment contract.

## 8. Business fit

`crm/docs/MASTER_PROMPT.md` Section 1 describes the company's services (the kit's sample is a travel and visa agency). Rewrite it for the new company, then check which planned modules (visa and immigration cases, bookings, …) the company needs. Built features work for any business that sells over WhatsApp; unbuilt phases can be re-scoped before they are built.

## 9. Checks (all must pass)

```sh
cd crm
pnpm install --frozen-lockfile
pnpm typecheck && pnpm lint && pnpm test && pnpm format:check
pnpm test:integration    # needs Docker
pnpm test:e2e            # needs Postgres, Redis, MinIO, ClamAV and Mailpit (infra/docker-compose.dev.yml) plus the API, worker and web running; see docs/RUNBOOK.md
```

Then install the server (`crm/docs/DEPLOYMENT.md`), connect WhatsApp (`guides/connect-whatsapp-number.md`) and build the phone app (`guides/phone-app.md`).
