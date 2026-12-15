# ADR 0060: Meta decides the Messenger and Instagram reply window

Date: 2026-12-15 · Status: accepted

## Context

The social inbox hid the reply box on Messenger and Instagram chats more than 24 hours after the
customer's last message. The business asked for the same rule as WhatsApp (ADR 0055): the CRM
should not block replies itself, Meta should accept or refuse them, and a refusal should say why.

Meta's Send API (checked 2026-12-15, "Send a message" and the "Human Agent" feature reference):
inside the 24-hour standard messaging window a reply goes with `messaging_type: RESPONSE`; outside
it, `messaging_type: MESSAGE_TAG` with `tag: HUMAN_AGENT` lets a person (not automation) reply
within 7 days of the customer's message. The Human Agent feature needs App Review and business
verification; without it Meta refuses tagged messages.

## Decision

- The reply box stays open on every Messenger and Instagram chat.
- More than 24 hours after the customer's last message (or when they never wrote), the reply is
  sent with the HUMAN_AGENT tag. Replies are typed by staff in the inbox, which is what the tag
  is for; automations never use it.
- Above the reply box a short note says what will happen (`replyNote`: `human_agent`,
  `human_agent_expired` after 7 days, `not_written`), in English and Arabic.
- When Meta refuses, the message is kept as failed with Meta's own error and an explanation of
  the 24-hour and 7-day rules and the Human Agent permission.

## Consequences

- Replies between 24 hours and 7 days work once the Meta app has the Human Agent permission;
  until then Meta refuses them with a clear reason in the chat.
- Comments are unaffected: they have no window.
