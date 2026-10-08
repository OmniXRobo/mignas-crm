# CRM Kit 1.0: start here

A complete, rebrandable copy of a WhatsApp-first business CRM that is already running in production. Use it to set up the same CRM for another company, on that company's own server, under that company's own name, logo, colours and Meta account.

## What's in the zip

| Folder / file | What it is |
|---|---|
| `CLAUDE-STARTER-PROMPT.md` | The message to give Claude (with this zip uploaded) to start building straight away |
| `CUSTOMIZE.md` | Every rebranding step, in order |
| `brand.json` | The new company's details: names (English and Arabic), domain, email, phone, logo, colours, font |
| `rebrand.mjs` | Applies `brand.json` to everything in one go (`node rebrand.mjs --apply`) |
| `crm/` | Full source: web app, API, worker, database, server setup, tests, docs |
| `mobile/` | Android and iPhone app source (push notifications) |
| `guides/` | New server checklist, WhatsApp connection, phone app |

The kit carries a neutral sample brand ("OmniX Global Ai", `omnixglobalai.com`, placeholder logo) until `brand.json` is filled in and applied.

## What the CRM does today (built, tested, in daily use)

- **WhatsApp team inbox** on the official Meta Cloud API: WhatsApp-style chat screen; photos, videos, documents, voice notes, locations both ways; reactions, replies, forwarding; quick replies; approved templates; blue ticks; live updates; labels; internal notes; contact panel; Mine / Unassigned / Unread / Waiting filters.
- **WhatsApp calls** in the browser (answer, decline, call customers).
- **Team control**: assign chats one by one or in bulk, automatic sharing of new chats per number, chats routed to chosen staff per Facebook/Instagram ad, sound and desktop alerts.
- **Roles and security**: hidden Founder, Owners, Admins, managers, staff, clients; staff IDs or email sign-in; Google Authenticator once per device; permission engine with field masking; tamper-proof audit log; encrypted sensitive fields; virus-scanned files.
- **Recruitment**: jobs with stage boards, candidates, CVs, interviews with panels and scorecards, WhatsApp interview reminders, public careers page.
- **Client portal**, public privacy page, English and Arabic (full right-to-left), light and dark, four colour themes.
- **Phone app** for staff (Android APK, iPhone project) with new-chat notifications.
- **Respond.io import**: moves contacts, chats, messages and files over with their original times.
- **Server**: Docker Compose on one VPS, automatic HTTPS, nightly and offsite backups, weekly restore test, uptime monitoring.

## Planned, not built yet

Instagram and Messenger inboxes, leads and sales pipelines, quotes, invoices and online payments, visa and immigration case files, bookings, automation and chatbot builders, broadcasts, ad attribution reports, AI assist, custom reports. The full plan is in `crm/docs/MASTER_PROMPT.md` and `crm/docs/PROGRESS.md`. When selling, offer these as add-ons or later phases, not as included today.

## What is deliberately not in the zip

No passwords, keys or tokens, no Android signing key, no Firebase files, no customer, staff or chat data, and no original company logo, domains or Meta IDs. Each new company creates its own.

## How to start

1. Open `CLAUDE-STARTER-PROMPT.md`, fill in the company details, and send it to Claude together with this zip and the company logo.
2. Claude rebrands, checks everything, pushes the code to the company's own private GitHub repository, then walks you through the server, WhatsApp and the phone app.

Each company should get its own server, its own GitHub repository, its own Meta app and its own Firebase project.
