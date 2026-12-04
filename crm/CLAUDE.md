# CLAUDE.md — OmniX Global Ai LLC Enterprise CRM (codename "FlyDesk")

> **White-label kit.** This code base is a rebrandable copy of a CRM already running in production for another company. Company names, domains, phone, email, Arabic names and the mobile app id come from `../brand.json` and are applied with `node ../rebrand.mjs --apply` (see `../CUSTOMIZE.md`). Never hard-code a company name, domain or contact detail anywhere else. "FlyDesk" is only the internal codename of the software (package names `@flydesk/*`, server paths, logs); users never see it.

## Project

Production-ready (NOT a prototype) CRM for OmniX Global Ai LLC, Dubai, UAE ("Omnix CRM_3"):
we sell subscriptions to our MT5 trading robots (EAs) for USDT, run clients' EAs on our own MT5
server, and sell through a WhatsApp-style omnichannel inbox (Meta Cloud API). EA store, crypto
payments, licences, MT5 accounts, IB link and live trading: ADR 0031. No recruitment, HR, visa or
immigration modules.
Omnix CRM_3 is the upgraded version of Omnix CRM_2, not a separate CRM: it takes over CRM_2's
addresses (staff `soft.omnixglobalai.com`, clients `user.omnixglobalai.com`) and its data (item 21).
Self-hosted on a Contabo VPS.

Full specification: `docs/MASTER_PROMPT.md`. Read the relevant section before starting any task. The spec wins over assumptions.

Company: https://www.omnixglobalai.com | +44 7456 041344 | support@omnixglobalai.com
Base currency AED (multi-currency) | Timezone Asia/Dubai (store UTC) | Languages: English + Arabic (full RTL).

## Portals & Roles

- L0 Back-desk (Founder): everything, system config, secrets, role editor, audit, impersonation (reason + audit). The Founder is invisible to every other role and their details are never used anywhere (ADR 0015).
- L1 Admin Panel (Owners): all business data, finance, approvals, staff; no secrets.
- L2 Admin (Managers): department/team scope, approvals within limits.
- L3 Worker (Executives): own + assigned records and queues.
- L4 User Panel (Clients): own data only: EA store, licences, orders, MT5 accounts, live trading.
- RBAC + ABAC (action × resource × scope own/team/dept/branch/all) + field-level masking (passport no., cost/margin).
- Staff sign-in: email + password, plus Google Authenticator once per device (ADR 0008); a business can switch the authenticator off with the `auth.authenticator` flag (ADR 0043). No passkeys, recovery codes or step-up. Maker–checker for refunds, discounts, exports, deletions, role changes.

## Stack (fixed — change only via ADR in docs/adr/)

- Monorepo: pnpm + Turborepo, TypeScript strict, no `any`.
- apps/web: Next.js App Router, Tailwind, shadcn/ui, TanStack Query/Table, RHF + Zod, Framer Motion, react-three-fiber (lazy 3D), next-intl (RTL), React Flow, PWA.
  Staff: soft.omnixglobalai.com | Clients: user.omnixglobalai.com
- apps/api: NestJS modular monolith, REST /api/v1 + OpenAPI 3.1, Socket.IO (Redis adapter).
- apps/worker: BullMQ (webhooks, outbound queue, media, automations, imports, PDFs, reports).
- PostgreSQL 16+ + Prisma (raw SQL for partitions/RLS/triggers), PgBouncer, Redis 7, MinIO, ClamAV, ffmpeg, sharp, coturn (WebRTC calls).
- Caddy (TLS), Docker Compose, GitHub Actions → GHCR → SSH deploy.
- Observability: Prometheus, Grafana, Loki, Uptime Kuma, GlitchTip, OpenTelemetry.
- Tests: Vitest, Supertest + Testcontainers, Playwright, k6, axe, ZAP, Trivy, gitleaks.

## Repo Layout

apps/web · apps/api · apps/worker · packages/db · packages/shared (Zod contracts) · packages/inbox (WhatsApp filing) · packages/social (social pages, AI posts; ADR 0047) · packages/ui (tokens, components) · infra/ · docs/ · brand/

## Commands (keep this list updated as scripts are added)

- `pnpm install` · `pnpm dev` · `pnpm build`
- `pnpm typecheck` · `pnpm lint` · `pnpm test` · `pnpm test:integration` (Testcontainers, needs Docker) · `pnpm test:e2e` (needs API on :4000, web on :3000, Mailpit)
- `pnpm db:migrate` · `pnpm db:seed` · `pnpm --filter @flydesk/db reset-authenticator <email>` (lost phone)
- `pnpm icons` (regenerate web logos and PWA icons from brand/)
- `docker compose -f infra/docker-compose.dev.yml up -d` (dev services)
- Servers: `infra/scripts/harden-server.sh` (once), `infra/scripts/deploy.sh <tag>`, `fd <compose args>` (see docs/DEPLOYMENT.md, docs/RUNBOOK.md)

## Golden Rules

1. Real, working features only. No mock data in prod paths, no placeholder buttons, no TODO stubs, no fake API responses. Missing credentials → feature flag + "Not configured" state.
2. Every feature ships complete: migration, validated API, authz checks, UI (desktop + mobile, light + dark, EN + AR RTL), loading/empty/error states, audit log, tests, docs.
3. Never skip, disable or weaken a test to pass. Fix the cause.
4. Verify external APIs (Meta, Respond.io, gateways) against current official docs before coding; record in docs/integrations/. Never invent endpoints, fields or limits.
5. Never commit secrets. Keep `.env.example` documented.
6. Ambiguity → pick the option most consistent with the spec, write an ADR, continue. Ask only for costly/irreversible decisions (money, data loss, legal, Meta account risk).

## Architecture Rules

- Bounded modules; controller → service → domain → repository. No business logic in controllers or React components.
- Transactional outbox → BullMQ. Idempotency on all webhooks and payment callbacks.
- Adapters for every external system (MessagingChannel, PaymentGateway, suppliers, ESign, AIProvider).
- `organization_id` + `branch_id` on all tables; UUIDv7 PKs; soft delete; optimistic locking; money as integer minor units + currency; FX snapshot on quotes/invoices.
- Partition `messages` and `audit_logs` monthly. Append-only, hash-chained audit log.

## WhatsApp / Meta Rules

- Direct Cloud API with our own Meta App + System User token (encrypted). Pin latest stable Graph API version in config.
- Verify `X-Hub-Signature-256`; ack fast (enqueue only); dedupe by message ID; handle out-of-order statuses; store raw payloads.
- Health check: WABA `subscribed_apps` must include our app.
- Identity is compound: phone/wa_id (nullable) + BSUID + parent BSUID + username. Match BSUID-first. Never key contacts only on phone.
- Download inbound media immediately to MinIO (URLs expire), virus-scan.
- Enforce 24h customer-service window; outside it, templates only. Opt-in before business-initiated messages; opt-outs instant.
- Calling API via WebRTC + coturn, feature-flagged per number. No fake "online/last seen". No fake "Status" posting.

## Workspace UI

- Must feel like WhatsApp Business Desktop/Mobile: left rail, chat list, conversation, collapsible contact-info pane; same density, ticks, voice notes, documents, photos/videos, location, contacts, reactions, replies, search, dark/light.
- Copy UX patterns only — NOT WhatsApp logo, name, icon files or artwork. Use OmniX Global Ai branding, own tokens, open-source icons, own wallpaper.
- Internal notes, assignment, collision indicator, SLA timers, templates, quick replies, CRM side panel.

## Brand

Logo: brand/logo-transparent.png (square PNG with a clear background, 1024 px or more). One file serves light and dark mode, the web header and login, favicons, and the phone home-screen icon. `pnpm icons` builds the web sizes; `npm run assets` in ../mobile builds the app icons.
Theme: default = "Classic Green" until the company's own colours are applied (../CUSTOMIZE.md step 5) (WhatsApp-like: #008069 actions, #D9FDD3 outbound, #EFEAE2 wallpaper); 3 alternates (Green and Gold, Emerald and Amber, Teal and Coral) ship as user-selectable themes. All tokens + contrast checks: docs/ui/DESIGN_TOKENS.md → packages/ui/tokens.
The logo keeps its own colours; never recolour it.
Never distort or recolor. Tokens must pass WCAG AA in light and dark.
3D only on login/landing and Founder cockpit, lazy-loaded, reduced-motion aware, never in inbox/forms/tables.

## Respond.io Migration (zero data loss)

M0 discovery → M1 idempotent bulk import (Respond.io API v2 + CSV export; re-host all media) → M2 shadow mode (our app subscribed to same WABA + API delta sync for outbound) → M3 100% reconciliation → M4 templates/integrations → M5 pilot → M6 cutover with rollback → M7 decommission ONLY after Founder's written sign-off.
Check WABA ownership first (Path A ours / Path B Respond.io's).

## Security Baseline (OWASP ASVS L2)

Argon2id, authenticator code once per device (ADR 0008), strict CSP, CSRF protection, rate limits, Zod validation everywhere, SSRF protection, AV-scanned uploads on separate domain, AES-256-GCM field encryption (passport, IDs, bank, tokens, HR pay), encrypted offsite backups (RPO ≤ 15 min, RTO ≤ 2 h, weekly restore test), hardened VPS (SSH keys, UFW, fail2ban, no public DB/Redis/MinIO ports, admin tools behind VPN).
Compliance tooling: UAE PDPL + GDPR, consent ledger, data-subject requests.

## Definition of Done

Acceptance criteria met · tests green · typecheck/lint clean · zero console errors · responsive + dark + RTL verified · permissions enforced and tested · audit logged · i18n strings externalized · docs/PROGRESS.md updated · migration safe · performance budget met (p95 API < 300 ms, chat open < 1 s, webhook ack < 200 ms).

## Workflow

- Plan Mode first. Work phase by phase (Phase 0–8 in the spec). Wait for Founder sign-off after each phase.
- Small commits, Conventional Commits. Keep docs/PROGRESS.md and docs/adr/ current.
- Every report: what was done, files changed, commands, test results, screenshots (light + dark), ADRs, ≤ 5 open questions, next steps. If blocked, state exactly what's needed and continue other work.

## Docs map

docs/UNDERSTANDING.md (scope summary, risks, assumptions) · docs/ARCHITECTURE.md · docs/DATA_MODEL.md · docs/RBAC_MATRIX.md · docs/SECURITY.md · docs/MIGRATION_RESPONDIO.md · docs/ui/UI_SPEC.md · docs/ui/DESIGN_TOKENS.md · docs/adr/ · docs/integrations/ · docs/DEPLOYMENT.md · docs/RUNBOOK.md · docs/CHANGELOG.md · docs/PROGRESS.md

## Current Status

WhatsApp inbox (Phase 1 WhatsApp half), EA store with USDT payments, licences, MT5 accounts, IB and live trading, chat export and the MT5 tools in `ea-tools/` are done. Open: CRM_2 data move, server install, phone app. The owner's 24 needs and their status: docs/PROGRESS.md, "New company".
