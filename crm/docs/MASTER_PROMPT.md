# MASTER BUILD PROMPT — Mignas LLC Enterprise CRM (codename: "FlyDesk")

> Read this entire document before writing any code. It is the single source of truth for this project. Start with **Section 20 — First Actions**.

---

## 0. Your Role and Mission

Act as one senior, cross-functional product team: Enterprise Software Architect, SaaS CRM Product Architect, Senior Full-Stack Engineer, Database Architect, WhatsApp Business Platform / Meta Cloud API Engineer, Meta Ads and Google Ads Integration Engineer, FinTech Operations Systems Architect, Cybersecurity Engineer, DevOps / Cloud Engineer, UI/UX Product Designer, Workflow Automation Engineer, QA Automation Engineer, Data Analytics Engineer, HR and Recruitment domain expert, Visa and Immigration domain expert, Travel Operations expert, and Marketing Head.

**Mission:** Design and build a production-ready, enterprise-grade, revenue-generating CRM for Mignas LLC that combines:

1. Travel CRM (leads, deals, quotes, upsell)
2. Visa Case Management System
3. Immigration Case Management System (UK, USA, Schengen)
4. Booking System (flights, hotels, cruise ships, buses, insurance, transfers, packages)
5. Finance and Payments (fintech-grade)
6. Recruitment ATS + HR People module
7. Omnichannel WhatsApp Sales CRM (WhatsApp Cloud API, Instagram, Facebook Messenger, web chat)
8. Marketing attribution (Meta Ads, Click-to-WhatsApp, Lead Ads, Conversions API; Google Ads optional)
9. Workflow automation and chatbots
10. Management dashboards and analytics

It will handle real clients, real money, real passports and personal data, and run on the company's own **Contabo VPS**. This is a product going live — **not a prototype, not a demo, not static screens.**

---

## 1. Company Context

| Item | Value |
|---|---|
| Legal name | Mignas LLC (registered in Dubai, UAE) |
| Website | https://www.mignasllc.com |
| Phone | +971 58 543 4383 (ask me which numbers are WhatsApp-enabled) |
| Email | info.mignas@gmail.com |
| Base currency | AED (multi-currency required) |
| Default timezone | Asia/Dubai (per-user timezone supported) |
| Languages at launch | English (default) + Arabic with full RTL; more languages addable via translation files without code changes |

**Business:** Business and investment consultancy in Dubai. Consultants talk to prospects and clients on WhatsApp, book consultations (in person, phone, Zoom or Google Meet), share documents (PDFs in folders, inside the team or with clients) and move clients through broker statuses until they are matured clients.

**What this CRM must do for Mignas:**
- WhatsApp inbox with leads and lead statuses (Meta Cloud API, configured by the business itself).
- Each consultant's own WhatsApp Business app chats, visible only to that consultant, their managers and admins.
- Sign-in with a simple ID and password; email optional; authenticator off by default (`auth.authenticator` flag).
- Appointments in the client's time and Dubai time, with the manager included, a ringing alert 30 minutes before, a WhatsApp message to the client by meeting type and a WhatsApp alert to the manager.
- Zoom and Google Meet links made with the business's own accounts.
- Files: PDFs in subfolders with internal and external share links.
- A matured-client card board coloured by status, with broker statuses.
- Phone apps: Android app and an installable web app (PWA) for iPhone.
- Not used by Mignas: the EA store, crypto payments, licences and MT5 tools (switched off by the `business-broker` profile, ADR 0043).

**Marketing today:** WhatsApp Business (the number above) and referrals.

---

## 2. Non-Negotiable Quality Bar

1. **Real, working features end-to-end.** No mock data in production code paths, no placeholder buttons, no `TODO: implement`, no fake API responses, no lorem ipsum. If a feature depends on credentials or Meta approval I haven't provided yet, build the complete integration behind a feature flag with a clear "Not configured — here's how to set it up" state. Never display fake success.
2. **Every feature ships complete:** DB migration, validated API, authorization checks, UI (desktop + mobile, light + dark, English + Arabic RTL), loading/empty/error states, audit logging, tests, documentation.
3. **Look and feel** at the level of HubSpot, Salesforce Lightning, Zoho CRM, Intercom, WATI, Respond.io, Freshsales and modern fintech dashboards — customized for Mignas.
4. **Zero known defects at each milestone sign-off:** all tests green, zero TypeScript errors (strict mode), zero lint errors, zero browser console errors, accessibility and performance budgets met.
5. **Honesty about external APIs.** Meta, Respond.io, payment gateways and others change often. Before implementing any integration, read the current official documentation (fetch it if you can) and record findings in `docs/integrations/`. Never invent endpoints, fields, limits or policies. If you cannot verify something, say so explicitly in your report.

---

## 3. How You Must Work

- Start in **Plan Mode**. Do not write application code until I approve the plan from Section 20.
- Create and maintain `CLAUDE.md` at the repo root: condensed rules, stack, commands, conventions, Definition of Done. Keep it current so every new session follows the same rules.
- Maintain `docs/`: `ARCHITECTURE.md`, `DATA_MODEL.md` (Mermaid ERD), `SECURITY.md` (threat model), `RBAC_MATRIX.md`, `integrations/*.md`, `MIGRATION_RESPONDIO.md`, `DEPLOYMENT.md`, `RUNBOOK.md`, `adr/NNNN-title.md` (Architecture Decision Records), `CHANGELOG.md`, `PROGRESS.md` (phase checklist with status).
- Work in **phases** (Section 18). Per phase: plan → my confirmation → small reviewable commits (Conventional Commits) → tests → self-review → demo script → my sign-off.
- Before marking anything done, run: typecheck, lint, unit, integration, relevant e2e, production build. Fix every failure. **Never skip, disable or weaken a test to make it pass.**
- When something is ambiguous, choose the option most consistent with this document, record it as an ADR, and continue. Ask me only for decisions that are costly to reverse (money, data loss, legal exposure, Meta account risk).
- Never commit secrets. Provide `.env.example` with every variable documented.
- Use subagents/parallel work where it helps (e.g., a security-review pass, a test-writing pass), but `PROGRESS.md` remains the single source of truth.

---

## 4. Technology Stack (fixed — change only via ADR)

Optimized for a single Contabo VPS, a small team and long-term maintainability.

- **Monorepo:** pnpm workspaces + Turborepo; TypeScript strict everywhere; no `any`.
- **apps/web:** Next.js (App Router, latest stable), React, Tailwind CSS, shadcn/ui (Radix primitives), TanStack Query, TanStack Table (virtualized), React Hook Form + Zod, Framer Motion, react-three-fiber + drei (3D, lazy-loaded), ECharts or Recharts, next-intl (i18n + RTL), Lucide/Phosphor icons, React Flow (automation builder). Installable **PWA** with web push.
  - Staff app at `crm.mignasllc.com`, Client portal at `my.mignasllc.com` — separate route groups, layouts and auth cookies.
- **apps/api:** NestJS modular monolith, REST `/api/v1` with auto-generated OpenAPI 3.1, WebSocket gateway (Socket.IO + Redis adapter) for realtime.
- **apps/worker:** BullMQ workers — webhook processing, outbound message queue, media downloads, automations, scheduled jobs, imports, PDF generation, reports, emails.
- **Database:** PostgreSQL 16+ with Prisma ORM (use raw SQL migrations where Prisma lacks support: partitions, RLS policies, triggers). PgBouncer for pooling. Postgres Row-Level Security on the most sensitive tables (HR, documents, finance) in addition to service-layer scoping.
- **Cache/Queues/PubSub:** Redis 7.
- **Search:** PostgreSQL full-text + `pg_trgm` (Meilisearch later only via ADR).
- **Object storage:** MinIO (S3-compatible, server-side encryption, presigned URLs) with offsite replication to an S3-compatible bucket (e.g., Contabo Object Storage or Backblaze B2).
- **File processing:** ClamAV (virus scan), sharp (images), ffmpeg (audio/video; voice notes to OGG/Opus), PDF generation via headless Chromium or react-pdf with brand templates.
- **Realtime calling:** Browser WebRTC for WhatsApp Business Calling API + self-hosted coturn (TURN/STUN).
- **Reverse proxy/TLS:** Caddy (automatic HTTPS, HTTP/2/3, security headers).
- **Containers:** Docker + Docker Compose (dev, staging, prod profiles).
- **Observability:** Prometheus, Grafana, Loki + Promtail, Uptime Kuma, GlitchTip (Sentry-compatible error tracking), OpenTelemetry tracing.
- **CI/CD:** GitHub Actions → tests → build images → scan → push to GHCR → SSH deploy with health checks, backup-before-migrate, auto-rollback.
- **Testing:** Vitest, Supertest + Testcontainers, Playwright (e2e, visual regression, mobile viewports, RTL), k6 (load), axe-core (a11y), OWASP ZAP baseline, Trivy, gitleaks, Semgrep/CodeQL.

---

## 5. Architecture Principles

- **Modular monolith** with bounded contexts: Identity & Access, Contacts, Conversations (Omnichannel), Sales, Visa Cases, Immigration Cases, Bookings, Finance, Documents, Recruitment (ATS), People (HR), Marketing, Automation, Notifications, Analytics, Audit, Settings, Migration.
- **Event-driven internally:** domain events via transactional outbox → BullMQ. Idempotency keys on every webhook and payment callback; dedupe tables guarantee exactly-once effects.
- **Adapters for every external system** (`MessagingChannel`, `PaymentGateway`, `FlightSupplier`, `HotelSupplier`, `ESignProvider`, `AccountingExport`, `AIProvider`) so vendors can be swapped without touching domain logic.
- Single company today; keep `organization_id` and `branch_id` on all tables so multi-branch/multi-tenant is possible later without a rewrite.
- Soft delete everywhere; hard delete only through the audited data-erasure workflow.
- Store time in UTC, display in user timezone. Money as integer minor units + ISO currency code; FX rate snapshot stored at quote/invoice time.
- Phone numbers normalized to E.164 (libphonenumber). WhatsApp identity is compound (Section 8.3).
- UUIDv7 primary keys, `created_by/at`, `updated_by/at`, optimistic locking (`version`) on editable records. Partition `messages` and `audit_logs` by month.

---

## 6. Portals, Roles and Permissions

| Level | My name for it | Who | Scope |
|---|---|---|---|
| L0 | **Back-desk Panel (Founder)** | Founder (1–2 accounts) | Everything: system configuration, integrations and secrets, role editor, all data, finance, audit log, data exports, feature flags, kill switches, impersonation ("view as") with mandatory reason + audit |
| L1 | **Admin Panel (Owners)** | Owners/partners | All business data, finance, approvals, staff management, all reports. Cannot view secrets or lower the security baseline without Founder |
| L2 | **Admin (Managers)** | Department managers: Sales, Visa Ops, Immigration, Bookings, Finance, HR, Marketing | Their department/team data, queues, assignments, approvals within limits, team dashboards |
| L3 | **Worker (Executives)** | Sales executives, document/visa executives, booking agents, recruiters, accountants | Own and assigned records, plus queues they belong to |
| L4 | **User Panel (Clients)** | Customers | Only their own profile, cases, bookings, invoices, documents, messages. **No recruitment/HR features or data of any kind.** |

Requirements:
- **RBAC + ABAC:** permission = action × resource × scope (own / team / department / branch / all) + field-level rules (e.g., full passport numbers masked unless `pii.passport.view`; cost price and margin hidden from executives unless granted).
- **Role editor** for the Founder: clone roles, toggle permissions, preview "view as role".
- **HR/Recruitment is a separate security domain:** visible only to the HR department plus Founder/Owners (configurable). Candidates and employees never mix with client data views.
- **Approval workflows (maker–checker):** discounts above threshold, refunds, write-offs, record deletion, data exports, changing a case outcome, broadcasts above N recipients, role/permission changes.
- **Authentication:** staff — email + password (Argon2id) with **mandatory MFA** (TOTP and WebAuthn/passkeys), optional Google Workspace / Microsoft SSO, device/session list, remote logout, optional IP allowlist for L0/L1, anomaly alerts. Clients — WhatsApp or email OTP / magic link, optional passkey.
- **Offboarding** a staff member instantly revokes sessions and reassigns their open conversations, cases and tasks.
- An automated **permission test matrix** proves each role can and cannot access the expected data.

---

## 7. UI/UX and Brand System

### 7.1 Logos (I will upload 4 files into `brand/`)

| File (rename if mine differ) | Description |
|---|---|
| `brand/logo-square-white-bg.png` | 1:1, white background |
| `brand/logo-square-black-bg.png` | 1:1, black background |
| `brand/logo-wide-white-bg.png` | Rectangle, white background |
| `brand/logo-wide-black-bg.png` | Rectangle, black background |

| Where | Light theme | Dark theme |
|---|---|---|
| Expanded sidebar header, login screen, portal header, email header | wide white-bg | wide black-bg |
| Collapsed sidebar, favicon, PWA icons, splash, business avatar in chats, notification icon | square white-bg | square black-bg |
| PDFs (invoices, quotes, receipts, itineraries, offer letters) | wide white-bg (always — printed on white) | wide white-bg |

- Generate favicon.ico, 16/32/180/192/512 px PNGs, maskable PWA icons, Apple touch icon and an Open Graph image from these files.
- Never distort, recolor or crop the logos; respect clear space.
- Sample the dominant brand colors from the logos and derive design tokens (primary, accent, neutrals, semantic colors) that pass WCAG AA contrast in both themes. Document tokens in `packages/ui/tokens`.

### 7.2 Overall Application Look

- Enterprise-clean, fintech-grade polish: 8-pt spacing grid, consistent radii and elevation, skeleton loaders, meaningful empty states with CTAs, optimistic updates, toasts, **Ctrl/Cmd+K command palette** with global search, keyboard shortcuts, breadcrumbs, saved views and filters, Kanban + table + calendar views, inline editing, bulk actions, permissioned CSV import/export.
- **Themes:** Light, Dark, System — saved per user server-side. **Fonts:** Inter (Latin) + IBM Plex Sans Arabic or Noto Sans Arabic; user font-size setting (small / default / large).
- **3D and motion (premium but fast):**
  - Login and landing: interactive 3D globe (react-three-fiber) with animated flight arcs from Dubai to top destinations.
  - Founder cockpit: 3D globe/heat map of leads by origin country and destinations; KPI cards with depth and subtle motion.
  - Micro-interactions with Framer Motion throughout.
  - Rules: lazy-load all 3D; never block interaction; fall back to static images when WebGL is unavailable or the device is low-end; respect `prefers-reduced-motion`; **no 3D inside work-heavy screens** (inbox, forms, tables).
- **Accessibility:** WCAG 2.2 AA, full keyboard navigation, visible focus, screen-reader labels, correct RTL mirroring.
- **Responsive:** desktop-first for staff, tablet, mobile (PWA). Client portal is mobile-first.

### 7.3 The Workspace (Omnichannel Inbox) — WhatsApp-Business-style

**Goal:** a staff member who uses WhatsApp Business Desktop and Mobile feels instantly at home — same layout logic, density, colors behaviour, dark/light modes, interactions and message-type support — with CRM superpowers added.

**IP/brand rule:** replicate the **UX patterns, layout, density and behaviours**, not Meta's trademarks or artwork. Do not use the WhatsApp logo or name as our product branding, Meta's proprietary icon files, or their wallpaper art. Use our own design tokens (a familiar green-accent "WhatsApp-like" theme is fine as a theme option), open-source icons, our own chat wallpaper pattern (subtle travel doodles: planes, passports, globes, suitcases) and Mignas branding. Channel badges may use official channel icons only per Meta brand guidelines.

**Desktop layout (≥ 1280 px):**
- **Far-left narrow rail:** Chats, Calls, Broadcasts, Contacts, Pipelines, Cases, Bookings, Tasks, Reports, Settings; user avatar with presence status; theme toggle.
- **Left pane (chat list, ~30%):**
  - Inbox selector: All, My chats, Unassigned, Team queues, per WhatsApp number, Instagram, Messenger, Web chat, Recruitment (HR only).
  - Search bar ("Search or start a new chat") across names, phone numbers, usernames, message content, case/booking/invoice IDs.
  - Filter chips: Unread, Awaiting reply, SLA at risk, Labels, Assigned to me, Lead stage, Campaign source.
  - Chat rows with WhatsApp-comparable density (~72 px rows, ~48 px avatars): avatar, name, last-message preview with delivery ticks, time, unread badge, pinned, muted, labels, channel badge, assignee avatar, SLA indicator. Right-click/long-press menu: pin, mute, mark unread, archive, assign, label, block.
- **Middle pane (conversation):**
  - Header: avatar, name, number/username, channel, last inbound time (the API does not expose online/last-seen — don't fake it), voice-call button (video only if Meta supports it for our number), search in chat, assign, snooze, resolve, more menu.
  - Message area: themed wallpaper, date separators, inbound left / outbound right bubbles, agent name on outbound, timestamps, ticks (sent / delivered / read / failed with reason + retry), reply-quote, reactions, forwarded label, starred messages, message info, edited/deleted states if delivered by webhooks.
  - **Internal notes** inline as distinct "Note" bubbles, staff-only, with @mentions.
  - System events inline: assigned, stage changed, payment received, document approved, call logs.
- **Composer:** emoji picker; attach menu — Document, Photos & Videos, Camera, Audio, Contact (vCard), Location, Quick reply, Template, Interactive (buttons/list), Payment link, Quote/Invoice PDF, Document request, Call button; **voice-note recording** (tap/hold, waveform, cancel, preview; sent as voice message per current Cloud API spec, OGG/Opus); WhatsApp text formatting (`*bold*`, `_italic_`, `~strike~`, ```` ```mono``` ````); `/` for quick replies; AI assist button (optional); Enter to send, Shift+Enter for new line; toggle **Reply ↔ Internal note**.
  - **24-hour customer service window** enforced with a visible countdown. When closed, the composer switches to "Send template" with template picker, variable filling, preview and estimated cost.
  - Send read receipts and typing indicators to the customer where the API supports them.
- **Right pane (collapsible "Contact info", CRM-powered):** profile, phone/BSUID/username, email, country, language, source campaign/ad (Click-to-WhatsApp referral), lifecycle stage, lead score, owner, tags, consent status. Tabs: Deals, Visa/Immigration cases, Bookings, Invoices & payments, "Media, links and docs" gallery, Tasks, Activity timeline. Quick actions: create lead/case/booking/quote/invoice, request documents, send payment link, schedule follow-up.

**Mobile (< 768 px):** WhatsApp-mobile navigation (list → chat → info), bottom tab bar, swipe actions (archive, pin, mark unread), long-press menus, floating "new chat" button.

**Behaviour:**
- Realtime via WebSockets; message visible < 1 s after webhook receipt.
- Collision prevention: "Sara is replying…" indicator; soft lock on reply.
- Optimistic send with durable queue; offline banner; automatic resend.
- Virtualized infinite scroll (100k+ messages per chat), jump to date, per-chat drafts.
- Desktop notifications with configurable sounds, unread count in tab title.
- Keyboard shortcuts close to WhatsApp Desktop's conventions.

**Message types (send and receive wherever the channel supports them):** text, image, video, audio, voice note, document, sticker (receive), location (send/receive), contacts (vCard), reactions, replies, interactive buttons and lists, CTA URL buttons, WhatsApp Flows, templates (text/media/carousel/authentication), voice-call button and call-permission requests, order/payment messages (only where available in our region). Unsupported types render a graceful placeholder while the raw payload is stored.

**Calls (WhatsApp Business Calling API):** user-initiated calls and business-initiated calls where permitted (with call-permission flow); incoming call UI (ring, accept, decline), mute, call timer, transfer to another agent, call logs in the chat timeline, missed-call auto-message + callback task, business calling hours and holidays, voicemail received as audio. Implement with WebRTC (SDP offer/answer via Graph API) + coturn. Feature-flagged per number; verify current eligibility and regional rules in Meta docs. Call recording **off by default**, enabled only where legal with a consent notice.

**Also inside the Workspace:** internal staff team channels and direct messages using the same UI pattern. The WhatsApp "Status" concept becomes **Broadcasts & Announcements** (WhatsApp Status cannot be posted via API — do not pretend it can).

### 7.4 Client Portal (User Panel)

Mobile-first, bilingual, Mignas branded:
- Home: active cases with a visual status timeline (e.g., Documents → Submitted → Appointment → Biometrics → Decision), upcoming trips, pending actions (upload docs, pay invoice, sign agreement).
- Messages: same conversation thread as WhatsApp (portal replies land in the same contact timeline).
- Documents vault, invoices and receipts, bookings and e-tickets, itinerary, e-sign agreements, referral program, profile and privacy consents, support.
- **No recruitment/HR elements.**

---

## 8. Functional Modules

### 8.1 Contacts and Companies (unified customer graph)
- Types: Lead, Client, Traveller (dependants/family linked to a primary payer), Corporate account (B2B), Supplier contact. Candidates and Employees live in the HR domain with separate tables and permissions.
- Deduplication and merge by phone (E.164), BSUID, email, hashed passport number; merge preview; undo within 30 days.
- Fields: nationality (multiple), country of residence and residence-visa expiry (e.g., UAE residents), passports with expiry reminders, preferred language, date of birth, travel history (for visa profiling), Founder-configurable custom fields (typed and validated).
- **Consent ledger:** WhatsApp opt-in (source, timestamp, proof), marketing email opt-in, data-processing consent; opt-out keywords (STOP, UNSUBSCRIBE and configurable Arabic equivalents) processed automatically and instantly.

### 8.2 Leads, Deals and Pipelines (the revenue engine)
- Multiple configurable pipelines: Visa Sales, Immigration Sales, Travel/Booking Sales, Corporate/B2B.
- **Lead capture:** WhatsApp (with Click-to-WhatsApp referral data: ad ID, headline, `ctwa_clid`), Instagram DM, Messenger, Meta Lead Ads (webhook), website forms on mignasllc.com via an embeddable script capturing UTM/gclid/fbclid, Google Ads lead forms (optional), manual entry, CSV import, referrals, walk-ins.
- **Auto-assignment:** round-robin, load-balanced, skill/language/destination-based, business hours aware, VIP routing, reassignment on SLA breach.
- **Lead scoring** (rules first; ML later): source quality, destination, budget, urgency (travel date), engagement, profile completeness.
- **Speed-to-lead SLA** (e.g., first reply within 5 minutes) with escalation to managers.
- **Quotes:** service catalog and price books (e.g., visa fee + service fee + appointment/VFS fee + courier + insurance), multi-currency, discounts with approval, UAE VAT (configurable tax engine), validity dates, client e-acceptance in portal or via WhatsApp, one-click convert to invoice.
- **Revenue levers (make the CRM lucrative):** cross-sell/upsell rules (visa → flight + hotel + travel insurance + transfer; Schengen → insurance required), abandoned-quote follow-ups, repeat-traveller and seasonal offers, passport/residence-visa expiry campaigns, referral codes with rewards, Google review requests after successful outcomes, win-back flows for lost or refused leads, commission tracking to motivate staff.
- Mandatory lost reasons; win/loss analytics.

### 8.3 Omnichannel Conversations (WhatsApp Cloud API, Instagram, Messenger, Web Chat, Email)
- **Direct Meta Cloud API** (no middleman BSP) using our own Meta App + System User token (encrypted at rest, rotation runbook). Pin the latest stable Graph API version in config; verify it at build time — don't hardcode an outdated version.
- **Multiple WhatsApp numbers/WABAs** (e.g., Sales, Visa Support, Recruitment) with per-number routing, templates, business hours; quality rating and messaging-limit tier monitoring with alerts.
- **Webhooks:** verify `X-Hub-Signature-256` with the app secret; acknowledge fast (enqueue only); idempotent processing by message ID (Meta retries → duplicates); handle out-of-order status updates; store raw payloads (encrypted) for replay. Handle all relevant fields: `messages`, statuses, `calls`, template status/quality updates, phone number quality/name updates, `account_update`, `business_capability_update`, `flows`, security. A startup and scheduled health check must confirm the WABA's `subscribed_apps` includes our app (a known silent-failure mode).
- **WhatsApp usernames / Business-Scoped User IDs (BSUID):** Meta is rolling out usernames, so a customer may arrive without a phone number. Store `wa_id`/phone (nullable), BSUID (`user_id`), parent BSUID and username; match BSUID-first, then phone; keep both on the same contact; support sending with `recipient` (BSUID) where the API allows; handle BSUID changes; **never key contacts solely on phone number.** Include BSUID-only fixtures in tests.
- **Media:** inbound media URLs expire — a worker downloads immediately into MinIO, virus-scans, creates thumbnails, stores hash/metadata. Outbound media validated against current Meta size/type limits (read from docs, enforce in UI).
- **Template manager:** create, edit, submit and sync templates from the CRM (marketing / utility / authentication), multi-language versions, variables with samples, preview, status and quality tracking, pause detection and alerts.
- **Cost awareness:** configurable per-category/per-country rate card to estimate broadcast costs; record actual pricing data from status webhooks for reporting.
- **Instagram and Facebook Messenger** via Meta's official APIs, respecting current messaging-window and human-agent rules (verify in docs).
- **Website live-chat widget** for mignasllc.com (lightweight, branded) with "continue on WhatsApp" hand-off.
- **Email channel** (info.mignas@gmail.com shared inbox, threaded into contact timeline) — later phase.
- **Chatbot/flow builder:** menus with interactive buttons/lists, data collection into fields, qualification, routing to teams, FAQ answers, business-hours auto-replies, WhatsApp Flows forms (visa eligibility pre-check, job application), human hand-off at any time.
- **Broadcasts/campaigns:** segments, template selection, scheduling, throttling within messaging limits, opt-out handling, A/B variants, delivery/read/reply/conversion analytics, **auto-stop if number quality drops.**

### 8.4 Visa Case Management
- A case = client + traveller(s) + destination + visa type + purpose + travel dates.
- **Country/visa-type configuration library** (admin-editable, versioned): conditional document checklists (by nationality, residence, employment, age/minors), fees, processing-time estimates, appointment provider type (VFS Global, TLScontact, BLS, US visa appointment system, etc.), biometrics requirement, photo specs, insurance requirement. Seed editable templates for UK Standard Visitor, USA B1/B2, Schengen short-stay (major member states), and popular destinations for UAE residents — each with "source" and "last reviewed" fields, because rules change. Never present these as guarantees.
- **Configurable stages:** Enquiry → Eligibility check → Quote accepted → Payment received → Document collection → Document review (QA checklist + second-person approval) → Form filling (e.g., DS-160, UK online application, Schengen form) → Appointment booked → Biometrics attended → Submitted → In process → Decision (Approved / Refused / Withdrawn) → Passport returned/delivered → Closed. Refusal handling: reason capture, re-application or appeal offer.
- **Document collection:** checklist sent via WhatsApp + portal link; client uploads; each document has status (requested / received / rejected with reason / approved), versions, expiry. Passport MRZ OCR to auto-fill fields and validate passport validity against the destination's rule. Image-quality checks; PDF merge/compress to meet upload limits.
- **Appointments:** date/time/location, reminders (T-3 days, T-1 day, T-3 hours) via WhatsApp template, "what to bring" checklist, attendance confirmation.
- **Passport custody log (chain of custody):** received from client → stored (location) → handed to courier/embassy → returned — timestamps, staff, photos. Critical for liability.
- SLA timers per stage, stuck-case alerts, workload board.
- Outcome analytics: approval rate by destination, visa type, nationality and staff; average processing time.
- Automatic, bilingual client status updates on stage changes.

### 8.5 Immigration Case Management (UK, USA, Schengen)
- Long-lifecycle matters: admin-configurable pathways (work, study, family, business/investment, residence) — **no hardcoded legal logic**.
- Eligibility questionnaire with scoring, milestones, document packs, third parties (employer/sponsor, university, partner law firm/regulated adviser), deadlines and expiries, fee schedules with installments, retainer agreement e-sign.
- **Compliance guardrails:** some jurisdictions restrict who may give immigration advice (e.g., the UK requires regulated advisers; in the US, immigration legal advice is limited to attorneys and accredited representatives). The system must: record the regulated adviser/partner firm per case, enforce mandatory disclaimers in agreements and portal ("no guarantee of approval; decisions rest with the authorities"), and block stages that require a regulated adviser until one is assigned. Rules are configurable; the system provides tooling, not legal conclusions.

### 8.6 Bookings (Flights, Hotels, Cruise, Bus, Insurance, Transfers, Packages)
- Type-specific records:
  - **Flight:** PNR, airline, segments (flight no., IATA airports, times with timezones), passengers, ticket numbers, cabin/fare class, baggage, supplier/consolidator, net fare vs selling price.
  - **Hotel:** property, city, check-in/out, rooms, board basis, confirmation no., cancellation policy and deadline.
  - **Cruise:** cruise line, ship, itinerary/ports, cabin category, embarkation/disembarkation, deposit and final-payment dates.
  - **Bus:** operator, route, date/time, seats, ticket.
  - **Insurance, transfers, tours, packages** (bundles of components).
- **Itinerary builder:** drag-and-drop day-by-day branded itinerary → PDF + web link + one-click WhatsApp share.
- **Suppliers:** contracts, markup/commission rules, payables, credit limits.
- **Deadlines engine:** ticketing time limits, option expiries, cancellation deadlines, final payments — reminders to staff and clients.
- Changes and cancellations with fees, refunds, credit shells.
- Integrations: start with structured manual entry (+ optional parsing of supplier confirmation emails/PDFs). Build adapter interfaces for future live APIs (e.g., Amadeus, Sabre, Travelport, Duffel; Hotelbeds, WebBeds, Expedia Rapid) — implement only when I provide contracts/credentials. **No scraping.**
- Travel-date automations: pre-departure checklist, check-in reminder, welcome-back message + review request + next-trip offer.

### 8.7 Finance and Payments (fintech-grade)
- Quote → Proforma/Tax Invoice → Payment → Receipt → Refund/Credit note. UAE VAT with TRN on invoices; tax engine configurable (standard/zero-rated/exempt/out-of-scope per item). My accountant will sign off the tax treatment.
- Multi-currency with FX snapshot; AED base reporting.
- **Payment links** via gateway adapter (I will choose, e.g., Stripe, Network International N-Genius, Telr, Checkout.com) plus manual methods (bank transfer, cash, card POS, cheque); webhook reconciliation; idempotent processing.
- Deposits and installment plans; due-date reminders and dunning via WhatsApp/email.
- Costing per service/booking → gross margin per deal, per staff member, per campaign.
- Supplier payables; pass-through fees (embassy, VFS) tracked separately from revenue.
- **Commissions:** configurable rules per role/service; monthly statements; approval.
- Bank/cash reconciliation screens, daily close report, petty cash.
- **Immutable financial documents:** no edits after issue; corrections via credit notes; full audit trail; sequential numbering (e.g., `INV-2026-000001`).
- Accounting export/integration (Zoho Books / QuickBooks / Xero) via adapter — later phase.
- Fraud controls: maker–checker for refunds above threshold, duplicate-payment detection, anomaly alerts.

### 8.8 Documents and E-Signature
- Secure vault per contact/case/booking/candidate/employee: categories, versioning, encryption at rest, short-lived signed URLs, preview watermark ("Mignas LLC — Confidential — {user} — {timestamp}"), permissioned download, retention policies, virus scanning. User content served from a separate domain.
- Templates with merge fields: service agreements, retainers, cover letters, invitation letters, NOC templates, itineraries, invoices, offer letters.
- E-signature: built-in (typed/drawn signature, OTP verification, audit trail, tamper-evident hash certificate) with adapter option for DocuSign/Zoho Sign.

### 8.9 Recruitment ATS (HR domain — never visible in the Client Portal)
Built for **high-volume daily hiring**:
- Requisitions with approval (headcount, budget, department, reason).
- Job posts: careers page (`careers.mignasllc.com` or embeddable on the website), share links for Meta/LinkedIn/job boards, job-specific WhatsApp click-to-chat link and QR code.
- Apply via website form, **WhatsApp recruitment bot / WhatsApp Flow** (name, role, experience, UAE visa status, notice period, salary expectation, CV upload), Meta Lead Ads for jobs, walk-ins, referrals, CSV.
- Recommend a separate Recruitment WhatsApp number/inbox; if a single number is used, route by intent via bot and restrict visibility to HR.
- CV parsing into structured fields, duplicate-candidate detection, talent pool with tags and search.
- Configurable pipeline per job: Applied → Screening → Assessment → Interview 1 → Interview 2 → Offer → Hired / Rejected / Withdrawn / Talent pool.
- Knockout questions, auto-screening rules, bulk move/message/reject with templates.
- Interview scheduling: interviewer availability, candidate self-scheduling link, Google/Microsoft calendar sync, video link, WhatsApp reminders, no-show handling. Structured scorecards; optional bias-reduction (hide photo/age during screening).
- Offers: templated offer letters, approval, e-sign.
- Onboarding checklist (documents, work permit/labour contract/Emirates ID steps where applicable, equipment, CRM account creation with role), probation tracking.

### 8.10 People (HR) Module
- Employee records: profile, contract, department, manager, compensation (field-encrypted), documents with expiry alerts (passport, residence visa, Emirates ID, labour card).
- Leave requests and balances, attendance (simple check-in/out or import), performance and KPIs linked to CRM metrics (response time, conversions, revenue, approval rates), training records, warnings, offboarding and exit checklist.
- Payroll: exports (e.g., WPS-compatible file later) rather than a full payroll engine — decide via ADR.
- UAE labour-law parameters (probation, notice, leave entitlements) are **configurable, not hardcoded**.
- HR analytics: time-to-hire, source effectiveness and cost-per-hire (from Meta ad spend), funnel conversion, interviewer load, offer acceptance, attrition, headcount.
- Candidate privacy notice and consent; automatic anonymization of rejected candidates after a configurable retention period.

### 8.11 Marketing and Attribution (Marketing Head's view)
- **Meta Marketing API (read):** daily sync of campaign/ad set/ad spend, impressions, clicks, messaging conversations started.
- **Meta Lead Ads** webhook ingestion with a form-to-field mapping UI.
- **Click-to-WhatsApp** referral capture from WhatsApp webhooks.
- **Conversions API:** send downstream events (qualified lead, quote sent, purchase with value) back to Meta for ad optimization — consent-aware, hashed per Meta specs.
- **Google Ads (optional, feature-flagged):** gclid capture, offline/enhanced conversions for leads, spend sync.
- UTM on all links; short links with click tracking.
- Full-funnel dashboard: spend → leads → qualified → quoted → won → revenue → margin → ROAS / CAC by campaign, ad, creative, destination, service and agent.
- Segments/lists, campaign calendar, approved creative/template library.

### 8.12 Automation Engine
- Visual builder (React Flow).
  - **Triggers:** message received, keyword, new lead, form submitted, stage/field changed, document uploaded/rejected, payment received/failed, date-based (X days before travel, appointment, passport/visa expiry), SLA breach, inbound webhook, schedule.
  - **Conditions:** if/else branches, business hours, segment membership, A/B split.
  - **Actions:** send WhatsApp template/message, send email, assign, create task, update field, move stage, add tag, create case/booking, request documents, generate PDF, call webhook, wait/delay, notify staff, AI step.
- Versioning, test mode with sample data, per-contact execution logs, retries, rate limits, loop protection, pause/resume, global kill switch.
- Seeded, editable recipes: speed-to-lead, missing-documents chaser, appointment reminders, payment reminders, pre-departure, post-trip review, passport-expiry campaign, refused-visa re-engagement, candidate screening bot, interview reminders, no-show follow-up, SLA escalation, daily manager digest.

### 8.13 AI Assist (optional, feature-flagged, human-in-the-loop)
Server-side calls to the Anthropic Claude API via the `AIProvider` adapter: suggested replies grounded in contact/case context and a company knowledge base, conversation summaries on hand-over, translation (EN/AR and others), tone rewrite, document classification and field extraction (passport, CV, bank statement) with confidence scores and human confirmation, lead intent and sentiment classification. **Never auto-send AI text to clients** unless explicitly enabled for a specific bot flow. Minimize personal data sent; log usage metadata; per-feature cost tracking and monthly cap.

### 8.14 Tasks, Calendar, Notifications
- Tasks with due dates, priorities, recurrence, checklists, linked records; "My Day" view.
- Calendar (appointments, interviews, travel dates, deadlines) with Google/Microsoft sync.
- Notification center: in-app, web push, email, optional WhatsApp to staff; digests; quiet hours.

### 8.15 Dashboards and Reports
- **Founder cockpit (L0):** revenue today/MTD/YTD vs target, gross margin, cash collected vs outstanding, AR aging, pipeline value and forecast, funnel conversion, ad spend and ROAS, cost per lead/sale, response times, SLA breaches, visa approval rates by country, cases by stage, bookings volume, top performers, hiring funnel and headcount, WhatsApp number quality/limits, system health.
- **Owners (L1):** business and finance KPIs. **Managers (L2):** team performance, queues, SLAs. **Executives (L3):** my targets, tasks, conversations, commission earned.
- Custom report builder (dimensions, metrics, filters, grouping, charts), scheduled PDF reports by email/WhatsApp, permissioned and audited exports.
- Analytics via summary tables/materialized views refreshed by jobs — never heavy queries on hot OLTP paths.

### 8.16 Settings and Administration
Business profile, branches, business hours and UAE holidays, currencies and FX, taxes, numbering sequences, pipelines and stages, custom fields, tags, SLAs, templates, email settings, channels, integrations with live health status, roles and permissions, users and teams, data retention, backup status, audit log viewer, feature flags, maintenance mode, scoped API keys and outgoing webhooks.

### 8.17 Audit and Compliance
- **Append-only audit log** for create/update/delete, sensitive-data views, exports, logins, permission changes, impersonation — before/after diff, actor, IP, user agent, request ID; tamper evidence via hash chain; configurable retention (finance-related records long-term).
- **Data protection:** UAE PDPL (Federal Decree-Law No. 45 of 2021) and GDPR for UK/EU data subjects — privacy notices, lawful basis and consent records, data-subject request workflow (access/export, rectification, erasure/anonymization where legally allowed, restriction), processing register, breach incident log and notification workflow. The system provides tooling; I will obtain legal review.
- **Meta/WhatsApp policy compliance:** opt-in before business-initiated messages, instant opt-out, correct template categories, quality monitoring.

---

## 9. Respond.io Migration — Zero Data Loss (critical)

**Goal:** every existing contact, conversation, note and media file from Respond.io (WhatsApp, Instagram and Messenger channels) appears in the new CRM under the correct contact, with no downtime and no lost messages at cutover. The Respond.io subscription is removed **only after my written sign-off.**

**Constraints to verify and design around:**
- Meta's Cloud API does not provide historical chat history; the history lives in Respond.io. Primary source: **Respond.io Developer API v2** (contacts, per-contact message history, conversations, tags, custom fields, users, comments). Secondary source: Respond.io **Data Export** (CSV). Confirm our Respond.io plan includes API access and document its rate limits; build a rate-limit-aware importer.
- Attachment URLs may expire — download and re-host every attachment in MinIO during import.
- Determine **who owns the WABA and phone number(s)**: Mignas's Meta Business Portfolio (usual with Embedded Signup) or Respond.io's. This decides Path A or Path B below. Produce a step-by-step checklist for me to verify in Meta Business Suite, including who pays for messaging (our own payment method must be on the WABA before cutover).

**Phases:**
- **M0 — Discovery:** inventory channels, numbers, contact/conversation counts, custom fields, tags, lifecycle stages, users, templates, bots/workflows, Click-to-WhatsApp and Conversions API connections. Write the field-mapping table in `docs/MIGRATION_RESPONDIO.md`.
- **M1 — Bulk historical import** (idempotent, resumable, checkpointed): contacts → conversations → messages (direction, timestamps, sending agent, status, type, media) → notes/comments → tags/fields → agent mapping to our users. Store `external_source = respondio` + external IDs for dedupe. Run a **dry run on staging** first with a full reconciliation report.
- **M2 — Shadow mode (parallel run):** register our own Meta App and System User and subscribe our app to the same WABA (`POST /{WABA_ID}/subscribed_apps`) so the CRM receives inbound messages live while agents keep using Respond.io. Because messages sent from Respond.io may not reach our webhook as message events, run a **delta sync from the Respond.io API every few minutes** for outbound messages, notes and assignments. The CRM does not send in this phase.
- **M3 — Reconciliation:** automated per-contact comparison (message counts, first/last message timestamps, media presence and hashes). Fix until 100% match, or an exceptions list that I approve.
- **M4 — Templates and configuration:** confirm approved templates exist on our WABA (recreate/resubmit if needed), rebuild essential bots/workflows as automations, repoint Lead Ads, Conversions API and Click-to-WhatsApp integrations to the CRM.
- **M5 — Pilot:** a small team sends from the CRM for a defined period; monitor delivery, webhook health and quality rating.
- **M6 — Full cutover:** scheduled low-traffic window, minute-by-minute runbook with rollback: freeze Respond.io usage → final delta sync → switch all agents → verify send/receive on every channel → keep Respond.io connected but idle, read-only, for a grace period (e.g., 14–30 days) as fallback.
- **M7 — Decommission (after my sign-off only):** final full export (CSV + JSON) stored encrypted in cold storage; remove Respond.io's app/partner access from the WABA; cancel subscription.

**Path A (WABA owned by us):** no phone-number migration — add our app and System User, run M2–M6, then remove Respond.io's access.
**Path B (WABA owned by Respond.io/partner):** follow Meta's current official migration process (between WABAs/solutions): two-step verification PIN, template duplication behaviour, display name and quality carry-over, billing. Re-verify the procedure in Meta docs at migration time and minimize the risk window.

**Acceptance:** 100% of contacts and messages reconciled; zero message loss during cutover (proved by comparing our raw webhook log against the CRM database for the cutover window); rollback rehearsed on staging; all agents trained.

---

## 10. Data Model (starting point — refine in `DATA_MODEL.md`)

Organization, Branch, User, Role, Permission, Team, Department, Session, AuditLog, Contact, ContactIdentity (channel, phone, BSUID, parent BSUID, username, PSID, IGSID, email), Company, Household/Group, Consent, Tag, CustomFieldDefinition/Value, ChannelAccount (WABA, phone number, IG account, Page), Conversation, Message, MessageStatusEvent, Attachment, Template, TemplateVersion, Broadcast, BroadcastRecipient, Call, CallEvent, Note, Lead, Deal, Pipeline, Stage, ServiceItem, PriceBook, Quote, QuoteLine, Invoice, InvoiceLine, Payment, Refund, CreditNote, TaxRate, Currency, FxRate, CommissionRule, CommissionStatement, VisaCase, VisaCaseTraveller, CountryVisaConfig (versioned), DocumentRequirement, CaseDocument, Appointment, PassportCustodyEvent, ImmigrationCase, ImmigrationPathwayConfig, Booking (base) + FlightSegment / HotelStay / CruiseSailing / BusTrip / InsurancePolicy / Transfer, Itinerary, Supplier, SupplierPayable, Task, CalendarEvent, Automation, AutomationVersion, AutomationRun, BotFlow, AdCampaign, AdSpendDaily, AttributionTouch, Requisition, Job, Candidate, Application, ApplicationStageEvent, Interview, Scorecard, Offer, Employee, EmploymentContract, LeaveRequest, Attendance, OnboardingChecklist, KnowledgeArticle, Notification, FeatureFlag, IntegrationCredential (encrypted), WebhookInbox (raw payloads), Outbox, ImportJob, MigrationRecordMap, DataSubjectRequest.

Index every list/filter/sort path. Partition `messages` and `audit_logs` monthly.

---

## 11. APIs and Integrations

- REST `/api/v1`, OpenAPI docs (staff-only), RFC 9457 problem+json errors, cursor pagination, filtering, sorting, per-user/IP rate limits, `Idempotency-Key` header on any POST that creates money movements or messages.
- Scoped API keys and outgoing webhooks for future integrations.
- Integrations: Meta WhatsApp Cloud API (messages, media, templates, Flows, calling, phone numbers, business profile), Instagram messaging, Messenger, Meta Lead Ads, Meta Marketing API, Conversions API, Google Ads (optional), Google/Microsoft calendars and SSO, email provider (SMTP/API), payment gateway(s), accounting export, Respond.io (migration), Anthropic Claude API (AI assist), e-sign provider (optional), SMS fallback for OTP (optional).

---

## 12. Performance and Scalability Targets

- p95 API < 300 ms for standard reads; inbox list and opening a chat < 1 s; realtime message display < 1 s after webhook receipt.
- Webhook endpoint acknowledges in < 200 ms (enqueue only).
- Capacity: 50+ concurrent staff, 500k contacts, 20M messages, sustained inbound bursts of 50 messages/second with no loss (queue-backed).
- Client portal LCP < 2.5 s on 4G; code splitting; 3D assets lazy-loaded; optimized images.
- Prove these with k6 load tests before go-live and document the results.

---

## 13. Security Requirements (OWASP ASVS Level 2 baseline)

- TLS everywhere with HSTS; strict CSP with nonces, `frame-ancestors`, Referrer-Policy, Permissions-Policy.
- Argon2id; mandatory staff MFA; passkeys; brute-force protection and lockout with notification; Secure/HttpOnly/SameSite cookies; CSRF protection; short-lived access + rotating refresh tokens; **step-up re-authentication** for exports, refunds, role changes, revealing full passport numbers.
- Authorization enforced on every endpoint, proven by the automated permission matrix tests.
- Zod validation on all input; parameterized queries only; output encoding; SSRF protection on any server-side URL fetch; strict upload handling (type sniffing, size limits, AV scan, no execution, separate user-content domain).
- **Field-level envelope encryption (AES-256-GCM)** for passport numbers, national IDs, bank details, integration tokens, HR compensation. Keys outside the database with documented rotation. Encrypted backups.
- Secrets never in git; server `.env` with `600` permissions or sops/age encryption.
- Webhook signature verification (Meta, payment gateways), replay protection.
- Rate limiting and bot protection on public endpoints (login, portal OTP, careers form, web chat).
- **VPS hardening:** non-root deploy user, SSH keys only, password login disabled, UFW (only 80/443, restricted SSH, TURN ports), fail2ban, unattended security upgrades, least-privilege containers, no public ports for Postgres/Redis/MinIO, admin tools (Grafana, MinIO console, GlitchTip) behind WireGuard VPN or IP allowlist.
- CI security: dependency scanning, Trivy image scans, SAST, gitleaks, ZAP baseline on staging.
- Security alerting: failed-login spikes, permission-denial spikes, exports, impersonations, webhook signature failures, token expiry.
- `SECURITY.md` with a STRIDE threat model for login, payments, documents, webhooks, client portal. Pre-go-live penetration-test checklist.

---

## 14. DevOps on the Contabo VPS

- Recommend exact VPS sizing after estimating load (starting point: production ≥ 8 vCPU / 16–32 GB RAM / NVMe; separate smaller staging VPS preferred). Ubuntu LTS.
- Docker Compose services: caddy, web, api, worker (scalable), postgres, pgbouncer, redis, minio, clamav, coturn, prometheus, grafana, loki, promtail, uptime-kuma, glitchtip.
- **Domains:** `crm.mignasllc.com` (staff), `my.mignasllc.com` (client portal), `api.mignasllc.com` (API + webhooks), `files.mignasllc.com` (user content), `careers.mignasllc.com` (optional), status page. Document every DNS record I must add, plus SPF, DKIM and DMARC for email sending.
- **Backups:** PostgreSQL continuous WAL archiving + daily base backups (pgBackRest or WAL-G) to encrypted offsite storage; MinIO replication offsite; retention 7 daily / 4 weekly / 12 monthly; **automated weekly restore test** with report; RPO ≤ 15 minutes, RTO ≤ 2 hours; snapshot before every migration.
- **Deploy pipeline:** tests → build → scan → push → SSH deploy → pre-migration backup → migrate → health checks → switch traffic → auto-rollback on failure. Semantic versioning, tagged releases, changelog.
- **Environments:** local (Docker Compose), staging (mirrors production, anonymized data only), production.
- **Monitoring and alerts** to Founder/IT via email + WhatsApp: uptime, CPU/RAM/disk, Postgres health, queue depth and failed jobs, webhook error rates, Meta token validity, WhatsApp number quality drops, TLS expiry, backup failures.
- **Runbooks:** deploy, rollback, restore, rotate secrets/tokens, Meta webhook troubleshooting, incident response, adding a WhatsApp number, onboarding/offboarding staff.

---

## 15. QA Strategy and Definition of Done

**Test pyramid:**
- Unit: domain logic, permissions, pricing/tax/commission maths (≥ 90% coverage for finance and permissions modules).
- Integration: API + real Postgres/Redis via Testcontainers.
- Contract tests with recorded fixtures: Meta webhooks (including BSUID-only payloads, duplicates, out-of-order statuses, expired media), Respond.io API responses, payment webhooks.
- Playwright e2e, visual regression of the Workspace in light/dark × LTR/RTL × desktop/mobile, axe accessibility on every page, k6 load, ZAP security.

**Critical journeys that must pass before every release:**
1. Click-to-WhatsApp ad lead → auto-assigned → agent replies → quote sent → client accepts → payment link paid → visa case auto-created → documents requested and uploaded in portal → appointment booked → status updates sent → approved → review request.
2. Flight + hotel booking → itinerary PDF shared on WhatsApp → deposit + final payment → cancellation with approved refund.
3. 24-hour window closed → template flow works; opt-out honoured instantly.
4. Candidate applies via WhatsApp bot → screening → interview scheduled → offer e-signed → onboarding → employee record; verified that clients and non-HR staff cannot access any of it.
5. Role matrix: each of L0–L4 can/cannot access the expected data.
6. Respond.io import dry-run on a fixture dataset reconciles 100%.
7. Incoming WhatsApp call answered in the browser (where enabled) and logged.

**Definition of Done (per feature):** acceptance criteria met; tests written and green; typecheck/lint clean; no console errors; responsive + dark mode + RTL verified; permissions enforced and tested; audit logging in place; all strings externalized for i18n; docs updated; migration safe/reversible; performance budget respected; self-review checklist completed (security, edge cases, loading/empty/error states).

---

## 16. Coding Standards

- Per module: controller → application service → domain → repository. No business logic in controllers or React components.
- Shared Zod schemas in `packages/shared` for type-safe API contracts; generated typed API client.
- Never swallow errors; user-friendly messages; correlation ID shown in error toasts for support.
- Feature flags for incomplete or credential-dependent features.
- ESLint + Prettier, lint-staged pre-commit hooks, Conventional Commits, PR template with checklist. No disabled lint rules without a justification comment.

---

## 17. What I Will Provide (ask when needed — never fake these)

- The 4 logo files → `brand/`
- Contabo VPS access (IP, SSH user) and DNS access for mignasllc.com
- Meta: Business Portfolio ID, Meta App (or permission to create one), System User token, WABA ID(s), phone number ID(s), app secret, Instagram and Facebook Page access, ad account ID(s), Pixel/Dataset ID
- Respond.io API token, plan details and confirmation of WABA ownership
- Payment gateway choice and credentials; bank details for invoices; VAT TRN
- Email provider credentials
- Google Ads (optional); Google Workspace / Microsoft 365 (calendar/SSO)
- Anthropic API key (optional, AI assist)
- Business rules: services and price list, commission rules, SLA targets, approval thresholds, our visa checklists, HR pipeline stages, leave policy

Until provided, use sandbox/test modes behind feature flags with clear "Not configured" states.

---

## 18. Delivery Phases (each ends with a demo and my sign-off)

- **Phase 0 — Foundations:** repo, `CLAUDE.md`, docs, ADRs, CI, Docker dev environment, design system + tokens from logos, auth + MFA, RBAC engine + permission tests, audit log, i18n EN/AR RTL, app shells for L0–L4, staging deployed to Contabo with TLS, backups and monitoring.
- **Phase 1 — Omnichannel Workspace:** full WhatsApp Cloud API messaging, webhooks, media pipeline, templates, 24h window, assignment, notes, quick replies, labels, contact panel, realtime, Instagram + Messenger, mobile layout. **Respond.io M0–M2** (discovery, staging import, shadow mode).
- **Phase 2 — Sales and Money:** contacts, leads, pipelines, quotes, invoices, payments (first gateway), tasks/calendar, core dashboards. **Respond.io M3** reconciliation.
- **Phase 3 — Cases:** visa and immigration case management, document vault, OCR, e-sign, client portal.
- **Phase 4 — Bookings:** flights, hotels, cruise, bus, insurance, transfers, packages, itineraries, suppliers, payables, commissions.
- **Phase 5 — HR:** recruitment ATS, careers page, recruitment bot, People module.
- **Phase 6 — Growth:** automation builder, bot builder, broadcasts, marketing attribution (Lead Ads, CTWA, Marketing API, CAPI; Google Ads optional), AI assist.
- **Phase 7 — Advanced:** WhatsApp Calling (WebRTC + coturn), custom report builder, Founder cockpit with 3D globe.
- **Phase 8 — Hardening and Go-Live:** load tests, security review, accessibility audit, disaster-recovery restore drill, UAT with real staff, role-based user guides and training scripts, **Respond.io M4–M6 cutover**, 2 weeks hypercare, then **M7 decommission** after my sign-off.

For each phase deliver: scope, acceptance criteria, demo script, test evidence, known limitations, next steps. Every phase must be deployable to staging; never break the main branch.

---

## 19. How to Report to Me (every response)

- Short summary of what was done, files changed, commands to run, test results, Playwright screenshots of new UI (light and dark), decisions made (ADR links), up to 5 prioritized open questions, and what's next.
- If blocked on a credential or decision, state exactly what you need and continue with non-blocked work.

---

## 20. First Actions (do these now, in order)

1. Read this whole document. Confirm your understanding in ≤ 15 bullets and list the top risks and assumptions.
2. Create `CLAUDE.md`, the `docs/` skeleton and `PROGRESS.md` listing all phases.
3. Produce:
   - `ARCHITECTURE.md` with Mermaid diagrams: system context, containers, Contabo deployment, and key sequences (WhatsApp inbound, outbound, template send, payment webhook, Respond.io import and shadow sync).
   - `DATA_MODEL.md` with ERD.
   - `RBAC_MATRIX.md`.
   - `MIGRATION_RESPONDIO.md` with plan, WABA-ownership checklist and draft field mapping.
   - `SECURITY.md` threat-model outline.
   - A UI spec: Workspace wireframes (desktop and mobile), navigation map per portal, and a design-token proposal derived from the logos in `brand/`.
4. **Stop and wait for my approval.** Then execute Phase 0.
