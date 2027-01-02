# PROGRESS — single source of truth

Legend: ✅ done · 🟡 in progress · ⏸ waiting on Founder · ⬜ not started

This is **kit baseline 1.0**: a rebrandable copy of a CRM that runs in production for another company. Everything marked ✅ below is built, tested and in daily use there. A new company starts from this baseline; record its own progress from the "New company" section down.

| Phase                   | Scope                                                                                                                                                                                                         | Status                                                      | Sign-off |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------- |
| Kick-off                | Section 20 steps 1–3: understanding, CLAUDE.md, docs skeleton, architecture, data model, RBAC, migration plan, security outline, UI spec + tokens                                                             | ✅ in the kit                                               | —        |
| 0 Foundations           | Repo, CI, Docker dev env, design system + tokens, auth + MFA, RBAC engine + permission tests, audit log, i18n EN/AR RTL, app shells L0–L4, staging on Contabo with TLS, backups, monitoring                   | ✅ in the kit                                               | —        |
| 1 Omnichannel Workspace | WhatsApp Cloud API messaging, webhooks, media pipeline, templates, 24h window, assignment, notes, quick replies, labels, contact panel, realtime, Instagram + Messenger, mobile layout · **Respond.io M0–M2** | 🟡 WhatsApp done; Instagram, Messenger, Respond.io M3+ open | —        |
| 2 Sales and Money       | Contacts, leads, pipelines, quotes, invoices, payments (first gateway), tasks/calendar, core dashboards · **Respond.io M3**                                                                                   | ⬜                                                          | —        |
| 3 Cases                 | Visa + immigration case management, document vault, OCR, e-sign, client portal                                                                                                                                | ⬜                                                          | —        |
| 4 Bookings              | Flights, hotels, cruise, bus, insurance, transfers, packages, itineraries, suppliers, payables, commissions                                                                                                   | ⬜                                                          | —        |
| 5 HR                    | Recruitment ATS, careers page, recruitment bot, People module                                                                                                                                                 | 🟡 ATS core and careers page done                           | —        |
| 6 Growth                | Automation builder, bot builder, broadcasts, attribution (Lead Ads, CTWA, Marketing API, CAPI; Google Ads optional), AI assist                                                                                | ⬜                                                          | —        |
| 7 Advanced              | WhatsApp Calling (WebRTC + coturn), custom report builder, Founder cockpit with 3D globe                                                                                                                      | 🟡 WhatsApp calling done                                    | —        |
| 8 Hardening and Go-Live | Load tests, security review, a11y audit, DR drill, UAT, training, **Respond.io M4–M6 cutover**, 2 weeks hypercare, **M7 decommission** after sign-off                                                         | ⬜                                                          | —        |

## Built in the baseline

- Foundations: pnpm/Turborepo monorepo, TypeScript strict, CI and release workflows, Docker images (api, web, worker, migrate), Compose with profiles, Caddy TLS, server hardening script, deploy with automatic rollback, nightly backups and a weekly restore test, Prometheus/Loki/Alloy/Grafana, Uptime Kuma, GlitchTip.
- Sign-in: email or staff ID + password, Google Authenticator once per device (ADR 0008, 0009), 30-day sliding sessions, temporary passwords (ADR 0023), invites, forced first-password change.
- Roles: Founder (hidden from everyone, ADR 0015), Owners, Admins, managers, staff and clients; RBAC/ABAC engine with a permission-matrix test suite (ADR 0025 staff IDs and Admin role); audit log (partitioned, hash-chained); field encryption (AES-256-GCM); feature flags.
- Web: staff app and client portal on two hosts (ADR 0010), English and Arabic RTL, light/dark, four colour themes, text size, public privacy page, PWA icons.
- WhatsApp workspace (Meta Cloud API, ADR 0016): Settings > WhatsApp connection (App ID, App Secret and number token stored encrypted; health checks), signed webhook intake, BSUID-first contact matching, chat list (Mine / Unassigned / All, Unread, Waiting for reply, labels, search, endless scroll), WhatsApp-style conversation with ticks, reactions, quoted replies, internal notes, contact panel, 24-hour window; photos, videos, documents, audio, voice notes, locations both ways, virus-scanned and stored privately; forwarding; quick replies; templates with variables (ADR 0019); blue ticks; live updates (ADR 0020); new chat by number and shared labels (ADR 0021); bulk assignment and automatic sharing of new chats per number (ADR 0027); chats routed by Facebook/Instagram ad (ADR 0028); sound, tab-count and desktop alerts.
- WhatsApp calls in the browser (ADR 0018), switched per number.
- Respond.io import (ADR 0026): API export or Data export CSVs, idempotent, with a reconciliation report and dry run.
- Recruitment ATS (ADR 0017, 0022, 0024): jobs with stage boards, candidates (pay hidden by permission), interviews with panels and scorecards, CVs, WhatsApp interview reminders by template, public careers page with apply form.
- Phone app (../mobile, ADR 0029): Android APK and iOS project wrapping the staff app, with push notifications for new chats through Firebase.
- Client app for Android (../mobile-portal): wraps the client portal with a full-screen live MT5 view and trade, order and licence notifications; clients download it from the "App download for Android" card on the portal home page, with plain install steps in English and Arabic.

## Not built yet (Phases 2–8 of the spec)

Instagram and Messenger channels, contacts/leads pipelines, quotes, invoices and payments, visa and immigration case management, document vault and e-sign, bookings and suppliers, automation and bot builders, broadcasts, marketing attribution, AI assist, custom reports, Founder cockpit, and the Phase 8 hardening/go-live work.

## New company: Mignas LLC (Omnix CRM_3)

Business: subscriptions to our MT5 trading robots (EAs), sold for USDT, plus the WhatsApp sales
inbox. Repo: github.com/OmniXRobo/omnix-crm-3 (`main`). Staff `crm.mignasllc.com`, clients
`my.mignasllc.com`: CRM_3 is the upgrade of CRM_2 and replaces it at CRM_2's own addresses.

Set-up:

- ✅ brand.json filled in and rebrand applied; Mignas logo and icons; kit colours and fonts kept
- ✅ Recruitment, interviews, visa and immigration removed (item 4)
- ✅ Typecheck, lint, unit and integration tests green; e2e being brought to green in CI
- ✅ Founder details received (entered only on the server at first seed, never in the repo); public WhatsApp number +971 58 543 4383 in brand.json (the same number CRM_2 uses, so its chats continue in the same threads after the move)
- ✅ Two IB brokers (MultiBank, XM): Store settings > IB links once the server runs; IB accounts are checked by staff in the brokers' IB portals (no IB API key)
- ⏸ Wallet addresses (typed into Store settings, not chat) and TronGrid key (server `.env`)
- ✅ Server installed on Contabo in `/opt/omnix3` as compose project `omnix3` (loopback ports web 43000, api 44000, minio 49900). Never use the kit's `flydesk` name or `/srv/flydesk` there: that is Fly Visa's live CRM on the same server. soft. and my.mignasllc.com switched to CRM_3 on 2026-10-09; WhatsApp sending and receiving confirmed. CRM_2 kept running without an address as a fallback until the owner says to retire it
- ⬜ WhatsApp number connected (../guides/connect-whatsapp-number.md)
- ✅ CRM_2 data moved (item 21) with `/opt/omnix3/import/crm2-import.mjs` on the server: 9 staff (passwords carried over), 423+3 clients, 424 chats, 5,371+16 messages, 3,265 assignment events, 9 quick replies, 18 templates, ad routing; counts matched. CRM_2's website products and pipeline stages were not moved
- ⬜ Phone app with the company's own signing key and a new Firebase project (item 22)

The owner's 24 needs:

| #   | Need                                                              | Status | Where                                                                                      |
| --- | ----------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------ |
| 1   | EAs with monthly, yearly, lifetime plans; licence, presets, guide | ✅     | Portal Store and Licences; ADR 0031                                                        |
| 2   | One interface for Staff, Admins, Owners, Founder                  | ✅     | Staff app, permissions decide what shows                                                   |
| 3   | Founder hidden from everyone                                      | ✅     | ADR 0015                                                                                   |
| 4   | No recruitment, interviews, visa, immigration                     | ✅     |                                                                                            |
| 5   | IB link prominent; free EA on IB accounts; EA run on our server   | ✅     | Portal header/sidebar, MT5 accounts, `ea-tools/agent`, docs/integrations/mt5-agent.md      |
| 6   | EA performance PDFs                                               | ✅     | EA files of kind "Performance PDF"                                                         |
| 7   | USDT by QR or address, receipt, automatic chain check, key shown  | ✅     | Checkout; docs/integrations/crypto-payments.md                                             |
| 8   | One client can hold every EA                                      | ✅     |                                                                                            |
| 9   | Kit colours, theme, quality, settings, WhatsApp connection        | ✅     |                                                                                            |
| 10  | Signed in until Sign out; switch accounts on one device           | ✅     | 30-day sliding sessions                                                                    |
| 11  | Auto-assign per ad; reassignment moves access and history         | ✅     | ADR 0028, 0032                                                                             |
| 12  | Who assigned and when; Founder shows as System Assign             | ✅     | ADR 0032                                                                                   |
| 13  | Voice note pause, scrub, delete before sending                    | ✅     |                                                                                            |
| 14  | At least 6 months of chat history                                 | ✅     | Nothing deletes messages; the chat pages back through the full history                     |
| 15  | Export a client's chats without media                             | ✅     | Contact panel > Export chat (.txt)                                                         |
| 16  | Editable quick replies                                            | ✅     | Admins and above                                                                           |
| 17  | Templates after 24 hours                                          | ✅     | ADR 0019                                                                                   |
| 18  | Our MT5 trading live on the client dashboard                      | ✅     | `ea-tools/live-feed/OmniXLiveFeed.mq5`                                                     |
| 19  | Sidebar                                                           | ✅     | Both apps; drawer on phones                                                                |
| 20  | Light/dark switch                                                 | ✅     | Header of both apps                                                                        |
| 21  | Move everything from CRM_2                                        | ✅     | Moved 2026-10-09, counts matched                                                           |
| 22  | Firebase for notifications and the APK                            | ⬜     | docs/integrations/firebase-fcm.md; steps given when the app is built                       |
| 23  | Room for an AI customer-care agent                                | ✅     | ADR 0033, flag `ai.customer_care` (off)                                                    |
| 24  | Call button on every WhatsApp chat                                | ✅     | WhatsApp calling in the browser (ADR 0018), switched on per number in WhatsApp connection  |
| 25  | Consultants' WhatsApp Business app chats mirrored, replies in CRM | 🟡     | ADR 0034, 0053; built, waits for Tech Provider status and an Embedded Signup configuration |
| 26  | Chat history older than 6 months                                  | ✅     | ADR 0035: import WhatsApp "Export chat" files per chat; nothing is ever deleted            |

## Second business: Mignas LLC (Business & Investment Consultancy)

Same code, its own server, domain, Meta app and data; business-specific parts behind modules and
settings (ADR 0036). Dubai WhatsApp number +971 58 543 4383, contact info.mignas@gmail.com.

| #   | Need                                                      | Status | Where                                                                                                     |
| --- | --------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------- |
| M1  | WhatsApp API chat: voice, calls, location, photos, files  | ✅     | Inbox                                                                                                     |
| M2  | Roles, sign-in, create users                              | ✅     | Users, Roles                                                                                              |
| M3  | Consultants' WhatsApp Business app chats in the CRM       | 🟡     | ADR 0034; built, owner + managers only; waits for Tech Provider status                                    |
| M4  | Hide the EA / forex store                                 | ✅     | ADR 0036, flag `module.ea_store` off                                                                      |
| M5  | Status of each client, filters                            | ✅     | ADR 0037; contact panel, chat list, Clients page                                                          |
| M6  | Chat dashboard by status and consultant                   | ✅     | ADR 0038; home page                                                                                       |
| M7  | Files page with folders; share internal and external      | ✅     | ADR 0039; /files                                                                                          |
| M8  | Create templates and submit them for approval             | ✅     | ADR 0040; /templates                                                                                      |
| M9  | Meta lead forms auto-assigned to the linked consultant    | ✅     | ADR 0041; /leads                                                                                          |
| M10 | Catalog in chat                                           | ✅     | ADR 0042; attach menu → Products                                                                          |
| M12 | Simple sign-in: ID and password, no authenticator         | ✅     | ADR 0043, flag `auth.authenticator` off                                                                   |
| M13 | Broker statuses set up from a business profile            | ✅     | ADR 0043, `BUSINESS_PROFILE=business-broker`                                                              |
| M14 | Client board: cards by status with business details       | ✅     | ADR 0044; /board                                                                                          |
| M15 | Appointments: client and Dubai time, reminders, ringing   | ✅     | ADR 0045; /appointments, contact panel                                                                    |
| M16 | Zoom and Google Meet links from the business's accounts   | ✅     | ADR 0046; Settings → Meeting links, "Make a link" when booking                                            |
| M17 | Social pages: one inbox for comments and messages         | ✅     | ADR 0047; /social. Facebook, Instagram, X, LinkedIn, YouTube comments                                     |
| M18 | Assign social chats to one or two consultants             | ✅     | ADR 0047; consultants see only their assigned social chats                                                |
| M19 | AI post photo and caption per platform, approve, publish  | ✅     | ADR 0047; /social/posts, Social Media Manager role, plans                                                 |
| M20 | TikTok and Snapchat                                       | 🟡     | TikTok posting: M44. Snapchat by hand until Snap approves the business                                    |
| M21 | Attendance: sign in and out with location                 | ✅     | ADR 0048; /attendance, module `attendance`                                                                |
| M22 | Live location of salesmen while signed in                 | 🟡     | ADR 0048; with consent, while the CRM or app is open; no background                                       |
| M23 | Sign in and out only within the office range              | ✅     | ADR 0049; Attendance → Settings → Office range                                                            |
| M24 | Monthly late, leave and absent counts, staff told         | ✅     | ADR 0049; Attendance → Monthly and Leave; page and phone notices                                          |
| M25 | Gemini (free tier) for captions, own photos for posts     | ✅     | ADR 0050; Settings → Social media → AI; quota keeps the draft                                             |
| M26 | Social library, schedules, recurring posts, calendar      | ✅     | ADR 0051; /social/manage; by-hand tasks where no API                                                      |
| M27 | Lead automation: rules, teams, escalation, intake API     | ✅     | ADR 0052; /lead-automation; off until switched on                                                         |
| M28 | TikTok, Pinterest, YouTube, LinkedIn profile auto-post    | ✅     | YouTube ADR 0068, LinkedIn profile ADR 0069, TikTok and Pinterest M44                                     |
| M29 | Facebook and LinkedIn group library, relevance, pacing    | ✅     | ADR 0054; Group library tab; groups always posted by a person                                             |
| M30 | Any-token Page connect, AI writing, library rotation      | ✅     | ADR 0056; Reconnect button; Write with AI; posts in turn                                                  |
| M31 | Instagram check/reconnect, library uploads in production  | ✅     | ADR 0057; migration 0038; Instagram uses the Page token; upload fixes                                     |
| M32 | Group sources, posting accounts, daily group limit        | ✅     | ADR 0058; migration 0039; no API lists joined groups: exports, CSV                                        |
| M33 | Simplified social media: five screens, daily repeats      | ✅     | ADR 0061; migration 0040; groups by name, AI posts with logo, costs                                       |
| M34 | Consultants connect their own WhatsApp from My WhatsApp   | ✅     | ADR 0062; migration 0041; status, Check, Reconnect, team view                                             |
| M35 | Every post format per platform, sizes, custom AI sizes    | ✅     | ADR 0062; Reels, Stories, carousels, several photos; others by hand                                       |
| M36 | Simple consultant menu, Assign to Colleague, tasks, bell  | ✅     | ADR 0062; My Leads, Follow-ups, Tasks; admin screens API-protected                                        |
| M37 | Catalogue products added, changed, removed in the CRM     | ✅     | ADR 0063; /catalogue; migration 0042; new catalogue for a number                                          |
| M38 | Share contact cards in chats                              | ✅     | ADR 0063; attach menu → Contact                                                                           |
| M39 | Brokerage stages, client deal, consultant report          | ✅     | ADR 0064; migration 0043; /reports, My performance, new dashboard                                         |
| M40 | Company email (Hostinger) for each consultant             | ✅     | ADR 0065; migration 0044; inbox, sent, send, reply, signature                                             |
| M41 | Client board wall screen with status filters              | ✅     | ADR 0066; /board/wall                                                                                     |
| M42 | Import lead registers (Excel/CSV) for a consultant        | ✅     | ADR 0067; migration 0045; /leads → Import Leads, export, template                                         |
| M43 | X posts through Buffer's API (Free plan protected)        | ✅     | ADR 0070; migration 0047; Settings > Social media, /social/buffer                                         |
| M44 | TikTok and Pinterest posts through Buffer                 | ✅     | ADR 0071; migration 0048; fake-server tested, first real post to be checked                               |
| M45 | Connected apps: API keys for outside programs             | ✅     | ADR 0072; migration 0049; integration tested, first real app to be connected                              |
| M46 | Consultant WhatsApp by QR code, until Meta approves       | 🟡     | ADR 0073; migration 0050; tested with a fake phone, linked for real 2027-01-02, older chats to be checked |
| M47 | Social media report; posting pauses, overlaps, duplicates | ✅     | ADR 0074; migration 0051; /social/report; figures to be compared after the first live sync                |
| M11 | Branding, server, Meta app, Android and iPhone apps       | ⬜     |                                                                                                           |

Not possible with Meta's API: posting WhatsApp Status or Channel updates, receiving live location, sending from a
consultant's phone app through the CRM (the external share button opens the phone's share menu).
