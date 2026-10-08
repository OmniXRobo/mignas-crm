# Understanding, Risks and Assumptions (Section 20, step 1)

Status: draft for Founder review · 2026-09-26

## What we are building (≤ 15 bullets)

1. **FlyDesk**: one production CRM for OmniX Global Ai LLC (Dubai) covering sales, visa and immigration cases, bookings, finance, HR/ATS, marketing attribution and automation. It will hold real money, passports and personal data.
2. The daily heart of it is a **WhatsApp-Business-style omnichannel Workspace** (WhatsApp Cloud API direct, Instagram, Messenger, web chat), copying WhatsApp's UX patterns but never Meta's brand assets.
3. **Five access levels**: L0 Founder, L1 Owners, L2 Managers, L3 Executives, L4 Clients. RBAC + ABAC with field masking, maker–checker approvals, mandatory staff MFA. HR/recruitment is a sealed security domain, invisible to clients and non-HR staff.
4. **Two front doors**: staff app at `soft.omnixglobalai.com`, mobile-first client portal at `user.omnixglobalai.com`; English and Arabic (RTL) from day one; light/dark themes.
5. **Fixed stack**: pnpm + Turborepo monorepo; Next.js web, NestJS API, BullMQ worker; PostgreSQL 16 + Prisma, Redis 7, MinIO, Caddy; Docker Compose on a Contabo VPS.
6. **Modular monolith, event-driven inside**: transactional outbox → BullMQ, idempotent webhooks, adapters for every external vendor.
7. **Contacts are keyed on compound identity** (BSUID first, then E.164 phone, email, hashed passport), because WhatsApp usernames mean some customers arrive without a phone number.
8. **Revenue engine**: configurable pipelines, lead capture from CTWA ads, Lead Ads and web forms, auto-assignment, speed-to-lead SLAs, quotes with UAE VAT, cross-sell rules, commissions.
9. **Visa and immigration cases** run on admin-editable, versioned country/pathway configurations. Nothing is hardcoded legal logic, and nothing is presented as a guarantee. Regulated-adviser guardrails apply for UK and US immigration.
10. **Bookings** start as structured manual entry behind supplier adapters (no scraping); live GDS or bedbank APIs only once contracts exist.
11. **Finance is fintech-grade**: immutable issued documents, sequential numbering, credit notes for corrections, integer minor units with FX snapshots, gateway-agnostic payment links reconciled by webhook.
12. **Respond.io migration with zero loss**: API v2 import, then shadow mode on the same WABA, then 100% reconciliation, pilot, cutover with rollback. Decommission happens only after your written sign-off.
13. **Security baseline OWASP ASVS L2**: field-level AES-256-GCM encryption, hash-chained audit log, PDPL/GDPR tooling, hardened VPS, encrypted offsite backups (RPO ≤ 15 min, RTO ≤ 2 h).
14. **Delivery in 9 phases (0–8)**, each ending with a staging demo and your sign-off. Nothing is "done" without green typecheck, lint, tests and build.
15. **Honesty rule**: every external API is verified against current official docs before coding. Features waiting on credentials ship behind flags with a "Not configured" state, never with fake success.

## Top risks

| #   | Risk                                                                                                      | Impact                                                                 | Mitigation                                                                                                                              |
| --- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | **WABA owned by Respond.io or a partner (Path B)** rather than your Meta Business Portfolio               | Number migration, template re-approval, a messaging risk window        | Run the ownership checklist in `MIGRATION_RESPONDIO.md` first. Path B follows Meta's official migration steps, re-verified at the time. |
| R2  | **Respond.io plan lacks API access, or has tight rate limits**                                            | Historical import becomes slow or CSV-only (CSV may lack media)        | Confirm plan in M0. Build the importer to be rate-limit-aware and resumable; CSV export as secondary source.                            |
| R3  | **Scope size vs. a single VPS and small team**                                                            | Long timeline, pressure to cut corners                                 | Strict phase gates. Phase 1 (Workspace) and Respond.io M0–M2 first, since that replaces a paid tool.                                    |
| R4  | **Meta platform change** (BSUID/usernames rollout, Calling API eligibility in UAE, pricing model changes) | Rework, broken flows                                                   | Adapter layer, pinned Graph API version, contract tests with recorded fixtures, docs in `docs/integrations/`.                           |
| R5  | **Single-VPS failure**                                                                                    | Downtime, data loss                                                    | WAL archiving offsite, weekly restore drill, documented RTO. Recommend a second small staging VPS.                                      |
| R6  | **Sensitive data breach** (passports, HR pay, bank details)                                               | Legal exposure under PDPL/GDPR, reputational harm                      | Field encryption with keys outside the DB, RLS on HR/finance/documents, audit log, separate user-content domain.                        |
| R7  | **Immigration advice compliance** (UK OISC/IAA-regulated advice, US attorney/accredited-rep rules)        | Legal exposure                                                         | Regulated-adviser field per case, stage blocks, mandatory disclaimers. Legal review is on you; the system only provides tooling.        |
| R8  | **UAE VAT treatment** of pass-through fees and services                                                   | Wrong invoices                                                         | Configurable tax engine; your accountant signs off treatment before Phase 2 go-live.                                                    |
| R9  | **Brand assets are raster only** (RGB PNG, no transparency; logos are 3D/gradient)                        | Small favicons may be illegible; can't place logo on coloured surfaces | Use the square logo for icons ≥ 180 px. For 16/32 px, a simplified mark may be needed; see Open Question 5.                             |
| R10 | **Messaging cost and quality**: broadcasts can lower number quality or trigger limits                     | Blocked sending                                                        | Quality monitoring, throttling, auto-stop on quality drop, cost estimation before send.                                                 |

## Assumptions (defaults I picked; tell me if any is wrong)

- A1. Codename **FlyDesk** is internal only; the product UI shows OmniX Global Ai branding.
- A2. One organisation, one branch (Dubai) at launch; `organization_id`/`branch_id` exist for later.
- A3. A **GitHub repository** will host the code with GitHub Actions and GHCR (not yet created; see open questions).
- A4. Production VPS ≥ 8 vCPU / 32 GB RAM / 400 GB NVMe running Ubuntu 24.04 LTS, plus a separate smaller staging VPS (4 vCPU / 8 GB). Final sizing comes after load estimation in Phase 0.
- A5. Offsite backup target is **Contabo Object Storage** (S3-compatible) unless you prefer Backblaze B2.
- A6. Email sending uses a transactional provider (e.g. Amazon SES, Postmark or Brevo), not the VPS itself, for deliverability.
- A7. Payroll is export-only (WPS file later), not a payroll engine; to be confirmed by ADR in Phase 5.
- A8. Which of the company's numbers are WhatsApp-enabled, and which WABA each sits on, is unknown until M0.
- A9. Arabic font: **IBM Plex Sans Arabic** (pairs well with Inter).
- A10. ~~Navy and gold as the app theme.~~ Superseded 2026-09-26: the Founder chose a green-based theme; "Classic Green" is the default with three alternates (see `ui/DESIGN_TOKENS.md`).

## Open questions (prioritised, ≤ 5)

1. **Repository:** should I create a new private GitHub repo (e.g. `flydesk`) under your account, or will you create one and attach it? Nothing gets pushed until you say so.
2. **WABA ownership:** in Meta Business Suite, is the WhatsApp Business Account owned by OmniX Global Ai's own Business Portfolio, or by Respond.io/a partner? (Checklist in `MIGRATION_RESPONDIO.md` §3.)
3. **Respond.io plan:** does your plan include Developer API access? Roughly how many contacts and messages are in it?
4. **Payment gateway:** which one first (Stripe, N-Genius, Telr, Checkout.com)? This only matters by Phase 2.
5. **Logo source files:** do you have a vector (SVG/AI/EPS) or transparent-background version, and a simplified icon mark (e.g. globe + plane only) for tiny favicons?
