# Data Model

Status: draft for Founder review · 2026-09-26. Refined per phase; Prisma schema in `packages/db` becomes the source of truth from Phase 0.

## Conventions (apply to every table unless noted)

| Column                           | Type                                                              | Notes                                                    |
| -------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------- |
| `id`                             | uuid (v7)                                                         | PK, app-generated                                        |
| `organization_id`, `branch_id`   | uuid                                                              | FK; RLS/service scoping                                  |
| `created_at/by`, `updated_at/by` | timestamptz / uuid                                                | UTC                                                      |
| `deleted_at/by`                  | timestamptz / uuid                                                | soft delete; hard delete only via audited erasure        |
| `version`                        | int                                                               | optimistic locking on editable records                   |
| money                            | `*_minor bigint` + `currency char(3)`                             | FX snapshot `fx_rate numeric(18,8)`, `fx_rate_date`      |
| encrypted fields                 | `bytea` (`*_enc`) + `*_hash` (HMAC-SHA256 for lookup) + `*_last4` | AES-256-GCM envelope encryption                          |
| external refs                    | `external_source`, `external_id`                                  | unique together; used by Respond.io import and suppliers |

Partitioned monthly by `created_at`: `messages`, `message_status_events`, `audit_logs`, `webhook_inbox`, `automation_runs`.

## 1. Identity, access, audit

```mermaid
erDiagram
  ORGANIZATION ||--o{ BRANCH : has
  ORGANIZATION ||--o{ DEPARTMENT : has
  DEPARTMENT ||--o{ TEAM : has
  USER }o--|| BRANCH : "home branch"
  USER }o--o{ TEAM : "member of"
  USER }o--o{ ROLE : "assigned"
  ROLE ||--o{ ROLE_PERMISSION : grants
  PERMISSION ||--o{ ROLE_PERMISSION : in
  USER ||--o{ SESSION : has
  USER ||--o{ MFA_FACTOR : has
  USER ||--o{ AUDIT_LOG : "actor of"
  APPROVAL_REQUEST }o--|| USER : "maker"
  APPROVAL_REQUEST }o--o| USER : "checker"
  FEATURE_FLAG }o--|| ORGANIZATION : scoped
  INTEGRATION_CREDENTIAL }o--|| ORGANIZATION : scoped

  USER {
    uuid id PK
    citext email UK
    text password_hash "argon2id"
    text locale
    text timezone
    text theme
    enum status
  }
  ROLE {
    uuid id PK
    text key UK
    int level "0-4"
    bool system
  }
  PERMISSION {
    text key PK "action:resource"
    text description
  }
  ROLE_PERMISSION {
    uuid role_id FK
    text permission_key FK
    enum scope "own|team|department|branch|all"
    jsonb field_rules
  }
  MFA_FACTOR {
    uuid id PK
    enum type "totp"
    bytea secret_enc
  }
  SESSION {
    uuid id PK
    text refresh_hash
    inet ip
    text user_agent
    timestamptz expires_at
  }
  AUDIT_LOG {
    uuid id PK
    text action
    text entity_type
    uuid entity_id
    jsonb diff
    uuid request_id
    bytea prev_hash
    bytea hash "hash chain"
  }
  APPROVAL_REQUEST {
    uuid id PK
    text kind
    jsonb payload
    enum status
  }
```

## 2. Contacts and conversations

```mermaid
erDiagram
  CONTACT ||--o{ CONTACT_IDENTITY : "known as"
  CONTACT }o--o| COMPANY : "works for"
  CONTACT }o--o| HOUSEHOLD : "belongs to"
  CONTACT ||--o{ CONSENT : records
  CONTACT ||--o{ PASSPORT : holds
  CONTACT }o--o{ TAG : tagged
  CONTACT ||--o{ CUSTOM_FIELD_VALUE : has
  CUSTOM_FIELD_DEFINITION ||--o{ CUSTOM_FIELD_VALUE : defines
  CHANNEL_ACCOUNT ||--o{ CONVERSATION : hosts
  CONTACT ||--o{ CONVERSATION : in
  CONVERSATION ||--o{ MESSAGE : contains
  MESSAGE ||--o{ MESSAGE_STATUS_EVENT : tracks
  MESSAGE ||--o{ ATTACHMENT : carries
  CONVERSATION ||--o{ NOTE : has
  CHANNEL_ACCOUNT ||--o{ TEMPLATE : owns
  TEMPLATE ||--o{ TEMPLATE_VERSION : versions
  BROADCAST ||--o{ BROADCAST_RECIPIENT : targets
  BROADCAST }o--|| TEMPLATE_VERSION : uses
  CONVERSATION ||--o{ CALL : has
  CALL ||--o{ CALL_EVENT : logs
  WEBHOOK_INBOX ||--o| MESSAGE : produced

  CONTACT {
    uuid id PK
    enum type "lead|client|traveller|corporate|supplier"
    text display_name
    text_array nationalities
    text residence_country
    date residence_visa_expiry
    date dob
    text preferred_language
    uuid owner_id FK
    text lifecycle_stage
    int lead_score
    uuid merged_into_id
  }
  CONTACT_IDENTITY {
    uuid id PK
    enum channel "whatsapp|instagram|messenger|email|webchat|phone"
    text phone_e164 "nullable"
    text wa_id "nullable"
    text bsuid "nullable, match first"
    text parent_bsuid
    text username
    text psid
    text igsid
    citext email
  }
  PASSPORT {
    uuid id PK
    bytea number_enc
    text number_hash
    text number_last4
    char issuing_country
    date expiry_date
  }
  CONSENT {
    uuid id PK
    enum purpose "whatsapp_optin|marketing_email|data_processing"
    enum state "granted|revoked"
    text source
    jsonb proof
    timestamptz at
  }
  CHANNEL_ACCOUNT {
    uuid id PK
    enum kind "wa_number|ig_account|fb_page|webchat|email"
    text waba_id
    text phone_number_id
    text quality_rating
    text messaging_tier
  }
  CONVERSATION {
    uuid id PK
    uuid assignee_id FK
    uuid team_id FK
    enum status "open|snoozed|resolved"
    timestamptz last_inbound_at "24h window"
    timestamptz sla_due_at
  }
  MESSAGE {
    uuid id PK
    timestamptz created_at "partition key"
    enum direction "in|out"
    enum type
    text external_id "wamid, unique"
    enum status
    jsonb content
    uuid reply_to_id
    uuid sent_by_user_id
    text external_source
  }
  MESSAGE_STATUS_EVENT {
    uuid id PK
    enum status
    jsonb error
    jsonb pricing
    timestamptz occurred_at
  }
  ATTACHMENT {
    uuid id PK
    text object_key
    text mime
    bigint bytes
    text sha256
    enum av_status
  }
  WEBHOOK_INBOX {
    uuid id PK
    text source
    text dedupe_key UK
    bytea payload_enc
    enum status
  }
```

**Identity matching order:** `bsuid` → `wa_id`/`phone_e164` → `email` → `passport.number_hash`. Unique partial indexes per channel on each non-null identifier. A contact may have several identities; merges keep all of them and record `merged_into_id` for 30-day undo.

### Consultant workspace (ADR 0062, migration 0041)

- `staff_tasks`: follow-ups (`kind = follow_up`) and tasks for one person, optionally linked to a
  contact, chat or lead; `due_at`, `priority`, `status` (open, done, cancelled), `reminded_at`
  (reminder claimed once), soft delete and `version` for safe edits.
- `staff_notices`: the bell. One row per notice to a person (`kind` chat_transferred,
  lead_transferred, task_assigned, task_due), with a link, `read_at` and `pushed_at`.
- `channel_accounts.last_check_at`, `last_check_ok`, `last_check_error`: the last Check
  Connection.
- `social_contents.post_type` (`auto` or a format), `ai_image_size`; `social_post_targets.post_type`
  and `extra_image_keys` (the further photos of a multi-photo post or carousel).

### Lead register (ADR 0067, migration 0045)

- `lead_imports`: one uploaded register: file name, kind, sha256 of the file, uploader, chosen
  consultant, `status` (draft, running, done), settings (column mapping, status mapping), counts
  (total, imported, updated, separate, duplicates, skipped, failed), the parsed rows and the failed
  rows encrypted (AES-256-GCM). Drafts older than 24 hours are deleted.
- `lead_intakes.lead_date` (the date in the file, separate from `received_at`) and `import_id`.
- `contacts.email_enc` (encrypted) and `email_hash` (sha256 of the lower-cased email, for duplicate
  checks).

## 3. Sales and finance

```mermaid
erDiagram
  PIPELINE ||--o{ STAGE : has
  CONTACT ||--o{ LEAD : generates
  LEAD ||--o| DEAL : "converts to"
  DEAL }o--|| STAGE : "sits in"
  DEAL ||--o{ QUOTE : has
  QUOTE ||--o{ QUOTE_LINE : lines
  SERVICE_ITEM ||--o{ QUOTE_LINE : priced
  PRICE_BOOK ||--o{ SERVICE_ITEM : prices
  QUOTE ||--o| INVOICE : "converts to"
  INVOICE ||--o{ INVOICE_LINE : lines
  TAX_RATE ||--o{ INVOICE_LINE : applies
  INVOICE ||--o{ PAYMENT_ALLOCATION : "paid by"
  PAYMENT ||--o{ PAYMENT_ALLOCATION : allocates
  PAYMENT ||--o{ REFUND : refunded
  INVOICE ||--o{ CREDIT_NOTE : corrected
  COMMISSION_RULE ||--o{ COMMISSION_STATEMENT : produces
  USER ||--o{ COMMISSION_STATEMENT : earns
  ATTRIBUTION_TOUCH }o--|| LEAD : credits
  AD_CAMPAIGN ||--o{ AD_SPEND_DAILY : spends
  AD_CAMPAIGN ||--o{ ATTRIBUTION_TOUCH : sources

  DEAL {
    uuid id PK
    uuid pipeline_id FK
    bigint value_minor
    char currency
    enum status "open|won|lost"
    text lost_reason
  }
  QUOTE {
    uuid id PK
    text number UK
    date valid_until
    enum status
    numeric fx_rate
  }
  INVOICE {
    uuid id PK
    text number UK "INV-2026-000001"
    enum kind "proforma|tax"
    enum status "draft|issued|partially_paid|paid|void"
    timestamptz issued_at "immutable after"
    bigint total_minor
    bigint vat_minor
  }
  INVOICE_LINE {
    uuid id PK
    enum tax_treatment "standard|zero|exempt|out_of_scope"
    bool pass_through "embassy/VFS fees"
    bigint cost_minor
  }
  PAYMENT {
    uuid id PK
    enum method "gateway|bank|cash|pos|cheque"
    text gateway
    text gateway_payment_id UK
    bigint amount_minor
    enum status
  }
  ATTRIBUTION_TOUCH {
    uuid id PK
    text source
    text ad_id
    text ctwa_clid
    text gclid
    text fbclid
    jsonb utm
  }
```

## 4. Cases and documents

```mermaid
erDiagram
  COUNTRY_VISA_CONFIG ||--o{ DOCUMENT_REQUIREMENT : requires
  VISA_CASE }o--|| COUNTRY_VISA_CONFIG : "uses version"
  VISA_CASE ||--o{ VISA_CASE_TRAVELLER : covers
  CONTACT ||--o{ VISA_CASE_TRAVELLER : travels
  VISA_CASE ||--o{ CASE_DOCUMENT : collects
  DOCUMENT_REQUIREMENT ||--o{ CASE_DOCUMENT : satisfies
  VISA_CASE ||--o{ APPOINTMENT : books
  VISA_CASE ||--o{ PASSPORT_CUSTODY_EVENT : logs
  IMMIGRATION_PATHWAY_CONFIG ||--o{ IMMIGRATION_CASE : "uses version"
  IMMIGRATION_CASE ||--o{ CASE_DOCUMENT : collects
  IMMIGRATION_CASE }o--o| REGULATED_ADVISER : "advised by"
  CASE_DOCUMENT ||--o{ DOCUMENT_VERSION : versions
  ESIGN_ENVELOPE ||--o{ ESIGN_SIGNER : signers

  COUNTRY_VISA_CONFIG {
    uuid id PK
    char destination
    text visa_type
    int version
    jsonb rules
    text source_url
    date last_reviewed
  }
  VISA_CASE {
    uuid id PK
    text number UK
    uuid deal_id FK
    text stage
    date travel_from
    date travel_to
    enum outcome "approved|refused|withdrawn"
    text refusal_reason
  }
  CASE_DOCUMENT {
    uuid id PK
    enum status "requested|received|rejected|approved"
    text reject_reason
    date expiry
  }
  PASSPORT_CUSTODY_EVENT {
    uuid id PK
    enum event "received|stored|handed_courier|handed_embassy|returned"
    text location
    uuid staff_id
    text_array photo_keys
  }
```

## 5. Bookings

```mermaid
erDiagram
  BOOKING ||--o{ FLIGHT_SEGMENT : flight
  BOOKING ||--o{ HOTEL_STAY : hotel
  BOOKING ||--o{ CRUISE_SAILING : cruise
  BOOKING ||--o{ BUS_TRIP : bus
  BOOKING ||--o{ INSURANCE_POLICY : insurance
  BOOKING ||--o{ TRANSFER : transfer
  BOOKING }o--o| BOOKING : "package parent"
  BOOKING }o--|| SUPPLIER : "sourced from"
  SUPPLIER ||--o{ SUPPLIER_PAYABLE : owed
  BOOKING ||--o{ BOOKING_DEADLINE : deadlines
  ITINERARY ||--o{ BOOKING : includes

  BOOKING {
    uuid id PK
    enum kind "flight|hotel|cruise|bus|insurance|transfer|tour|package"
    text pnr_or_confirmation
    bigint net_minor
    bigint sell_minor
    enum status
  }
  BOOKING_DEADLINE {
    uuid id PK
    enum kind "ticketing|option|cancellation|final_payment"
    timestamptz due_at
  }
```

## 6. HR domain (separate schema `hr`, RLS enforced)

```mermaid
erDiagram
  REQUISITION ||--o{ JOB : opens
  JOB ||--o{ APPLICATION : receives
  CANDIDATE ||--o{ APPLICATION : submits
  APPLICATION ||--o{ APPLICATION_STAGE_EVENT : moves
  APPLICATION ||--o{ INTERVIEW : schedules
  INTERVIEW ||--o{ SCORECARD : scored
  APPLICATION ||--o| OFFER : offered
  OFFER ||--o| EMPLOYEE : "hired as"
  EMPLOYEE ||--o{ EMPLOYMENT_CONTRACT : contracts
  EMPLOYEE ||--o{ LEAVE_REQUEST : requests
  EMPLOYEE ||--o{ ATTENDANCE : logs
  EMPLOYEE ||--o{ ONBOARDING_CHECKLIST : onboards
  EMPLOYEE |o--o| USER : "CRM account"

  CANDIDATE {
    uuid id PK
    text name
    text phone_e164
    text bsuid
    date anonymise_after
  }
  EMPLOYMENT_CONTRACT {
    uuid id PK
    bytea salary_enc
    date start_date
    int probation_days
    int notice_days
  }
```

`Candidate` and `Employee` never reference `CONTACT`; WhatsApp conversations on the recruitment number are stored in `hr.conversations` / `hr.messages` with the same shape, so client-side queries can never join into them.

**Social media (ADR 0047, migration 0032):** `SOCIAL_OAUTH_APP (organization_id + platform PK, client_id, secret_enc)`; `SOCIAL_ACCOUNT (platform, external_id UK per org, parent_id → Instagram's Facebook Page, credentials_enc, token_expires_at, settings, enabled, poll_state)`; `SOCIAL_THREAD (account_id, kind dm|comment, external_id UK per account, assignee_ids uuid[], status, unread)`; `SOCIAL_MESSAGE (thread_id, external_id UK per thread, direction, author, text, media, status)`; `SOCIAL_POST (status draft…published, brief, image_prompt, scheduled_for, plan_id, decided_by/at, version)` → `SOCIAL_POST_TARGET (account_id, caption, image_key, width, height, public_token UK, status, external_id, url)`; `SOCIAL_PLAN (weekdays, time_of_day, time_zone, account_ids, topics, last_slot_at, deleted_at)`.

**Social library (ADR 0051, migration 0035):** `SOCIAL_CONTENT (title, caption, hashtags, link_url, whatsapp_url, brand, department_id, category, campaign, is_template, status draft|ready|archived, publish_count, version, deleted_at)` → `SOCIAL_MEDIA_FILE (kind image|video, storage_key, mime_type, size, width, height, position, cuts json)`; `SOCIAL_DESTINATION (kind, name, url, brand, enabled)`; `SOCIAL_PUBLISHING_GROUP (account_ids, destination_ids)`; `SOCIAL_SCHEDULE (content_id, kind now|once|recurring|manual|draft, status, account_ids, destination_ids, group_ids, time_zone, start_at, recurrence json, run_count, next_run_at, version)`; `SOCIAL_POST` gains `content_id, schedule_id, slot_at (UK schedule_id+slot_at)`, `SOCIAL_POST_TARGET` gains `video_key` and status `skipped`; `SOCIAL_MANUAL_TASK (post_id, destination_id UK, kind, caption, due_at, status pending|done|skipped, done_by, posted_url)`.

**Social group automation (ADR 0054, migration 0036):** `SOCIAL_DESTINATION` gains `url_key (UK per org among live rows), categories, countries, languages, audience, promotion, rules_note, membership, permission, activity, member_count, min_days_between_posts, blacklisted, blacklist_reason, categorized_at`; `SOCIAL_CONTENT` gains `target_countries, languages, audience, products, objective, keywords`; `SOCIAL_SCHEDULE` gains `group_options json`; `SOCIAL_MANUAL_TASK` gains `score, ref_code UK, problem` and statuses `rejected|held`; `SOCIAL_GROUP_SCORE (content_id + destination_id PK, content_version, group_updated_at, category, audience, conflict, reason, provider)`; `SOCIAL_PUBLISHING_HOLD (scope account|platform|destination, account_id, platform, destination_id, kind, message, created_by, notified_at, resolved_at, resolved_by, resolve_note)`; `SOCIAL_GROUP_LEAD (lead_intake_id UK, task_id, destination_id, schedule_id, content_id, ref_code)`.

**Library auto-schedule (ADR 0056, migration 0037):** `SOCIAL_SCHEDULE` gains `rotation_content_ids uuid[]` (more library posts posted in turn, one per run).

**Group sources (ADR 0058, migration 0039):** `SOCIAL_GROUP_IDENTITY (kind facebook_page|facebook_profile|linkedin_profile, name, account_id → the connected Facebook Page, profile_url, enabled, last_sync_at, last_sync_count, deleted_at)`; `SOCIAL_DESTINATION` gains `identity_ids uuid[]` (the posting accounts that joined the group); `SOCIAL_MANUAL_TASK` gains `identity_id` (the account that posts it). No credential is stored for a posting account.

**Lead automation (ADR 0052, migration 0035):** `LEAD_ROUTING_RULE (kind campaign|whatsapp|rule, stage, priority, enabled, conditions json, actions json, match_count, version)`; `LEAD_POOL (method, members json, only_available, require_signed_in, rr_state json)`; `LEAD_ESCALATION_RULE (pool_id, response_minutes, action, supervisor_ids, max_reassignments)`; `LEAD_INTAKE (source, source_ref UK per org, facts json, details_enc, phone_hash, email_hash, status assigned|unassigned|duplicate, repeat_of_id, rule_id, stage, method, pool_id, department_id, assignee_id, assigned_at, first_response_at, escalations, past_assignee_ids)` → `LEAD_ASSIGNMENT_EVENT (from, to, by, method, reason, rule)`; `LEAD_INTAKE_KEY (key_hash UK, prefix, revoked_at)`; `META_AD_CATALOG (kind campaign|adset|ad|form, external_id UK per org+kind, name, parent ids, status)`.

**Company email (ADR 0065, migration 0044):** `MAIL_SERVER (organization_id PK, imap_host, imap_port, smtp_host, smtp_port, smtp_security tls|starttls, domains text[])`; `MAIL_ACCOUNT (user_id UK, address, display_name, password_enc (FieldCrypto), signature, signature_image bytea + type, width, height, size, updated_at (migration 0052), status connected|error, last_error, last_checked_at, version)`. Mail itself stays on the mail server and is read live over IMAP.

**WhatsApp by QR code (ADR 0073, migration 0050):** `CHANNEL_ACCOUNT` gains `link_method (meta|qr)`; `WHATSAPP_QR_SESSION (channel_account_id PK, organization_id, wanted off|link|on|unlink, revision, status, problem, qr_enc, qr_expires_at, creds_enc, wa_id UK per org while on, daily_cap, next_paced_at)`; `WHATSAPP_QR_KEY (channel_account_id + kind + key PK, value_enc)`; `WHATSAPP_QR_SEND (id = message id, conversation_id, contact_id, sent_by_user_id, api_key_id, kind, paced, fingerprint, status queued|sending|sent|failed, error)`; `WHATSAPP_OPT_OUT (organization_id + contact_id PK)`.

**Social report and pauses (ADR 0074, migration 0051):** `SOCIAL_POST_METRICS (target_id PK, account_id, platform, views, reach, engagement, likes, comments, shares, saves, clicks — null when not given, unavailable {metric: reason}, synced_at, tried_at, error)`; `SOCIAL_ACCOUNT_METRICS_DAILY (account_id + day PK, followers, synced_at)`. `social_publishing_holds.retry_at`; `social_post_targets.not_before, failure_kind, fingerprint`; `social_schedules.allow_duplicate, shifted_from`; `social_accounts.sign_in_expires_at, expiry_notified_at, metrics_synced_at, metrics_tried_at, metrics_error`.

## 7. Platform

`AUTOMATION` → `AUTOMATION_VERSION` → `AUTOMATION_RUN`; `BOT_FLOW`; `TASK`; `CALENDAR_EVENT`; `NOTIFICATION`; `KNOWLEDGE_ARTICLE`; `OUTBOX`; `IMPORT_JOB`; `MIGRATION_RECORD_MAP (source, source_type, source_id → entity_type, entity_id)`; `DATA_SUBJECT_REQUEST`; `API_KEY`; `OUTGOING_WEBHOOK`.

## Key indexes (initial)

- `contact_identity (organization_id, channel, bsuid)` unique where not null; same for `wa_id`, `phone_e164`, `psid`, `igsid`, `email`.
- `messages (conversation_id, created_at desc)`; `messages (external_id)` unique per partition + global dedupe table `message_external_ids`.
- `conversations (organization_id, assignee_id, status, last_message_at desc)`; `(team_id, status, sla_due_at)`.
- GIN trigram on `contact.display_name`, `contact_identity.phone_e164`, `contact_identity.username`; FTS `tsvector` on message text.
- `invoice (organization_id, number)` unique; `payment (gateway, gateway_payment_id)` unique.
