# ADR 0072: API keys for connected apps

Date: 2026-12-26 · Status: accepted

## Context

A business wants an outside AI assistant to read and update leads, read WhatsApp chats and send
WhatsApp messages. The REST API only knew browser sessions (cookies, an origin check and an
authenticator code), so no other program could use it. `api_key.manage` was already in the
permission catalogue, held by the Founder only, with nothing behind it.

## Decision

- **A key acts as one member of staff.** Everything goes through the same services, record scope
  and audit log as that person's own work. There is no second permission system: access is widened
  or narrowed by giving that person another role. A staff account made only for the app keeps its
  messages easy to tell apart. The Founder can never be chosen (ADR 0015).
- **A key is also limited by its access**: `leads:read`, `leads:write`, `chats:read`,
  `messages:send`. A request holds the person's grants cut down to the key's access.
- **Its own routes, `/api/v1/external/*`.** A key opens nothing else, and these routes ignore
  cookies, which is why they are exempt from the browser-origin (CSRF) check. The controller is
  thin and reuses the inbox, template and lead register services.
- **The key is a secret like a password.** 256 random bits, prefix `crmk_`, shown once, stored as
  SHA-256 only. Making and revoking are audited; every audited change made with a key carries its
  `apiKeyId`. Revoking, or suspending the person, stops it at once.
- **Sending is limited** to 30 messages or new chats a minute per address, inside the API's
  overall limit of 300 requests. `clientId` is required so a retry never sends twice.
- **No key, no access.** Nothing is switched on for a business until its Founder makes a key.

## Consequences

- Meta's rules still apply: more than 24 hours after the customer last wrote, only an approved
  template is delivered (ADR 0055).
- Like a reply by hand, a message to a chat nobody holds assigns it to the acting person.
- Not covered: webhooks to other programs, social media posts, files, templates with a photo,
  video or PDF header. Another program asks for new leads and chats itself.
- Customer details leave the CRM when a key is used. The business decides whom it trusts, and its
  privacy notice has to cover that service.
