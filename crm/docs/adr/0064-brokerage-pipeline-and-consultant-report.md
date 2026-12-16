# ADR 0064: Brokerage pipeline, the client's deal and the consultant report

Date: 2026-12-16 · Status: accepted

## Context

The business is a broker between buyers and sellers of businesses. Owners asked for a more
attractive dashboard and client cards that show where each client stands, and a consultant
dashboard and report: leads received, lead statuses, signed clients and sales per consultant.

Until now a client status (ADR 0037) only knew whether it was "closed", there was no deal value,
and only the latest status change was kept, so nobody could say how many clients a consultant
signed this month or what they sold.

## Decision

1. **Stages.** Every client status belongs to one stage: `open` (still working the lead),
   `signed` (agreement signed, deal in progress), `won` (deal closed, counts as a sale) or `lost`.
   `client_statuses.stage` (migration 0043) replaces the closed tick in the status form; `closed`
   stays in step (won and lost) so every existing filter keeps working. The migration reads
   existing lists by name: a closed status named like lost/not interested/cancelled is lost, any
   other closed one won, an open one named like signed/contract/mandate/agreement/due diligence is
   signed. Managers can change any of them. Status names stay the business's own: the stage is
   configuration, not core logic.
2. **Brokerage statuses.** `BROKERAGE_STATUSES` (`@flydesk/shared`) lists New enquiry, Contacted,
   Qualified, Meeting held, Agreement signed, Matching buyer and seller, Offer and negotiation,
   Due diligence, Sale contract, Deal closed, Lost and Not interested. The `business-broker`
   profile seeds the same list for a new business (a test keeps the two equal); an existing
   business adds the missing ones from Manage statuses (`POST /inbox/client-statuses/brokerage`,
   managers only, adds by name, renames and removes nothing, audited `client_status.preset_added`).
3. **The deal.** `contacts.deal_side` (buyer, seller, both), `deal_value_minor`,
   `deal_currency`, `commission_minor`: money as integer minor units plus currency, the business's
   base currency when none is set. Anyone who can reply in the client's chat edits it from the
   contact panel or the client board (`PATCH …/contact` with `deal`); changes are in the
   `contact.updated` audit diff (`deal.*`). Amounts in different currencies are never added up.
4. **Status history.** `client_status_changes` (append-only) records every status change with the
   new stage and the consultant holding the client's chat at the time, who is credited with it.
   Written by the contact update, by lead automation rules that set a status, and when a status is
   deleted. The migration starts the history with one row per client from today's status.
5. **Consultant report** (`GET /inbox/consultant-report`, `/reports`, "My performance" for
   consultants). Periods: this month, last month, this quarter, this year, last 30 days, custom, in
   the viewer's time zone. Per consultant: leads given to them (lead automation intake, repeats
   left out), answered and median minutes to the first reply; clients they hold now per stage and
   per status; clients who first reached signed, won or lost in the period (a client is counted
   once even when moved between two signed statuses); sales and commission of the deals they
   closed whose client is still at a won status; the value of signed deals not closed; lead to
   deal conversion. Scope follows `conversation.read`: own and team → only yourself; department →
   your departments' people; branch → your branch; all → everyone. The hidden Founder never shows
   (ADR 0015). People with nothing in the period are left out of a manager's view. Print or save as
   PDF from the browser; no file export (exports go through maker–checker).
6. **Dashboard and board.** The dashboard opens with sales this month, deals closed, clients signed
   this month, the value of signed deals and clients per stage, then the chat tiles, a status ring,
   the team and the longest-waiting customers. Board cards show the client's initials in the status
   colour, phone, status, stage, buyer or seller, deal value and how long they have been in their
   status; a row above the board totals clients and deal value per stage. `/board?consultant=<id>`
   opens one consultant's clients (from the report).

## Consequences

- Reports are only as good as the status and deal values consultants keep; the dashboard and the
  report make missing values visible ("No deal values yet", "—").
- A client has one deal at a time. Several deals per client, listings of businesses for sale and
  buyer–seller matching would need a Deals module (proposed, not built).
