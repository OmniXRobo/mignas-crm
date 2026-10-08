# Respond.io → FlyDesk Migration (zero data loss)

Status: draft plan for Founder review · 2026-09-26. **Respond.io subscription is cancelled only after the Founder's written sign-off (M7).**

> **Verification status:** nothing in this document about Respond.io's API (endpoint names, pagination, rate limits, field names, attachment URL lifetime) or Meta's migration procedure has been verified against live documentation yet. These are marked **[verify]**. M0 fetches the current official docs and records them in `docs/integrations/respondio.md` and `docs/integrations/meta-whatsapp.md` before any importer code is written.

## 1. Goal and acceptance

Every contact, conversation, message, note/comment, tag, custom field and media file from Respond.io (WhatsApp, Instagram, Messenger) appears in FlyDesk under the correct contact.

Acceptance:

- 100% of contacts and messages reconciled, or an exceptions list the Founder approves.
- Zero message loss in the cutover window, proved by comparing our raw `webhook_inbox` log with the `messages` table.
- Rollback rehearsed on staging. All agents trained.

## 2. Phases

| Phase                       | When                      | What                                                                                                                                                                                                                         | Exit criteria                                            |
| --------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| **M0 Discovery**            | Phase 1                   | Inventory channels, numbers, WABA ownership, counts, custom fields, tags, lifecycle stages, users, templates, workflows/bots, CTWA and CAPI connections. Confirm plan has API access and its rate limits. Fill §4 mapping.   | Ownership path chosen (A/B); mapping signed off          |
| **M1 Bulk import**          | Phase 1 (staging dry-run) | Idempotent, resumable, checkpointed importer: contacts → conversations → messages (+ media re-hosted to MinIO) → notes/comments → tags/fields → agent mapping. `external_source=respondio` + external IDs.                   | Dry-run reconciliation report on staging                 |
| **M2 Shadow mode**          | Phase 1                   | Our Meta App + System User subscribed to the same WABA (`POST /{WABA_ID}/subscribed_apps`) so we receive inbound live. Delta sync from Respond.io every few minutes for outbound, notes, assignments. **CRM does not send.** | 7 days of shadow with no gaps                            |
| **M3 Reconciliation**       | Phase 2                   | Per-contact comparison: message counts, first/last timestamps, media presence + SHA-256. Fix until 100% or approved exceptions.                                                                                              | Report = 100% / approved exceptions                      |
| **M4 Templates and config** | Phase 8                   | Confirm approved templates on our WABA (recreate/resubmit if needed); rebuild essential bots as automations; repoint Lead Ads, CAPI, CTWA to CRM.                                                                            | All live templates present; integrations pointing to CRM |
| **M5 Pilot**                | Phase 8                   | Small team sends from CRM; monitor delivery, webhook health, quality rating.                                                                                                                                                 | Agreed pilot period with no incidents                    |
| **M6 Cutover**              | Phase 8                   | Low-traffic window, minute-by-minute runbook (§6), rollback ready. Respond.io stays connected read-only 14–30 days.                                                                                                          | Send/receive verified on every channel                   |
| **M7 Decommission**         | After sign-off            | Final full export (CSV + JSON) encrypted to cold storage; remove Respond.io app/partner access from WABA; cancel subscription.                                                                                               | **Founder's written sign-off**                           |

## 3. WABA ownership checklist (for the Founder, in Meta Business Suite)

Do this before M1; it decides Path A or Path B.

1. Open **business.facebook.com → Settings (Business settings)**. Note which **Business Portfolio** you are in and its ID.
2. Go to **Accounts → WhatsApp accounts**. Is the OmniX Global Ai WhatsApp Business Account listed here?
   - Listed, with **"Owned by: OmniX Global Ai…"** (your portfolio) → likely **Path A**.
   - Listed as **shared / partner access**, or not listed at all → owned elsewhere → likely **Path B**. [verify exact labels]
3. Click the WABA → note the **WABA ID** and every **phone number** with its **phone number ID**, display name, and status.
4. Check **Partners / Connected apps** on the WABA: note Respond.io (or its BSP partner) and what permissions they hold.
5. Check **Payment method** on the WABA: who pays for messaging? Before cutover, **your own payment method must be on the WABA**.
6. Check **System users** in Business settings: do you have one? (We will create a dedicated one for FlyDesk with only the WhatsApp permissions it needs.)
7. Check **Apps**: do you already own a Meta App? We will create or use one owned by your portfolio.
8. Note **two-step verification PIN** holder for each number (needed for Path B and some re-registrations).
9. List other connected assets: **Instagram account(s), Facebook Page(s), ad account(s), Pixel/Dataset**, and which of them Respond.io is connected to.
10. Screenshot each page and share them with us (redact nothing we'd need, but never share passwords or tokens in chat).

**Path A (WABA owned by you):** no number migration. Add our app + System User, run M2–M6, then remove Respond.io's access.
**Path B (WABA owned by Respond.io/partner):** follow Meta's current official migration procedure between WABAs/solutions [verify at the time]: two-step PIN, template duplication behaviour, display name and quality carry-over, billing. Minimise the risk window.

## 4. Draft field mapping

| Respond.io entity / field [verify names]              | FlyDesk target                                                                        | Notes                                                              |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Contact id                                            | `migration_record_map(source=respondio, source_type=contact)` + `contact.external_id` | idempotency key                                                    |
| firstName, lastName                                   | `contact.display_name`, `first_name`, `last_name`                                     |                                                                    |
| phone                                                 | `contact_identity(channel=whatsapp).phone_e164`                                       | normalise with libphonenumber; keep raw in `raw_phone`             |
| email                                                 | `contact_identity(channel=email).email`                                               | lowercase, citext                                                  |
| language                                              | `contact.preferred_language`                                                          | map to BCP-47                                                      |
| countryCode                                           | `contact.residence_country` (if reliable)                                             | review in M0                                                       |
| profilePic                                            | `attachment` (re-hosted)                                                              | URL may expire                                                     |
| channel identities (WA id, IG id, Messenger PSID)     | `contact_identity` rows (`wa_id`, `igsid`, `psid`)                                    | one contact, many identities                                       |
| tags                                                  | `tag` + `contact_tag`                                                                 | create missing tags                                                |
| custom fields                                         | `custom_field_definition` + `custom_field_value`                                      | type-mapped; unknown types → text + flagged                        |
| lifecycle stage                                       | `contact.lifecycle_stage`                                                             | mapping table agreed in M0                                         |
| assignee (user)                                       | `conversation.assignee_id` via user mapping                                           | unmapped → "Imported (unassigned)" queue                           |
| conversation (open/closed, timestamps)                | `conversation`                                                                        | one per contact per channel account                                |
| message id                                            | `message.external_id` (respondio id) + `wamid` when present                           | `ON CONFLICT DO NOTHING`                                           |
| message direction, sender (contact/user/bot/workflow) | `message.direction`, `sent_by_user_id`, `content.sender_kind`                         |                                                                    |
| message type + body                                   | `message.type`, `message.content`                                                     | unsupported types stored raw with placeholder render               |
| message status                                        | `message.status`                                                                      | as last known                                                      |
| attachments                                           | `attachment` (MinIO, SHA-256, AV-scanned)                                             | download during import; failures → retry queue + exceptions report |
| comments (internal notes)                             | `note`                                                                                | author mapped; @mentions preserved as text                         |
| closing notes / conversation summary                  | `note` (kind=closing)                                                                 |                                                                    |
| users                                                 | `user` mapping table (email match)                                                    | Founder confirms                                                   |
| workflows / bots                                      | documented in M0, rebuilt as automations in M4                                        | not auto-migrated                                                  |
| templates                                             | re-synced from Meta (they live on the WABA)                                           |                                                                    |

## 5. Importer design

- Runs in `worker` as `ImportJob` with per-stage checkpoints (`cursor`, `last_contact_id`) in Postgres; safe to kill and resume.
- **Rate-limit aware**: token bucket sized to Respond.io's documented limit [verify]; honours `429` + `Retry-After`.
- Idempotent everywhere: `migration_record_map` unique on `(source, source_type, source_id)`; messages unique on `(external_source, external_id)` and on `wamid`.
- Attachments downloaded immediately, hashed, virus-scanned, re-hosted; the original URL is recorded for audit.
- Every run emits a reconciliation report: counts per contact, first/last message timestamps, attachment counts + hashes, and an exceptions CSV.
- **Dry run on staging first**, with a production-sized copy of Respond.io data stored encrypted; staging never sends messages.

## 6. Cutover runbook outline (M6)

| T        | Step                                                   | Owner     | Rollback                      |
| -------- | ------------------------------------------------------ | --------- | ----------------------------- |
| T-7d     | Pilot green, templates confirmed, agents trained       | Ops       | —                             |
| T-1d     | Announce freeze window; final staging rehearsal        | Founder   | —                             |
| T-0:00   | Freeze sending in Respond.io (agents stop)             | Ops       | Unfreeze Respond.io           |
| T+0:05   | Final delta sync; reconciliation must be 100%          | Worker    | Abort, unfreeze               |
| T+0:20   | Enable CRM sending for all agents (feature flag)       | L0        | Flag off, unfreeze Respond.io |
| T+0:25   | Test send/receive on every number, IG, Messenger       | QA        | Same                          |
| T+0:40   | Repoint Lead Ads, CAPI, CTWA destinations              | Marketing | Repoint back                  |
| T+1:00   | Declare cutover; Respond.io read-only, still connected | Founder   | Re-enable Respond.io          |
| T+14–30d | Grace period ends → M7 only with written sign-off      | Founder   | —                             |

Zero-loss proof: for the cutover window, every `webhook_inbox` message event has exactly one `messages` row, and every Respond.io message in the final delta exists in `messages`.
