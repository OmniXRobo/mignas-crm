# ADR 0039: Files page with internal and external sharing

Date: 2026-12-03 · Status: accepted

## Context

Teams keep brochures, price lists, checklists, photos and voice notes they send to clients again
and again. They want one place to organise them in folders, like a computer, and two ways to send
a file: from the CRM's own WhatsApp number ("Share inside"), or from the consultant's own WhatsApp
Business app on their phone ("Share outside").

## Decision

- Two tables, `library_folders` (nested through `parent_id`) and `library_files`. Both are soft
  deleted; a deleted file's bytes stay in object storage so chats that already carry it still play.
- Files go to MinIO under `library/<org>/<id>`, up to 100 MB each, virus-scanned the same way as
  chat attachments (a failed or unavailable scan refuses the upload).
- Who may do what reuses the chat permissions, so no new roles are needed: anyone who can read
  chats sees the Files page; anyone who can reply uploads, makes folders and shares; managers
  (`conversation.assign`) can change or delete anything, others only what they made.
- A folder can be "managers only". It hides that folder, everything inside it and everything below
  it from staff who are not managers, in listings, search, downloads and sending.
- "Share inside" sends the stored file into up to five chats through the normal send path, so the
  24-hour window, WhatsApp's file rules, the outbound queue and the audit log all apply. The file
  is reused from storage, not uploaded again.
- "Share outside" downloads the file into the browser and opens the phone's share sheet (Web Share
  API), where the consultant picks WhatsApp Business. The CRM cannot send through a phone app
  itself (Meta offers no API for that). Where the browser cannot share files, the file downloads
  instead.
- Every upload, change, delete and send is audited (`library.*`).

## Consequences

- Files sent from the phone app are not recorded by the CRM unless that number is linked through
  coexistence (ADR 0034), in which case the message is mirrored into the chat like any other.
- Folders have no per-person sharing beyond "managers only"; that can be added later if needed.
