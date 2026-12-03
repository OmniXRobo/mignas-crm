# ADR 0037: Client statuses, the business's own list

Date: 2026-12-03 · Status: accepted

## Context

Mignas LLC wants to see where each client stands (for example New, Interested, Follow-up,
Documents pending, Won, Lost) and filter chats and the dashboard by it. Every business names
these steps differently, so the list cannot be fixed in code.

## Decision

- `client_statuses` holds each business's ordered list (name, colour from the label palette,
  position, and `closed` for end steps such as Won or Lost). Managers and above
  (`conversation.assign`) add, rename, recolour, reorder and delete them; every change is audited.
- The status belongs to the **client** (`contacts.status_id`, with `status_changed_at`), not to a
  chat, so a client with chats on two numbers has one status. Anyone who can reply in one of the
  client's chats sets it from the contact panel (`PATCH /inbox/conversations/:id/contact`), audited
  as `contact.updated`.
- The chat list and the Clients page filter by status (`statusId`, or `none`); each status shows
  how many clients in it the viewer can see.
- Deleting a status soft-deletes it and leaves its clients with no status.
- Nothing is seeded: a business without statuses sees no status controls except the managers'
  "Edit statuses" link.

## Consequences

- Statuses are a core feature, not a module (ADR 0036): any business can use them or leave the
  list empty.
- The dashboard counts "in progress" as clients whose status is not `closed`.
