# ADR 0055: Meta enforces the 24-hour window, not the CRM

Date: 2026-12-15 · Status: accepted

## Context

WhatsApp lets a business send free-form messages only within 24 hours of the customer's last
message; after that only an approved (paid) template. The CRM refused such messages itself
(409, and the composer was replaced by "Send a template"). On 2026-12-15 the owner asked that the
CRM stop blocking: "this 24 block is from meta you should not block".

## Decision

- `send` no longer checks the window. Every message goes to Meta, which accepts or refuses it.
- A refusal is shown on the message as "not delivered". Meta's code 131047 (outside the window)
  reads: "More than 24 hours since the customer last wrote, so WhatsApp refused it. Send a template
  instead." Refusals reported later in a status webhook are shown the same way.
- `ConversationDetail.replyBlockedReason` loses `window_closed`; `windowOpen: boolean` is added.
  When it is false the composer stays usable and shows a note with **Send a template**.
- Appointment reminders keep choosing a template outside the window (ADR 0045): that is about
  choosing what to send automatically, not blocking staff.

## Consequences

- Messages Meta refuses appear as failed in the chat instead of never being sent.
- Meta decides; if its rules change, the CRM follows without a release.
