# Release notes: social media management and lead automation (December 2026)

One additive upgrade of the running CRM. Nothing existing is removed or reset; lead automation is
**off** until an admin switches it on, so chats and lead forms are shared exactly as before.
Decisions: ADR 0051 (social) and ADR 0052 (leads). Migration: `0035_social_library_lead_routing`.

## Feature list

### Social Media Management (menu: Social media management)

- **Dashboard:** scheduled, waiting for approval, published and failed posts, success rate (30
  days), running and paused repeats, posts waiting to be done by hand, library size, accounts
  connected, expiring or in error, coming up and recent failures, results by platform.
- **Content library:** create, edit, duplicate, archive, restore and delete posts with photos and
  videos, caption, hashtags, link and WhatsApp link, brand, department, category, campaign;
  templates; search and filters; preview of the final text; usage count and last use; files
  reordered or removed; a post is reused without uploading again.
- **Create post:** pick content, choose groups, accounts and manual destinations, then Publish
  now, Schedule once, Recurring, By hand or Save as draft; "Check where it goes" shows which
  destinations publish automatically and which become by-hand tasks and why.
- **Recurring rules:** every n hours, daily, every n days (2, 3…), weekly on chosen weekdays,
  monthly on chosen days (31 = last day), several times a day, start and end dates, stop after n
  posts or repeat until stopped, in any time zone (default Asia/Dubai); the next runs are shown
  before saving.
- **Recurring schedules:** pause, resume, edit (sends it back for approval when needed), stop.
- **Publishing calendar:** month, week and day; filters by platform, brand and campaign; drag a
  post to another day or hour, or pick a new time.
- **Publishing groups:** named sets of accounts and manual destinations.
- **Publishing history:** every attempt per account with link, error and tries; "Try again".
- **Connected accounts:** accounts and their mode, by-hand tasks (copy caption, download files,
  open destination, mark posted with its link, skip), manual destinations, publishing rules.
- **Engine:** persistent schedules, one post per slot even after restarts, catch-up window,
  retries with rate-limit back-off, expired-token detection, duplicate prevention, minimum gap,
  daily maximum, restart recovery, audit log, phone notifications for failures and by-hand tasks.

### Lead Automation (menu: Lead automation)

- **Assignment dashboard:** leads, automatic and manual assignments, unassigned, repeat
  enquiries, average first reply, conversion; by source, campaign, ad, consultant, department and
  rule; workload now with who is on leave; latest assignments.
- **Campaign mapping:** Meta campaign sync (ad accounts + encrypted token), browse campaigns, ad
  sets, ads and lead forms, map any of them to a team or consultant in one click; rules by ID
  first, then names, UTM and source.
- **WhatsApp mapping:** rules by number written to, ad clicked (referral), keywords in the first
  message, service, country, language, existing customer and working hours.
- **Assignment rules:** no-code builder (AND/OR, is, is not, contains, starts with, one of,
  contains any word, yes/no, filled in), order, on/off, "Test" against a sample lead before
  switching on; actions: team, consultant, department, client status, category, priority, chat
  labels, people to notify, follow-up appointment.
- **Distribution settings:** teams with direct, round robin, weighted round robin, least
  workload or skills; capacity, languages, countries and services per consultant; skip people on
  leave or not signed in; on/off switch, order of checks, keep returning customers with their
  consultant, default team or queue, outside-hours behaviour, working days and hours, repeat
  window, won statuses; intake API keys.
- **Escalation rules:** no reply within n minutes → reassign, notify supervisors, or both, at
  most n times, optionally counting working hours only.
- **Unassigned leads:** the queue, assign or reassign with a reason, history, open the chat.
- **Assignment logs:** every assignment, reassignment and escalation; all leads with filters.

### Roles and security

- New roles: Marketing Manager, Sales Manager, Department Manager (existing Super Admin =
  Founder, Admin, Social Media Manager and Consultant = Staff keep their rights).
- New permissions `lead_routing.read`, `lead_routing.manage`, `lead_routing.assign`.
- Tokens and lead details encrypted (AES-256-GCM FieldCrypto); intake keys stored as SHA-256;
  Meta webhooks still verified with `X-Hub-Signature-256`; every change audited; company data
  isolated by `organization_id` and tested.

## Limitations (need third-party approval or are not built)

- Facebook Groups, LinkedIn Groups, WhatsApp Channels and WhatsApp Status have no official
  posting API: by-hand tasks only.
- LinkedIn personal profiles, TikTok, Pinterest and YouTube uploads need the platform to approve
  the business's app; until then they are by-hand tasks. Snapchat has no general posting API.
- Video publishes automatically to Facebook Pages and Instagram (as Reels, which needs
  `PUBLIC_API_URL`); elsewhere by hand.
- Likes, comments and reach are not read from the platforms yet.
- "Trigger workflow" is covered by the concrete actions above; the CRM has no general workflow
  engine.
- Campaign names need the Meta System User token with `ads_read`; rules by ID work without it.
- Repeat enquiries that go back to the same consultant are not escalated again (the first lead
  already was).

## Deployment and rollback

1. Merge the pull request into `main`. The release workflow builds the images, deploys to
   **staging** and runs its health checks.
2. Smoke-test staging (below). Then approve the **production** environment in GitHub Actions.
3. `infra/scripts/deploy.sh <tag>` on the server takes a verified `pg_dump` and a pgBackRest
   backup **before** migrating, applies migration 0035 (additive: new tables, columns with
   defaults, new permissions and roles; no data deleted or rewritten), starts the new
   containers and checks health; on failure it puts the previous images back by itself.
4. Manual rollback: redeploy the previous tag (`deploy.sh <previous-tag>`). The schema change is
   additive, so the previous release runs on it unchanged. Restoring the pre-deploy dump is only
   needed if data must be rewound (docs/RUNBOOK.md "Rollback").

### Smoke tests after deploy

- Sign in as Admin: menu shows Social media management and Lead automation in English and
  Arabic, light and dark.
- Social: create content with a photo, "Check where it goes" for a Page, schedule it 10 minutes
  ahead, see it on the calendar, see it published in history.
- Leads: Lead automation shows "off" notice; create a team and a rule, run "Test", keep routing
  off until the team agrees, then switch it on and send one test lead with an intake key.
- Existing features: open Chats, AI social posts, Lead forms, Appointments, Attendance.

## Verification (this branch, before merge)

- Unit tests: shared 76, social 32, inbox 34, db 9, api 14, worker 6, all passing.
- Integration tests on PostgreSQL 16, MinIO and Mailpit (Testcontainers): API 26 files / 304
  tests and worker 6 files / 39 tests, all passing; new suites `lead-automation`,
  `social-library` and WhatsApp routing in `whatsapp-ingest`.
- Typecheck and lint clean in every package; `next build` succeeds.
- Migration 0035 applied on a copy of 0001–0034 with zero drift against the Prisma schema.
