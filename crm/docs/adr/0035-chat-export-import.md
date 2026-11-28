# ADR 0035: Importing WhatsApp "Export chat" files for older history

Date: 2026-11-28 · Status: accepted

## Context

The owner wants chat history that is not limited to 6 months. The CRM itself never deletes
messages (item 14), but Meta's history import for a linked WhatsApp Business app number
(ADR 0034) only covers the 180 days before linking, and Meta offers no API for anything older.
The only official way to get older chats off a phone is WhatsApp's own **Export chat** (per chat:
a .txt, or a .zip with the .txt and the media files).

## Decision

- **Where.** In any WhatsApp chat's contact panel, people who may reply in that chat (or see a
  phone-app chat) get **Import older messages**: `POST /inbox/conversations/:id/import-export`,
  multipart `file` (.txt or .zip, up to 100 MB; 300 MB unzipped) and optional `businessName`.
- **Reading the file** (`packages/inbox/src/export/whatsapp-export.ts`): iPhone
  (`[d/m/y, h:m:s] Name: text`) and Android (`d/m/y, h:m - Name: text`, US order and 12-hour
  clocks too). Day/month order is worked out from the whole file (day-first when it cannot be
  told, as in the UAE). Continuation lines join the message above; WhatsApp's own notes are
  skipped. Times are the phone's local time, read in the organization's time zone.
- **Whose side.** With two people in the file, the one matching the customer (name, WhatsApp
  profile name or phone digits) is the customer and the other is ours. Otherwise nothing is
  written and the screen asks which name is ours.
- **No duplicates.** Only messages older than the chat's oldest existing message are added, so
  nothing already synced or sent appears twice. Each imported message has a stable id
  (`export:<hash>`) in `message_refs`, so importing the same file again adds nothing.
- **Messages** get `origin = export`, `created_at` = their own time (the chat is ordered by it),
  `outbound` lines are credited to the number's consultant on a phone-app number. Files in the zip
  are virus-scanned and stored like any upload; a photo not in the export shows a placeholder.
- **Dependency.** `fflate` (small, no dependencies) unzips the export in the API.

## Consequences

- History of any age can be brought in, one chat at a time, by the consultant or a manager.
- The export format is not documented by Meta and may change; unknown lines are kept as text
  rather than lost, and the parser has unit tests per known format.
- Group chat exports can be imported into a 1:1 chat only as two-sided text; we do not offer
  group chats in the CRM.
