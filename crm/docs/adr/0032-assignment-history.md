# ADR 0032: Who assigned a chat, and when

Date: 2026-10-08 · Status: accepted

## Context

The owner (items 11 and 12): "If Admins/Owners/Founder want to reassign a particular client to
another staff, old staff can't able to view that client no more. But that new staff can view
client's old chat too. If anyone reassign/Assign a client to another staff, mention who assign them
at which time and date. If founder assign means just mention as 'System Assign'."

Access already followed the holder: staff see only chats they hold (ADR 0016), and a chat is one
thread per customer per number, so a new holder reads its whole history and the previous holder
loses it at once.

## Decision

- `conversation_assignments` records every change of holder: from, to, by (null when automatic)
  and how (manual, claim, bulk, reply, new chat, call, automatic per number or per ad, import).
  It is written in the same transaction as the change, at every place a chat changes hands.
- `GET /inbox/conversations/:id/assignments` returns the history for anyone who can open the chat.
  Names go through the Founder filter (ADR 0015): an assignment by a Founder, or an automatic one,
  reads "System Assign"; a chat handed to a Founder reads "Management".
- The chat shows each change as a centred line among the messages, with date and time.

## Consequences

- Chats assigned before this release have no lines; the audit log still holds their history.
- The CRM_2 import fills the history from CRM_2's `assignments` table.
