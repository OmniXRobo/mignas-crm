# ADR 0034: Consultants' WhatsApp Business app numbers, mirrored read-only

Date: 2026-11-28 · Status: accepted · Read-only replaced by replies from the CRM in ADR 0053 · Unofficial bridges allowed as an interim, opt-in channel in ADR 0073

## Context

The owner shares one main WhatsApp API number among about ten consultants; leads (from Meta,
Instagram and TikTok ads) are split between them in the CRM. Because the Cloud API only allows a
template once 24 hours have passed since the customer last wrote, consultants move conversations
to their own company-owned numbers, which run in the WhatsApp Business app on their phones. Those
chats were invisible to the CRM. The owner wants them mirrored in real time, with history, under
the consultant, visible to admins, while consultants keep chatting on the phone. Asked on the
decision card, the owner chose **view only in the CRM** (no replying from the CRM on those numbers).

Personal WhatsApp and unofficial WhatsApp Web bridges were ruled out: they break WhatsApp's terms
and put the numbers at risk of a ban. Meta's official route is "coexistence": onboarding an
existing WhatsApp Business app number onto the Cloud API through Embedded Signup, while the app
keeps working (docs/integrations/meta-whatsapp-business-app.md).

## Decision

- **A phone-app number is a channel account** with `on_business_app = true` and an `owner_user_id`
  (the consultant). It is linked by the Founder in Settings > WhatsApp with Meta's Embedded Signup
  popup (configuration id stored on `meta_apps.signup_config_id`, not a secret); the business
  token from the code exchange is encrypted like every other token. The number is not registered
  again (Meta says it already is).
- **Right after linking** the API asks Meta once for the phone's contacts
  (`sync_type: smb_app_state_sync`) and its last 180 days of 1:1 chats (`sync_type: history`).
  Meta allows each once, within 24 hours; a refused request can be retried in that time.
- **Webhooks** `smb_message_echoes` (sent from the phone), `history` (past chats, plus media ids
  for the last 14 days), `smb_app_state_sync` (contacts) and `account_update` (disconnects) are
  filed by the worker into the same contacts, chats and messages tables. Messages carry
  `origin = business_app | history`. Customers' messages on that number arrive on the ordinary
  `messages` field and are filed the same way with `origin = business_app`.
- **Ownership.** Every chat on the number belongs to its owner (assignment method
  `business_app`); a chat held by someone else goes back on the next message. Chats on these
  numbers cannot be reassigned by hand; changing the number's owner moves all its chats. The
  owner sees them as their own chats; managers and admins see them by their usual scope.
- **Read-only.** The CRM never sends on these numbers: no replies, templates, new chats, calls or
  read receipts (a read receipt would show blue ticks the consultant did not cause). Their
  messages never count as unread and never send push notifications; the consultant reads them on
  the phone. The chat shows a bar saying replies happen on the phone, with **Continue on <main
  number>**: it opens (or finds) the same customer's chat on the main API number, held by the
  same consultant, where the normal 24-hour rule applies (usually a template first).
- **Security header.** `Cross-Origin-Opener-Policy` moves from `same-origin` to
  `same-origin-allow-popups` so Meta's popup can report back to the page that opened it; other
  headers are unchanged.

## Consequences

- Needs the Meta app to be a Tech Provider (or Solution Partner) with a verified business, and an
  Embedded Signup configuration. Until the configuration id is saved the section shows "Not
  configured".
- What Meta does not copy is not in the CRM: group chats, calls, and photos and files older than
  14 days at linking (shown as a placeholder). The consultant must open the app at least every
  ~14 days or Meta disconnects the number; the settings screen then shows it in red.
- Replying from the CRM on these numbers can be added later (Cloud API pricing and the 24-hour
  rule would apply) by lifting the read-only checks; nothing in the data model needs to change.
