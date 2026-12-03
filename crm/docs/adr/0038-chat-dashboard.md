# ADR 0038: Chat dashboard on the home page

Date: 2026-12-03 · Status: accepted

## Context

Owners want one screen showing how the chats stand: how many are open, unassigned, unread or
waiting for a reply, how clients spread over the statuses (ADR 0037), what each consultant holds,
and who has waited longest.

## Decision

- `GET /inbox/dashboard?tz=` returns counts over exactly the chats the viewer may read
  (`InboxService.where`), so a consultant sees their own and their queue, a manager their
  department, Owners everything. No separate permission.
- "Today" and "this week" (weeks start Monday) are worked out in the viewer's time zone.
- Totals: open, unassigned, unread, waiting for reply (customer wrote last) and how many of those
  waited over an hour, new chats today and this week, clients in progress (status not finished),
  status changes this week. Per status: clients; per consultant: open, unread, waiting, oldest
  wait. The eight longest-waiting chats link straight to the chat.
- The hidden Founder (ADR 0015) shows as "Management" and never by name.
- The home page shows the dashboard to anyone who can read chats; it refreshes every minute.

## Consequences

- All counts are live queries on indexed columns; at today's sizes (thousands of chats) they
  stay well under the 300 ms budget. A summary table can be added if volumes grow a lot.
