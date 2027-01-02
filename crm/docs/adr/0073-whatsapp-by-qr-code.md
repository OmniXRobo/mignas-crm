# ADR 0073: Consultants' WhatsApp linked by QR code, until Meta approves

Date: 2026-12-27 · Status: accepted, interim · Overrides ADR 0034's refusal of unofficial bridges

## Context

Meta's approval of the business profile is pending, so neither the Cloud API nor Embedded Signup
(ADR 0062) can be set up. ADR 0034 ruled out WhatsApp Web bridges because they break WhatsApp's
terms and can get a number banned. The owner knows that and asked for one as an interim channel:
each consultant scans a QR code, chats appear in the inbox with the lead, and connected apps can
use it through the same API. Meta's route stays in place for later.

## Decision

- **Baileys 7.2.4, pinned exactly**, speaks the linked-device protocol without a browser. Its
  message format package is pinned too. An update is a reviewed change, because the library follows
  a protocol WhatsApp does not publish (docs/integrations/whatsapp-qr.md).
- **Off for every business** until its Founder switches it on in Settings > WhatsApp and accepts
  the risk in words. The consent is audited. The warning stays on both screens.
- **A QR number is a channel account** with `link_method = 'qr'` and an owner, next to
  `link_method = 'meta'`. Chats, messages, scopes, search and routing are the same code. Everything
  that talks to Meta selects Meta numbers only.
- **One gateway process**, `node dist/qr-main.js` from the worker image, holds the connections.
  WhatsApp breaks a session that is used twice, so a Redis lease lets one copy work and a second
  one wait. The API never talks to WhatsApp: it writes what is wanted (link, on, unlink) and the
  messages to send into Postgres, and the gateway acts on that and writes back the state.
- **The session is stored encrypted** in Postgres (`whatsapp_qr_sessions`, `whatsapp_qr_keys`)
  with the field keys (ADR 0005), each value bound to its number. The QR code is a login: it is
  encrypted, lives for seconds, is sent with `no-store` and only to the number's owner and the
  Founder. Unlinking logs the device out at WhatsApp and deletes the keys. A leaver's number is
  unlinked by itself.
- **Chats belong to the number's owner**, as on Meta phone-app numbers. A lead of that customer
  without a chat is connected to it when nobody else holds the lead.
- **Limits are enforced by the API and gateway, not by the screen:**
  - 30 messages per number per day (business time zone), 1 to 100, set by the Founder. Everything
    sent from the CRM or API counts, replies too. Messages typed on the phone do not.
  - 30 to 90 random seconds between messages to people who have not written in the last 24 hours,
    and between forwards. Replies go at once.
  - The same words, ignoring case and punctuation, to more than 3 such people in 24 hours are
    refused.
  - A customer who sends STOP (English or Arabic) gets nothing more on any QR number until they
    send START. The opt-out is audited.
  - While WhatsApp restricts a number, only replies go out.
- **At most once.** A message is marked as sending before it is handed over. After a crash in
  between it is marked failed with advice to check the phone, never sent again by itself. A
  message still waiting after 3 hours fails instead of arriving at an odd time.
- **Log.** `whatsapp_qr_sends` is both queue and record: who, through which app, to whom, when,
  and queued, sent, delivered, read or failed. The audit log gets an entry for each send as well.

## Consequences

- WhatsApp can restrict or ban a number at any time, whatever the limits. Consultants should use
  a business number, not a private one. Move to Meta's route as soon as it is approved: unlink the
  QR session, then connect the same number under My WhatsApp.
- All personal chats on a linked number are saved, private ones too. The scan screen says so.
  Groups, status posts and calls are not copied.
- Chats from before linking are copied too (changed 2027-01-02, a setting that is on by default):
  up to 180 days, as on Meta's route (ADR 0034), and files of the last 14 days. They keep their own
  time and are never unread. An old STOP still counts unless START came after it. WhatsApp hands
  older chats over once, right after the scan, and the phone decides how far back: a number linked
  without them has to be unlinked and scanned again.
- Templates, catalogue messages and calls need Meta and are not offered on these chats.
- The limits lower the risk; they are not proof against it. Bulk sending is not offered.
- The gateway cannot be tested against WhatsApp in CI. Tests drive it with a fake phone.
