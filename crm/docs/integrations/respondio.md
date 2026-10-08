# Respond.io (one-time import)

Read: 2026-10-07. Used only to copy the history out of Respond.io before its plan ends (ADR 0026). FlyDesk never calls Respond.io at run time.

## Sources and what was verified

- developers.respond.io (API v2, Stoplight) could not be loaded from the build sandbox (blocked by the network policy). Page titles confirm the endpoints used by the export: **List contacts** `POST /v2/contact/list` and **List Messages** `GET /v2/contact/{identifier}/message/list` ("List all messages of a specific contact"), both with cursor pagination.
- A public connector description (learn.integray.app, "Respond.io Get Message") confirms the message fields `messageId`, `channelMessageId`, `contactId`, `channelId`, `traffic` (received or sent), the message body and delivery `status` list.
- respond.io/help, "Data export": exports cover Contacts, Conversations, Messages and Failed Messages, at most 365 days per file. The help page does not list the columns.
- **Not verified:** the exact names inside the message body (`type`, `text`, `attachment.{type,url,mimeType,fileName}`, `location`, template fields), the sender object, timestamp units, and the CSV column names. The importer reads these defensively (`packages/inbox/src/respondio/map.ts`, `csv.ts`) and must be checked against real samples with a dry run before the real run.

## Fields the importer reads

| Respond.io                                                      | FlyDesk                                                        |
| --------------------------------------------------------------- | -------------------------------------------------------------- |
| contact `id`                                                    | report key; skips duplicates within one run                    |
| `firstName` + `lastName` (or `name`)                            | contact name (new contacts only)                               |
| `phone`                                                         | WhatsApp identity (`wa_id` = digits)                           |
| `language`                                                      | preferred language                                             |
| `status` (`open`)                                               | chat open, else resolved                                       |
| `assignee.email`                                                | chat assignee, matched to a FlyDesk user by email              |
| message `messageId`, `channelMessageId`                         | `message_refs` keys `respondio:<id>` and the wamid             |
| `traffic` incoming / outgoing                                   | direction                                                      |
| `status[]` values and timestamps (seconds or milliseconds)      | time, sent / delivered / read times, final state, failure text |
| `sender.userId` (via `users.json` emails)                       | sent by                                                        |
| `message.type` text / attachment / location / whatsapp_template | content kind                                                   |

CSV columns are matched by name ignoring case and punctuation: Contact ID, First Name, Last Name, Phone (Number), Email, Language, Status, Assignee; Date & Time, Sender ID, Sender Type, Contact ID, Message ID, Content Type, Content, Channel ID, Status. A Content cell holding a link on a non-text row is treated as a file; one holding JSON is read as the API message body.

## Verified from the real export (2026-10-07)

The Data export as delivered (headers only):

- contacts.csv: ContactID, FirstName, LastName, PhoneNumber, Email, Country, Language, Tags, Status, Lifecycle, Assignee, Collaborators, LastInteractionTime, DateTimeCreated, Channels. Assignee is the staff member's Respond.io email. It becomes a FlyDesk user through the `--assignees` file (respondio,flydesk: Respond.io email or user id, then FlyDesk email or staff ID), else by the same email; a plain name still matches exactly one active user with that display name. PhoneNumber is digits with the country code and no "+".
- messages.csv: Date & Time, Sender ID, Sender Type (user, contact), Contact ID, Message ID, Content Type (text, attachment, whatsapp_template, unsupported, sticker, location, post), Message Type, Content, Channel ID, Type, Sub Type. Content is the API's JSON message body. Sender ID is the Respond.io user id on staff messages and the Contact ID on customer messages. whatsapp_template bodies carry a numeric templateId and components with only `text`; those texts are joined into the template's body.
- Times are written as "2026-09-05 14:38" with no offset; the importer reads them in the zone given by `--csv-timezone`.
- conversations.csv (42 rows): Assignee, First Assignee and Closed By are Respond.io user ids. Pairing each chat's Assignee id with the contact's Assignee email in contacts.csv tells the importer which email each user id belongs to, so staff replies are credited. A user id that held none of those chats takes the email holding the contacts it replies to, when at least 60% (and 10) of its replies go to that one person's contacts. A "Closing Note Summary" is added to the chat as a system message "Closing note: …" at the closed time (any column with "closed" in its name holding a time), else at the last message; ref key `respondio-note:<Conversation ID>`.
- Files: `<messageId>-<n>.<ext>` with index.csv (message_id, contact_id, url, file, bytes, sha256, error); rows with an error are treated as missing files.
