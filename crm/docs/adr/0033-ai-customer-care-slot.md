# ADR 0033: Room for an AI customer-care agent

Date: 2026-10-08 · Status: accepted (design only; the agent itself is a later phase)

## Context

The owner (item 23): "Keep space for future AI customer care agent." Nothing is to be built that
pretends to answer clients today (golden rule 1), but the inbox must not need rework when the agent
arrives.

## Decision

The agent will be one more chat holder, not a separate inbox:

- **Switch.** Feature flag `ai.customer_care` (seeded off). While it is off nothing changes. The
  Features screen shows it, so the Founder can see the slot exists.
- **Who holds the chat.** A system user "AI agent" (role level 3, no sign-in, hidden from the
  staff picker like the Founder is) becomes the holder through the existing assignment path
  (`conversation_assignments`, method `ai`), so the chat line reads "Assigned to AI agent" and
  staff see it in the list like any other chat.
- **Where it runs.** In the worker, after an inbound message is filed (the same point that runs
  automatic assignment, ADR 0028): if the flag is on and the chat is held by the AI agent, a job
  `ai.reply` calls the `AIProvider` adapter (Anthropic API key in the server `.env`, never in the
  database or the chat) with the chat's recent messages, the EA catalogue and the client's
  licences, and sends the answer through the normal outbound path, so the 24-hour window,
  templates, audit log and delivery ticks all apply unchanged.
- **Handing over.** The agent hands the chat to a person by assigning it through the per-ad or
  per-number rules when the client asks for a person, sends a payment receipt, or the model is
  unsure; any staff reply also takes the chat from the agent (the existing "replying claims it"
  rule).
- **Limits.** The agent never confirms payments, issues or cancels licences, or changes MT5
  accounts; those stay with staff and the chain check.

## Consequences

- Building the agent later is a worker job, an adapter and a settings section; no schema change
  beyond seeding the system user.
- Until then the flag is the only visible trace, and it says plainly that the agent is not built.
