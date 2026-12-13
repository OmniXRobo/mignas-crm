# ADR 0052: Lead automation: rules, teams, fallbacks and escalation

Date: 2026-12-13 · Status: accepted

## Context

Leads arrive from Meta lead forms, click-to-WhatsApp ads, plain WhatsApp chats, websites,
landing pages and other systems. The business wants each one to reach the right consultant by
campaign, ad set, ad or form (stable IDs first, names second), by the WhatsApp number written to,
the ad clicked or words in the first message, by service, country and language, keeping returning
customers with their consultant, sharing fairly inside a team (round robin, weighted, least
workload, skills), skipping people on leave, with a queue when nobody fits, manual reassignment,
escalation when nobody replies, deduplication and a record of why each lead went where it went.
The earlier sharing (ADR 0027 by number, ADR 0028 by ad, ADR 0041 by form) must keep working
until the business switches the new routing on.

## Decision

- **Off by default.** `app_settings` `lead_routing.settings.enabled` is false after the upgrade,
  so behaviour is unchanged until an admin turns it on (module flag `module.lead_automation`
  hides the screens and routes entirely).
- **One engine** (`packages/inbox/src/routing/engine.ts`) used by the WhatsApp ingest (new or
  unassigned chats on Cloud API numbers), Meta lead forms and the intake API. Every lead is a
  `lead_intakes` row, idempotent per (source, source reference): a webhook delivered twice is
  filed once.
- **Precedence of stages**, configurable: returning customer → Meta IDs → campaign/ad names →
  WhatsApp ad click → WhatsApp number → keywords/service/country/language → other rules →
  default team → unassigned queue. A rule's stage follows from its kind and the fields it tests;
  inside a stage, lower `priority` runs first. Conditions combine with AND or OR and use
  equals, not equals, contains, starts with, one of, contains any word (whole words, case and
  accent insensitive), yes/no and filled-in.
- **Actions** set the department, a team (pool) or a consultant, category, priority, chat labels,
  client status, people to notify, and a follow-up appointment. There is no general workflow
  engine in the CRM, so "trigger workflow" is covered by these concrete actions.
- **Teams** (`lead_pools`) share by direct, round robin, smooth weighted round robin, least
  workload or skills. The pool row is locked (`SELECT … FOR UPDATE`) while choosing, so leads
  arriving at the same moment still go in turn. Availability uses the attendance module: active
  users, not on leave today, optionally signed in, under their capacity.
- **Deduplication:** a lead from the same phone, email or contact within the window (default 90
  days) is linked to the earlier one (`repeat_of_id`); when it goes back to the same consultant
  its status is `duplicate`.
- **Escalation** (`lead_escalation_rules`): no outbound reply within n minutes (optionally only
  working hours) → reassign inside the team excluding earlier holders, notify supervisors, or
  both, up to a maximum number of times. Every change is a `lead_assignment_events` row and an
  audit entry; manual reassignment needs a reason.
- **Meta catalog sync:** with ad account IDs and a System User token (`ads_read`, encrypted with
  FieldCrypto), campaigns, ad sets and ads are read nightly and on demand, and lead forms from
  each connected Page, into `meta_ad_catalog`, so names are shown and rules can be made from them.
- **Intake API:** `POST /api/v1/webhooks/leads` with `Authorization: Bearer fdl_…`; keys are
  shown once and stored as SHA-256; contact details are stored encrypted.

## Consequences

- Leads have one record and one history whatever their source; the dashboard shows the rule
  behind each.
- The legacy sharing settings stay in place and are used whenever routing is off.
