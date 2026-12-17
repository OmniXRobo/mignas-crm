# ADR 0066: Client board as a wall screen

Date: 2026-12-17 · Status: accepted

## Context

Managers want the client board on a large office screen: one card per client with the client's
name, what business they are interested in, their budget and their status, with a filter for each
status along the top, readable from across the room.

## Decision

- **A full-screen view of the same board**, at `/board/wall`, opened from the client board's
  "Wall screen" button. It reads `GET /inbox/client-board`, so it shows exactly the clients the
  signed-in person may see (`conversation.read`, same scopes and masking). No new API, table or
  permission.
- **Large cards**: name, status (colour and name), the client details chosen for the wall, the
  budget, and the consultant. Text is 1.5 to 2 times the size of the normal board; the grid fills
  the width with cards of at least 24 rem (four across on a 1920 px screen).
- **Business-specific fields stay configuration.** "Business interested in" is a client detail the
  business defines (the `business-broker` profile seeds it); the wall shows the details marked "on
  the card" by default, and each screen can choose others. Nothing in the code names a field.
- **Budget is the client's deal value** (ADR 0064), labelled "Asking price" when the client is a
  seller.
- **Built for an unattended screen**: refreshes every 30 seconds (also in the background), a full
  screen button, and an optional mode that steps through the statuses every 20 seconds. The
  screen's choices (details shown, closed clients, stepping) are kept in that browser's local
  storage, because a wall screen is one device; they hold no client data.

## Consequences

The wall screen needs a signed-in staff session like any other page; a manager signs in once on
the screen's browser. A read-only kiosk link without sign-in was not built, because it would expose
client names and budgets without the permission checks.
