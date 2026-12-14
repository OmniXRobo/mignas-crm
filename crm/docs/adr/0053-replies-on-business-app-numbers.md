# ADR 0053: Replying from the CRM on consultants' WhatsApp Business app numbers

Date: 2026-12-14 · Status: accepted · Amends ADR 0034

## Context

ADR 0034 mirrors each consultant's WhatsApp Business app number into the CRM read-only: the
owner chose "view only" then. On 2026-12-14 the owner asked that consultants can use both numbers
from the CRM (the main API number for leads and their own Business app number) and chose
**Allow replies from the CRM** on the decision card. ADR 0034 already noted that replying could be
added by lifting the read-only checks, with no change to the data model.

## Decision

- **Replies, files, locations, products, forwards and templates** go out on the consultant's number
  through the Cloud API exactly as on any API number (one `send` path). Meta's rules apply as they
  do on any Cloud API message: free text only within 24 hours of the customer's last message,
  otherwise an approved template of that number's WhatsApp Business Account; Cloud API pricing
  applies to messages sent from the CRM. Messages sent from the phone stay free and are mirrored
  as before.
- **New chats** can be started on the number only by its owner (the chat is theirs, as every chat
  on the number is). Other staff are not offered the number.
- **Unchanged from ADR 0034:** every chat on the number belongs to its owner and cannot be
  reassigned by hand; other consultants never see them; managers and admins see and may answer
  them by their usual scope; no calls from the CRM on these numbers; no read receipts sent when a
  chat is opened here; their messages do not count as unread and do not send push notifications
  (the consultant has the phone app for that).
- The chat screen shows a short note above the composer saying replies go out from the
  consultant's number and also show on their phone, with **Continue on <main number>** kept.
- `ConversationDetail.replyBlockedReason` no longer has `business_app`; `businessApp: boolean`
  marks these chats instead.

## Consequences

- Consultants work both numbers from the CRM; what they send from the CRM also appears in the app
  on their phone (Meta's coexistence behaviour).
- Templates for these numbers must be created and approved on the consultant's own WABA.
