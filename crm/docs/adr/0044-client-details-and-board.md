# ADR 0044: Client details and the client board

Date: 2026-12-04 · Status: accepted

## Context

A business that brokers the sale of businesses and factories asked for one page showing where
every client stands: rows and columns of cards with the client's name, the business they are
interested in, whether it is a new or an existing business, the business name and the consultant,
each card coloured by status, opening the client's full details. They asked for few, broad
statuses so consultants are not confused.

What a business records about its clients differs from business to business, so the details
cannot be columns in code.

## Decision

- **Client details are configuration.** Managers (`conversation.assign`) keep a list of up to 30
  details per business: a name, a type (text or a fixed list of choices) and whether it shows on
  the card. Values live on the contact as `contacts.fields` (JSON keyed by the detail's id, so a
  rename keeps them). Anyone who can reply in a client's chat fills them in, from the chat's
  contact panel or the board; a choice must be one of its choices. Changes are audited in
  `contact.updated` as `field:<name>` entries. Removing a detail hides it; values stay.
- **Client board** (`/board`, `conversation.read`): one card per client the viewer may see, taken
  from their latest visible chat, so consultants see only their own clients and managers their
  team's, exactly like the chat list. Cards are grouped by status in the business's order,
  tinted and edged in the status colour, and show the details marked for the card, the
  consultant and how long the client has been in that status. Filters: search, consultant, status,
  and hide closed (won or lost). A card opens the full details: phone, consultant, status (can be
  changed), every detail (can be edited) and a button to open the chat. The board shows up to 500
  clients and says so when there are more.
- **Colours.** Two label colours, purple and orange, are added so eight statuses can each have
  their own colour.
- **Profiles.** A business profile (ADR 0043) can create the first details. `business-broker`
  creates Business interested in, New or existing business (New business, Existing business) and
  Business name, and the statuses New, Interested, Meeting scheduled, Proposal sent, Negotiation,
  Contract, Closed and Lost.

## Consequences

- The details are plain business information, not personal identifiers, so they are not field
  encrypted; they follow the contact's visibility and are in the audit log.
- Searching by a detail's value, and reports by detail, can come later if asked for.
