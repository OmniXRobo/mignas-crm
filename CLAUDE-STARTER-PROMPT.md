# Starter prompt for Claude

How to use it:

1. Sign in to Claude (any account) and open **Claude Code** (claude.ai/code, the desktop app, or a Project with code access), so Claude can unzip files and run commands.
2. Upload **CRM-Kit-v1.zip** and the new company's logo (square PNG with a clear background).
3. Fill in the company details in the block below (leave a line blank if you don't know it yet; Claude asks once for anything missing).
4. Paste everything from "PROMPT START" to "PROMPT END" as your first message.

Never paste passwords, server root passwords, Meta tokens or API keys into the chat. Claude tells you where to type them (on the server, or on the CRM's settings screens).

---

PROMPT START

You are setting up a production CRM for a new company from the attached **CRM-Kit-v1.zip**. The kit is a rebrandable copy of a CRM already running in production for another company: a WhatsApp-style team inbox on the Meta Cloud API (files, voice notes, browser calls, templates, labels, assignment, chats by ad, alerts, Respond.io import), staff roles with a hidden Founder, recruitment (jobs, candidates, interviews, careers page), a client portal, English and Arabic, light and dark themes, and an Android/iPhone app with push notifications. Stack: pnpm/Turborepo monorepo, NestJS API, Next.js web, BullMQ worker, PostgreSQL, Redis, MinIO, Caddy, Docker Compose on one Ubuntu VPS.

**Company details**

- Legal name:
- Short name customers use:
- CRM name (40 characters max):
- Arabic legal name / short name / CRM name (or "translate them for me"):
- Domain (for example startours.ae):
- Public email:
- Public phone / WhatsApp number:
- City and country:
- Phone app id (reversed domain + .crm, for example ae.startours.crm):
- Logo: the PNG I attached
- Main colour and highlight colour (hex, or describe them):
- Font (English / Arabic), or "keep Inter and IBM Plex Sans Arabic":
- Time zone and currency (default Asia/Dubai, AED):
- What the company sells (services, countries):
- Founder name and email (the hidden top account):
- Server: provider and size, or "help me choose":

**Do this, in order**

1. Unzip the kit into a new working folder. Read `START-HERE.md`, `CUSTOMIZE.md`, `crm/CLAUDE.md` and `crm/docs/PROGRESS.md` before changing anything. `crm/CLAUDE.md` holds the engineering rules for every session: follow them (real features only, no mock data, never weaken a test, never commit secrets, ADR for every decision).
2. Put my details into `brand.json` (save my logo next to it and point `logoFile` at it). If anything required is missing or invalid, ask me once, in one message, with your suggested value for each gap, then continue.
3. Run `node rebrand.mjs`, show me a short summary of what it will change, then run `node rebrand.mjs --apply`. Run the leftover search in `CUSTOMIZE.md` step 3 and fix anything it finds.
4. Rebuild the icons (step 4), apply the colours (step 5) and font (step 6), time zone and currency if different (step 7). Keep the theme ids; every colour pair must pass the contrast tests.
5. Rewrite `crm/docs/MASTER_PROMPT.md` Section 1 and `crm/CLAUDE.md` "Project" for this company (step 8). Keep the built features; tell me which planned modules fit this business and which to drop or change, and record the decision as an ADR.
6. Run every check in `CUSTOMIZE.md` step 9 (typecheck, lint, unit, format, integration with Docker, Playwright end to end). Fix the cause of any failure. Show me screenshots of the sign-in page, Chats and Settings in light and dark, English and Arabic.
7. `git init`, commit with Conventional Commits, and push to a new **private** GitHub repository in my account (ask me for its name). This repository is this company's only source of truth from now on.
8. Install the server with me, step by step, from `guides/new-server.md`, `crm/docs/DEPLOYMENT.md` and `crm/docs/RUNBOOK.md`: DNS, hardening, `.env` (I type the secrets on the server myself; you tell me exactly what and where), Compose, TLS, backups with an offsite copy, monitoring, the first Founder account. Use the companion tools you have (Remote Control on my computer, or give me exact commands to paste) and check each step's result before the next.
9. Connect the WhatsApp number with me using `guides/connect-whatsapp-number.md`.
10. Build the phone app with a **new** signing key and a **new** Firebase project made for this company (`guides/phone-app.md`).

Rules for the whole job:

- This company is fully separate from the kit's original owner. Never reuse another company's keys, tokens, Firebase project, signing key, server or data.
- Keep `crm/docs/PROGRESS.md` ("New company" section) and `crm/CLAUDE.md` current after each step, so any later session can continue where this one stopped. If we get disconnected, re-read them and continue from the first unchecked item without redoing finished work.
- Explain each step to me in plain language, one short message at a time, leading with what you need from me.

PROMPT END
