# ADR 0021: Starting chats from a phone number, and chat labels

- Status: accepted
- Date: 2026-10-06
- Decider: the build thread

## Context

Staff could only answer customers who wrote first. They also had no way to sort chats beyond Mine / Unassigned / All, which WhatsApp Business solves with labels.

## Decision

- **New chat.** `POST /api/v1/inbox/conversations` takes a connected number, a phone number in international form (`+` or `00` and the country code; spaces and dashes are ignored) and an optional name. It finds the person by WhatsApp ID the same way the webhook filing does, under the same per-number lock, so a reply arriving at that moment never creates a second contact. A brand-new chat is assigned to whoever started it. If a colleague already holds the chat, the answer is "A colleague is already looking after this customer." The name is used only for a person new to FlyDesk. WhatsApp allows only a template until the customer writes, and the chat says so.
- **Labels** are one shared list per organization (`labels`, `conversation_labels`; migration 0012). Managers, Owners and the Founder (`conversation.assign`) add, rename, recolour and delete them; anyone who can reply in a chat sets its labels. Names are unique ignoring capitals. Deleting a label takes it off every chat and keeps the row for the audit trail. The chat list filters by one label, and each label shows how many open chats the viewer can see with it.
- **Colours** are six fixed names (green, blue, amber, red, teal, gray) shown as a dot next to the label's text, so the text keeps the theme's contrast in light and dark mode.

- **Contact details from the chat** (added 2026-10-06). Anyone who can reply in a chat may fix the person's name, kind of contact (lead, client, traveller, company, supplier) and preferred language (`PATCH /api/v1/inbox/conversations/:id/contact`, audited as `contact.updated` with the change). The WhatsApp profile name never overwrites a name staff set.
- **"Someone is replying"** (added 2026-10-06). While a colleague types in a chat, the chat's header shows "Sara is replying…" to others who have it open, so two people don't answer the same customer. The composer pings at most every 4 seconds; the mark lasts 6 seconds and is kept in Redis (`flydesk:typing:<chat>`), or in the API's memory without Redis. A new live topic `typing` refreshes only this line, not the chat lists. The Founder shows as "Management".

## Consequences

- Every change is audited (`conversation.started`, `label.created`, `label.updated`, `label.deleted`, `conversation.labels_changed`).
- No new settings or secrets.
