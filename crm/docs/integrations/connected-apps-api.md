# Connected apps API

REST API for a program outside the CRM, such as an AI assistant (ADR 0072). JSON in and out, UTF-8,
times in ISO 8601 UTC.

## Address and sign-in

- Base address: `https://<staff host>/api/v1/external`. Settings > Connected apps shows the exact one.
- Send the key with every request, in either header:
  - `Authorization: Bearer <key>`
  - `X-API-Key: <key>`
- The Founder makes the key in Settings > Connected apps. It starts with `crmk_`, is shown once,
  works as one member of staff and can be revoked at any time.
- Call it from a server. Browsers on other sites are not allowed (no CORS).

`GET /me` tests the connection: `{ "name", "actsAs", "access": ["leads:read", …] }`.

## Leads

| Request              | Access        | What it does                                        |
| -------------------- | ------------- | --------------------------------------------------- |
| `GET /leads`         | `leads:read`  | 50 a page, newest first: `{ rows, more }`           |
| `GET /leads/{id}`    | `leads:read`  | One lead                                            |
| `GET /leads/options` | `leads:read`  | `{ consultants, statuses }` with the ids used below |
| `POST /leads`        | `leads:write` | Adds a lead                                         |
| `PATCH /leads/{id}`  | `leads:write` | Changes only the fields sent                        |

`consultants` is empty unless the key has `leads:write` and its person may hand out leads.

Filters for `GET /leads`: `page`, `filter` (`open`, `waiting`, `answered`, `all`), `consultantId`,
`statusId` (an id or `none`), `from` and `to` (`yyyy-mm-dd`), `name`, `mobile`, `business`,
`interest`, `budgetMin`, `budgetMax`, `source`.

Fields for `POST /leads`: `name` (required), `mobile` with its country code or `email` (at least
one), `leadDate`, `currentBusiness`, `experience`, `interest`, `budget` (AED), `statusId`,
`consultantId` (the key's own person when left out). A customer already in the CRM gives `409`.

Fields for `PATCH /leads/{id}`: `name`, `email`, `leadDate`, `currentBusiness`, `experience`,
`interest`, `budget`, `statusId`. The mobile number and the consultant cannot be changed here.

A lead has `id`, `source`, `contactId`, `conversationId` (its chat, or null), `name`, `mobile`,
`email`, `leadDate`, `receivedAt`, `firstResponseAt`, `currentBusiness`, `experience`, `interest`,
`budget`, `status`, `consultant`, `nextFollowUpAt`, `openFollowUps`, `campaignName`, `repeat`.

## Chats

| Request                    | Access       | What it does                                                          |
| -------------------------- | ------------ | --------------------------------------------------------------------- |
| `GET /chats`               | `chats:read` | 50 a page, latest message first: `{ rows, nextCursor }`               |
| `GET /chats/{id}`          | `chats:read` | One chat, with `windowOpen` and `windowClosesAt` (the 24-hour window) |
| `GET /chats/{id}/messages` | `chats:read` | 50 a page, oldest first in the page: `{ messages, nextBefore }`       |

Filters for `GET /chats`: `cursor` (the last `nextCursor`), `search` (name or number), `filter`
(`unread`, or `waiting` for chats where the customer wrote last), `status`, `view`, `statusId`,
`assigneeId`. For older messages pass `before` with the last `nextBefore`.

Reading a chat here does not mark it read, so the customer sees no blue ticks. Photos, voice notes
and documents are listed with a message but cannot be downloaded here.

## Sending WhatsApp messages

| Request                     | Access          | What it does                                                   |
| --------------------------- | --------------- | -------------------------------------------------------------- |
| `GET /channels`             | `messages:send` | The WhatsApp numbers it can write from                         |
| `POST /chats`               | `messages:send` | Opens or finds the chat with a number; sends nothing           |
| `POST /chats/{id}/messages` | `messages:send` | Sends a text                                                   |
| `GET /chats/{id}/templates` | `messages:send` | The templates of the chat's number; send those with `sendable` |
| `POST /chats/{id}/template` | `messages:send` | Sends an approved template                                     |

- `POST /chats`: `{ "phone": "+971501234567", "name": "…", "channelId": "…" }`. `name` and
  `channelId` are optional; the main number is used by itself. Answers `{ conversationId, created }`.
- `POST /chats/{id}/messages`: `{ "clientId": "<new UUID>", "body": "…" }`, up to 4,096 characters,
  and optionally `replyToMessageId`.
- `POST /chats/{id}/template`: `{ "clientId": "<new UUID>", "templateId": "…", "body": { "first_name": "Ali" } }`,
  with `header` and `buttons` when the template has variables there. Templates with a photo, video
  or PDF are sent from the CRM only.
- **`clientId`** is a UUID made by the caller. Repeat the same one when retrying: the message is
  never sent twice.
- **Check `status` in the answer.** `201` means the CRM took the message; `status` is `sent`, or
  `failed` with the reason in `error`. Delivered and read show later in the chat's messages.
- **24-hour rule (Meta).** A text is only delivered within 24 hours of the customer's last message.
  After that, or for someone who never wrote, send an approved template.
- A message to a chat nobody holds assigns the chat to the key's person, as a reply by hand does.

## Limits and errors

300 requests a minute per address, and 30 a minute for each sending request. Over that: `429`.

Errors are RFC 9457 problem details: `{ type, title, status, detail, errors, requestId }`. `400` a
field is wrong, `401` the key is missing, wrong or revoked, `403` the key does not have this access,
`404` not found or not visible to the key's person, `409` conflict, `503` WhatsApp is not connected.

## Not available

- **Webhooks out.** The CRM does not call other programs. Ask `GET /leads` and
  `GET /chats?filter=waiting` for what is new; once a minute is plenty.
- **Social media posts**: creating and scheduling them is done in the CRM.
- Deleting, exporting, moving a chat to someone else, calls, email and appointments.
