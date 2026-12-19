# ADR 0067: Lead register import, export and template

Date: 2026-12-19 · Status: accepted

## Context

Managers keep leads in a spreadsheet register (one per consultant) with nine columns: Date, Name,
Mobile Number, Email, Current Business, Relevant Experience, Budget (AED), Investment Interest and
Status. They want to upload such a file, give every lead in it to one chosen consultant, see a
preview with duplicates and errors before anything is saved, export the same layout with the
latest data, and download a blank template. Consultants then work the leads in My Leads like any
other lead.

## Decision

- **Leads stay `lead_intakes` + `contacts`.** An imported row becomes a contact (with a WhatsApp
  identity and chat when the number is valid and a WhatsApp number is connected), a lead intake
  with `source = 'import'`, the file's own date in `lead_date` (separate from `received_at`, the
  import time) and `import_id`. Current business, relevant experience and investment interest are
  client details (ADR 0037 client fields), budget is the client's deal value in AED (ADR 0064), the
  status is a client status. Existing equivalents are reused by name ("Business interested in" is
  used for investment interest; "New enquiry" for New, "Offer and negotiation" for Negotiating,
  "Deal closed" for Closed Won). Missing ones are added on the first import as ordinary, renamable
  presets, so nothing business-specific is hard-coded beyond the default names.
- **Migration 0045 (expand only)**: `contacts.email_enc` / `email_hash` (AES-256-GCM, sha256 for
  matching), `lead_intakes.lead_date` / `import_id`, the `lead_imports` table (file name, hash,
  uploader, consultant, counts, encrypted rows and encrypted failed rows), and the permissions
  `lead.import` and `lead.export` for the system roles. No existing row is changed.
- **Five steps**: upload (XLSX, XLS or CSV, up to 10 MB and 5,000 rows; empty rows ignored) →
  consultant (active staff who can hold chats, within the uploader's `lead.import` scope, never the
  Founder) → columns matched automatically by heading, changeable → preview (statuses not in the
  CRM must be mapped; invalid rows listed with reasons; duplicates with the holder's name and a
  choice: skip, update the existing lead, or add a separate investment opportunity) → confirm. The
  summary gives total, imported, updated, separate, duplicates, skipped, failed and the consultant;
  failed rows download as a spreadsheet with a Reason column.
- **The chosen consultant wins over automatic routing**: imported leads are assigned directly
  (assignment method `import`) and the escalation sweep ignores `source = 'import'`. A duplicate is
  never moved to another consultant; "update" overwrites only the values the file has, and the
  status only when "Replace status" is ticked. Notes and history are never touched.
- **Same file twice**: the file hash is remembered ("imported before" warning) and every number and
  email already in the CRM is a duplicate, so a repeat upload adds nothing by default. A draft can
  be committed once (`draft → running → done`).
- **Phones** are kept as typed (text, leading zeros and `+`); a normalized key (digits, the
  business's country code for local numbers, taken from its WhatsApp number) is used for matching
  and for the WhatsApp identity.
- **Our own spreadsheet reader and writer** on `fflate` (already a dependency): the npm SheetJS
  release has open high-severity advisories. The template and exports set the mobile column to
  text and the Status column to a dropdown of the CRM's statuses.
- **Scopes**: `lead.import` (Owner, Admin, Sales manager: all; department manager and team leader:
  their department), `lead.export` (the same, plus staff for their own leads), `lead.read` /
  `conversation.read` for the list. My Leads uses the own scope for every staff role. All checks are
  on the API; the web hides what the API would refuse. Imports, exports, failed-file downloads,
  edits and manual leads are audited.

## Consequences

- One list for imported, Meta form and manual leads, with filters by consultant, status, dates,
  name, mobile, current business, investment interest, budget and follow-up date.
- Leads that have no WhatsApp chat (no number connected yet, or an email only) still show on the
  client board and wall screen (`GET /lead-register/board-cards`, cards without a chat open the
  lead) and under the Clients page's chats ("Leads without a WhatsApp chat yet",
  `?chat=none`), in the same scopes. Once a WhatsApp number is connected, a background job
  (start-up and every ten minutes) opens the chat of each imported or hand-typed lead with a
  mobile on that number, held by the lead's consultant; email-only leads stay chat-less.
- Meetings and notes stay in the client's chat and follow-ups (ADR 0062); the lead shows the next
  follow-up and links to the chat.
