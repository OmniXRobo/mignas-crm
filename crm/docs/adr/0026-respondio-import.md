# ADR 0026: Importing the Respond.io history

- Status: accepted
- Date: 2026-10-07
- Decider: the build thread, on the Founder's request ("Need to migrate all chats from respond.io … Including Chats, Clients and all. We are using +1 (555) 010-0123 number as customer care in respond.io"). Respond.io's next billing date is 18 October 2026; the goal is all staff working in FlyDesk by 13 October.

## Context

Respond.io holds about 1,800 contacts and their WhatsApp history on the customer care number. Once its plan ends, that history cannot be fetched again. The Starter plan may not include Respond.io's Developer API, so the import must work from the built-in Data export CSVs alone, and use the API export when there is one. Respond.io's developer site could not be read from the build sandbox, so its field names were taken from public descriptions and checked against real export samples before the run (docs/integrations/respondio.md).

## Decision

- **A command, not a screen.** `apps/worker/src/import-respondio.ts` runs in the worker image on the server against a raw export folder mounted read-only (RUNBOOK, "Import the Respond.io export"). It reads either the API export (`contacts.jsonl`, `messages/<contactId>.jsonl`, `media.jsonl` + files, `users.json`) or the Data export CSVs (Contacts, Messages; one Messages file per year is fine). CSV columns are found by name.
- **Where it lands.** Every contact with a phone becomes a FlyDesk contact with a WhatsApp identity and a chat on the chosen number, with or without messages, so every client can be found in Chats. If FlyDesk already knows the number (for example from a live WhatsApp message), that contact is used as is. If FlyDesk has no such number yet, it is added as "Customer care" (not connected); the Founder connects it later with Edit number. Respond.io's open or closed state and its assignee (matched to FlyDesk staff by email) carry over.
- **Messages** keep their original time (also used as `created_at`, so old months land in the default partition), direction, delivery state and the staff member who sent them. Content becomes FlyDesk's normal kinds (text, photo, video, audio, document, location, template); anything else stays visible as "unsupported" with the raw Respond.io record stored beside it.
- **Safe to run again.** Each message is recorded in `message_refs` under its WhatsApp id (when known) and under `respondio:<id>`; a run skips any message found under either. Messages FlyDesk received live from WhatsApp are therefore never doubled.
- **Files** are read from the export folder (or, with `--fetch-files`, downloaded from their Respond.io link while the plan lasts), virus-scanned, and saved to private storage like any chat file. A file that cannot be found shows in the chat as not available.
- **Proof.** Every run writes a per-contact CSV report (exported, imported, already there, found in FlyDesk, files) and fails if any exported message for the number is not in FlyDesk afterwards. A dry run counts without changing anything. One audit entry records each run's totals.
- **Not imported:** contacts with no phone number (email-only or Instagram-only), messages on other Respond.io channels when `--channel` is given, and Respond.io's internal comments. They are listed in the report; the raw export stays in the encrypted backups.

## Consequences

- No migration: the import uses the existing chat tables.
- Imported chats have no unread count, and the 24-hour reply window follows the customer's last message, so old chats open on "Send a template".
- Chats without messages sort below the others in the chat list and are found by search.
