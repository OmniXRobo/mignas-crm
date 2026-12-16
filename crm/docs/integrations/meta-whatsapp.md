# Meta WhatsApp Cloud API

Read on 2026-09-26 from developers.facebook.com. Anything marked **unverified** is still an assumption and must be checked against a live payload before we rely on it.

Sources:

- [Graph API versions](https://developers.facebook.com/docs/graph-api/changelog/versions)
- [Webhooks overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview/)
- [Webhook getting started](https://developers.facebook.com/docs/graph-api/webhooks/getting-started) (verification and signature)
- [messages webhook reference](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages), with the [text](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/text), [image](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/image) and [status](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/status) pages
- [Business-scoped user IDs](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids/)
- [Media](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media)
- [Send messages](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages)
- [Subscribed apps](https://developers.facebook.com/documentation/business-messaging/whatsapp/reference/whatsapp-business-account/subscribed-apps-api/) and [phone number](https://developers.facebook.com/documentation/business-messaging/whatsapp/reference/whatsapp-business-phone-number/whatsapp-business-account-phone-number-api/) references (read 2026-09-26)
- [Templates overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview)

## Version

Pinned to **v25.0** (released 2026-02-18, supported until 2028-07-29). v26.0 (2026-07-29) exists, but its expiry was still TBD. The version is set in config as `META_GRAPH_VERSION`, so moving to v26.0 later only takes a config change and a test run.

## Auth

- A System User access token, stored encrypted and sent as `Authorization: Bearer`.
- Webhook signatures use the App Secret.

## Webhooks

- **Verification (GET):**
  - Meta sends `hub.mode=subscribe`, `hub.verify_token` and `hub.challenge`.
  - If the token matches ours, we reply with the `hub.challenge` value.
- **Signature (POST):**
  - Meta sends the header `X-Hub-Signature-256: sha256=<hex>`.
  - That value is the HMAC-SHA256 of the **raw request body**, keyed with the App Secret.
  - We compare it in constant time against the raw bytes, never against re-serialised JSON.
- **Live mode:** the docs say "Make sure your app is in Live mode; some webhooks will not be sent if your app is in Dev mode." Apps on the "Connect with customers through WhatsApp" use case subscribe fields under Use cases > Customize > Configuration; others under WhatsApp > Configuration.
- **Delivery:**
  - Any response other than 200 makes Meta retry with decreasing frequency for up to **7 days**.
  - Retries can create **duplicates**, and nothing guarantees order.
  - Payloads can be up to **3 MB**.
  - mTLS is supported; that decision can come later.
- **Envelope:** `object: "whatsapp_business_account"`, then `entry[].id` (the WABA id), then `changes[].field` (`"messages"`), then `value` containing:
  - `messaging_product`
  - `metadata.display_phone_number` and `metadata.phone_number_id`
  - `contacts[]`, `messages[]`, `statuses[]` and `errors[]`
- **Contacts:**
  - `profile.name`
  - `wa_id`, which can be absent (see BSUID below)
  - `user_id` (the BSUID, always present since April 2026)
  - `username` (only when the user has adopted one)
  - `parent_user_id` (only when parent BSUIDs are enabled)
  - `identity_key_hash`
- **Messages:**
  - `from`, which can be absent
  - `from_user_id` (the BSUID) and `from_parent_user_id`
  - `id` (the wamid), `timestamp` (Unix seconds as a string) and `type`
  - One object per type: `text.body`; `image`, `video`, `audio`, `document` and `sticker` with `id`, `mime_type`, `sha256`, `caption`, `url`; plus `location`, `contacts`, `interactive`, `button` and `reaction`
  - `context` (`from`, `id`, `referred_product`)
  - `referral` for click-to-WhatsApp ads (`source_url`, `source_id`, `source_type`, `body`, `headline`, `media_type`, `image_url`, `video_url`, `thumbnail_url`, `ctwa_clid`, `welcome_message.text`)
  - Per-type fields, checked on the type pages (2026-09-26):
    - `audio`: `id`, `mime_type`, `sha256`, `url`, `voice` (true for a voice note).
    - `document`: `caption`, `filename`, `mime_type`, `sha256`, `id`, `url`.
    - `location`: `latitude`, `longitude`, `name`, `address`, `url`.
    - `reaction`: `message_id`, `emoji`. A missing `emoji` means the reaction was removed.
    - `interactive`: `type` is `button_reply` (`id`, `title`) or `list_reply` (`id`, `title`, `description`).
    - `button`: `payload`, `text` (a quick-reply button tapped on a template).
    - `contacts[]`: `name.formatted_name`, `first_name` and more; `phones[]` (`phone`, `wa_id`, `type`); `emails[]`; `org`; `urls[]`; `addresses[]`; `birthday`.
    - `system`: `body`, `wa_id`, `type` (`user_changed_number` is the only documented type).
    - `unsupported`: `unsupported.type`, plus `errors[]` (`code`, `title`, `message`, `error_data.details`). Code 131051 means an unsupported type; 131060 means the message is unavailable.
    - `video` and `sticker`: assumed to match the image fields; this is **unverified**.
  - We keep every raw message object as well as the fields we parse.
- **Statuses:**
  - `id` (the wamid) and `status`, which is one of `sent`, `delivered`, `read`, `failed` or `played`
  - `timestamp`, `recipient_id` (can be absent), `recipient_user_id` (the BSUID) and `recipient_parent_user_id`
  - `conversation` and `pricing` (only on sent, delivered and read)
  - `errors[]` (only on failed) and `biz_opaque_callback_data`
  - Failed statuses carry no `contacts` array.

## Identity (BSUID)

- **Format:** an ISO 3166 alpha-2 country code, a dot, then up to 128 alphanumerics, for example `US.13491208655302741918`. A parent BSUID has `ENT` inside it, for example `US.ENT.11815799212886844830`.
- **Phone availability:** the phone (`wa_id`/`from`) appears only if one of these is true, checked per business number:
  - we messaged that phone in the last 30 days
  - we received a message from it in the last 30 days
  - the user is in our contact book
- **Change of number:** it arrives as a `system` message with the new BSUID and optionally a new phone.
- **Rule for us:** match contacts on BSUID first, then phone. Never key a contact only on phone.

## Sending

- **Request:** `POST /v25.0/{phone_number_id}/messages` with:
  - `messaging_product: "whatsapp"`
  - `recipient_type: "individual"`
  - either `to` (a phone) or `recipient` (a BSUID); if both are sent, the phone wins
  - `type` and the type's object, for example `text: { body, preview_url }`
  - `context.message_id` to send a reply
- **Response:**
  - `contacts[].input`, plus `wa_id` or `user_id`
  - `messages[].id` (the wamid)
- **Mark as read:** `POST /{phone_number_id}/messages` with `{ messaging_product, status: "read", message_id }`. FlyDesk sends it for the latest customer message when a staff member opens a chat with unread messages.
- **24-hour window:** outside 24 hours from the user's last message, only approved templates can be sent.
- **Templates** (read again 2026-10-05: [overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview), [components](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components.md), [Template API](https://developers.facebook.com/documentation/business-messaging/whatsapp/reference/whatsapp-business-account/message-template-api), [media headers](https://developers.facebook.com/documentation/business-messaging/whatsapp/direct-send/media-headers.md), [coupon templates](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/marketing-templates/coupon-templates.md), [status webhook](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/message_template_status_update)):
  - **List:** `GET /{waba_id}/message_templates` with `fields`, `limit`, `after`/`before`. Each item has `id`, `name`, `language`, `status`, `category`, `parameter_format`, `components`, `sub_category`, `quality_score`, `rejected_reason`. Paging: `paging.cursors.after` and `paging.next` (absent on the last page).
  - Categories are MARKETING, UTILITY and AUTHENTICATION. Statuses include APPROVED, PENDING, IN_REVIEW, REJECTED, PAUSED and DISABLED ("and others").
  - **Variables:** `parameter_format` named (`{{first_name}}`, sent with `parameter_name`) or positional (`{{1}}`, sent in order).
  - **Components:** HEADER (format TEXT up to 60 characters, IMAGE, VIDEO, DOCUMENT, LOCATION), BODY (up to 1024), FOOTER (up to 60), BUTTONS (QUICK_REPLY, URL with one variable, PHONE_NUMBER, COPY_CODE, OTP, FLOW, MPM, CATALOG; up to 10 buttons, at most 2 URL, 1 copy code, 1 phone number).
  - **Send:** `type: "template"`, `template: { name, language: { code }, components }` with:
    - header text: `{ type: "header", parameters: [{ type: "text", text }] }`
    - header media: `{ type: "image" | "video" | "document", image|video|document: { id or link, filename (documents) } }`
    - header location: `{ type: "location", location: { latitude, longitude, name, address } }` (the example shows the numbers as strings)
    - body: `{ type: "body", parameters: [{ type: "text", parameter_name?, text }] }`
    - URL button: `{ type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text }] }`
    - copy code: `{ type: "button", sub_type: "copy_code", index: <n>, parameters: [{ type: "coupon_code", coupon_code }] }`
    - Quick-reply buttons need no parameters.
  - **Status webhook** field `message_template_status_update` (`entry.id` is the WABA): `event` (APPROVED, REJECTED…), `message_template_id` (a number), `message_template_name`, `message_template_language`, `reason` ("NONE" when there is none), `message_template_category`, and optionally `rejection_info { reason, recommendation }`, `disable_info`, `other_info`. The field must be ticked in the Meta app's webhook settings.
- **Creating templates** (read 2026-12-03: [custom marketing templates](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/marketing-templates/custom-marketing-templates/), [coupon templates](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/marketing-templates/coupon-templates), [template fundamentals](https://developers.facebook.com/docs/whatsapp/business-management-api/message-templates/), [overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview), [Resumable Upload](https://developers.facebook.com/docs/graph-api/guides/upload); the Template API reference and components pages did not load that day):
  - **Create:** `POST /{waba_id}/message_templates` with `name` (lowercase letters, numbers and `_`, up to 512), `language`, `category`, optional `parameter_format` (`named` or `positional`, positional by default) and `components`. Answer `{ id, status, category }` (status usually PENDING).
  - Components: `{ type: "HEADER", format: "TEXT", text }` (up to 60) or `{ type: "HEADER", format: "IMAGE"|"VIDEO"|"DOCUMENT", example: { header_handle: [handle] } }`; `{ type: "BODY", text, example: { body_text: [[...values]] } }` for positional or `example: { body_text_named_params: [{ param_name, example }] }` for named (up to 1024); `{ type: "FOOTER", text }` (up to 60); `{ type: "BUTTONS", buttons: [...] }` with `{ type: "QUICK_REPLY", text }`, `{ type: "URL", text, url }`, `{ type: "PHONE_NUMBER", text, phone_number }` (text up to 25, up to 10 buttons). FlyDesk also keeps to at most 2 URL and 1 phone button, as listed under Components above.
  - Limits: 100 templates created per hour per WABA; 250 templates per WABA for an unverified business, up to 6,000 when verified. A deleted approved name cannot be reused for 30 days.
  - **Media header example:** the Resumable Upload API: `POST /{app_id}/uploads?file_name&file_length&file_type&access_token` answers `{ id: "upload:…" }`; then `POST /upload:…` with headers `Authorization: OAuth <token>` and `file_offset: 0` and the bytes as the body answers `{ h }`, the handle. File types: pdf, jpeg, png, mp4. The guide asks for a User access token; that a System User token works here is **unverified** until the first real upload.
  - **Delete:** by name (every language of that name) or by id together with its name; answer `{ success: true }`. The page's request examples did not load, so the query parameter `name` that FlyDesk sends is **unverified** until the first real delete.
  - **Edit:** possible for APPROVED, REJECTED or PAUSED templates (category and components; approved ones up to 10 times in 30 days). Not used by FlyDesk yet: delete and make a new one instead.
- **Appointment reminders (ADR 0045):** inside the 24-hour window a normal text message; outside it a business-chosen approved template with positional body variables `{{1}}` client name, `{{2}}` date and time, `{{3}}` meeting kind, `{{4}}` link, place or consultant. A template with fewer variables gets only the first ones. Manager reminders are always templates sent to the manager's own number from the business's chosen phone number.
- **Error codes and throughput limits:** **unverified**. The docs we read did not state them, so we record whatever the API returns and add codes here once they are seen.

## Connecting a number (read 2026-09-26)

- **Check the number:** `GET /v25.0/{phone_number_id}` returns `id`, `display_phone_number`, `verified_name` and `quality_rating` by default. A bad token gives HTTP 401 with error code 190 ("Invalid OAuth access token").
- **Subscribe our app to the WABA:** `POST /v25.0/{waba_id}/subscribed_apps`, with optional `override_callback_uri` and `verify_token`. It returns `success` and `data`.
- **List subscriptions:** `GET /v25.0/{waba_id}/subscribed_apps` returns `data[]` with `whatsapp_business_api_data` (`id`, `name`, `link`) and `override_callback_uri`. The health check looks for our App ID here.
- Several apps can be subscribed to one WABA, so FlyDesk subscribes next to Respond.io without touching it.
- The docs page does not list the token's permission scopes. We ask for `whatsapp_business_messaging` and `whatsapp_business_management` on the System User token (**unverified** until the first real connection).
- Graph errors come back as `{ error: { message, type, code, error_subcode, fbtrace_id } }`.

## Media

- **Lookup:** `GET /v25.0/{media_id}?phone_number_id=…` returns `url`, `mime_type`, `sha256`, `file_size` and `id`.
- **Expiry:**
  - A media URL expires after **5 minutes**.
  - Inbound media can be downloaded for only **7 days**.
  - Uploaded media is kept for 30 days.
- **Download:** `GET {url}` with a Bearer token. We re-host every file in MinIO straight away and check it against `sha256`.
- **URL in the webhook:** the webhook `url` field is rolling out gradually (since 2025-11-12). We use it when present and otherwise fall back to the lookup.
- **Size limits:**
  - images 5 MB
  - audio and video 16 MB
  - documents 100 MB
  - stickers 100 KB static or 500 KB animated
- **Upload:** `POST /{phone_number_id}/media` (multipart: `messaging_product`, `file`, `type`), returns `{ id }`.
- **Accepted types (read 2026-09-27):** image `image/jpeg`, `image/png`; video `video/mp4`, `video/3gpp` (H.264 + AAC); audio `audio/aac`, `audio/amr`, `audio/mpeg`, `audio/mp4`, `audio/ogg`; documents txt, pdf, doc(x), xls(x), ppt(x); sticker `image/webp`.
- **Send bodies:** `image`/`video`: `{ id, caption }` (caption up to 1024 characters); `document`: `{ id, caption, filename }`; `audio`: `{ id }`, plus `voice: true` for a voice message, which must be `.ogg` with OPUS, mono; `location`: `{ latitude, longitude, name, address }`. A voice message gets a `played` status.

## Calling (read 2026-09-27; built, ADR 0018)

- Needs a messaging limit of at least 2000 business-initiated conversations and the `calls` webhook field.
- Turned on with `POST /{phone_number_id}/settings` `{ calling: { status: "ENABLED", call_icon_visibility, callback_permission_status, call_hours, sip } }`.
- Call actions go to `POST /{phone_number_id}/calls`: `connect` (business-initiated, with an SDP offer), `pre_accept` and `accept` (`session: { sdp_type: "answer", sdp }`; the accept SDP must match the pre_accept one), `reject`, `terminate`.
- Incoming calls arrive on the `calls` webhook with `event: "connect"` and the customer's SDP offer; the business must answer within about 30 to 60 seconds. A terminate event carries status FAILED or COMPLETED, start and end time and duration.
- Media is WebRTC (ICE, DTLS, SRTP) with OPUS, PCMA or PCMU. Business-initiated calls need the customer's call permission.
- Webhook shapes: `field: "calls"`, `value.calls[]` items carry `id` (wacid…), `from`, `to`, `from_user_id` (BSUID), `event` (`connect` or `terminate`), `timestamp`, `direction` (`USER_INITIATED` or `BUSINESS_INITIATED`) and `session` on connect. For our calls, the customer's answer arrives as a `connect` event with `session.sdp_type: "answer"`. `value.statuses[]` items for our calls have `type: "call"` and `status` RINGING, ACCEPTED or REJECTED. The terminate event's `status` is shown as `["Failed", "Completed"]` in the docs; we accept a string or a one-item list, in any case.
- Responses: `connect` returns `{ messaging_product, calls: [{ id }] }`; the other actions return `{ messaging_product, success: true }`.
- Meta says to send `terminate` even when media already stopped, for correct billing.
- Not described in the docs we read: trickle ICE, call-permission request message body, error codes. **Unverified** until the first real call.

## Catalogue and product messages

Checked 2026-12-03 against Meta's WhatsApp Cloud API catalog pages (catalogs overview,
set-commerce-settings, single-product-messages, multi-product-messages, catalog-messages, share
products, receive responses) and the messages/order webhook reference. Used by ADR 0042.

Verified:

- `GET /{phone-number-id}/whatsapp_commerce_settings` returns
  `{"data":[{"is_cart_enabled":true,"is_catalog_visible":true,"id":"…"}]}`;
  `POST /{phone-number-id}/whatsapp_commerce_settings?is_cart_enabled=…&is_catalog_visible=…`
  returns `{"success":true}`. Defaults: cart on, catalogue hidden.
- Single product: `type: "interactive"`, `interactive.type: "product"`, optional `body.text` and
  `footer.text`, `action: {catalog_id, product_retailer_id}`. No header.
- Multi-product: `interactive.type: "product_list"`, `header: {type: "text", text}` required,
  `body.text` required, optional footer, `action: {catalog_id, sections: [{title,
product_items: [{product_retailer_id}]}]}`; up to 30 products. Unknown products are dropped if
  at least one matches, otherwise the request fails.
- Catalogue: `interactive.type: "catalog_message"`, `body.text` (≤ 1024) required, optional
  footer (≤ 60), `action: {name: "catalog_message", parameters: {thumbnail_product_retailer_id}}`
  with `parameters` optional.
- Interactive messages need no template; the single-product page says they are sent within
  existing chat threads.
- Order webhook: message `type: "order"`, `order: {catalog_id, text, product_items: [{
product_retailer_id, quantity, item_price, currency}]}`.

Not confirmed in the pages read (test with the first real catalogue):

- `GET /{catalog-id}/products?fields=retailer_id,name,price,image_url,availability` for the
  picker: the catalog SDK pages show `getProducts()` with `name` and `price` but not the raw path,
  `retailer_id`, `image_url` or the permission needed (expected: `catalog_management`, with the
  System User given access to the catalogue in Business Settings).
- Section title length for multi-product messages; the CRM uses the list title cut to 24
  characters.
- Whether `item_price` can have decimals (the reference types it as a number, example `7.99`).

## Managing catalogue products, and contact cards

Checked 2026-12-16 against Meta's Marketing API reference pages Product Catalog Products
(`/{product-catalog-id}/products`), Product Item, WhatsApp Business Account Product Catalogs
(`/{waba-id}/product_catalogs`), the WhatsApp changelog, and the Cloud API contacts messages
page. Used by ADR 0063.

Verified:

- Create: `POST /{catalog-id}/products` with `retailer_id`, `name`, `price` (int64 in minor units:
  "599" is 5.99), `currency` (ISO 4217) and `image_url` required; `description` (≤ 5000), `url`,
  `availability` (in stock, out of stock, preorder, available for order, discontinued, …),
  `condition` (default new) and `brand` optional. Returns `{ id }` (read-after-write).
- Read: the same edge with `fields=…` returns `data`, `paging`, `summary`; `price` reads back as a
  formatted string.
- Update: `POST /{product-item-id}` takes the same fields.
- Connect a catalogue to the WhatsApp account: `POST /{waba-id}/product_catalogs` with
  `catalog_id`, returns `{ success }`. `GET` on that edge lists the connected catalogue and needs
  `whatsapp_business_management`, `whatsapp_business_messaging` and `catalog_management`.
- Contacts message: `type: "contacts"`, `contacts: [{ name: { formatted_name }, phones: [{ phone,
wa_id }] }]`; only `name.formatted_name` is required. Without `wa_id` the customer sees "Invite
  to WhatsApp" instead of Message and Save.
- Status and Channels: nothing in the Cloud API or its changelog posts WhatsApp Status updates or
  Channel posts (the only Status mention is ads shown in Status). They stay in the phone app.

Not confirmed in the pages read (test with the first real use):

- `DELETE /{product-item-id}`: the Product Item page we could read did not show its Deleting
  section; this is the standard Graph API delete and should answer `{ success: true }`.
- `GET /{waba-id}?fields=owner_business_info` and `POST /{business-id}/owned_product_catalogs`
  (`name`) for making a catalogue; the System User token needs `catalog_management` and
  `business_management`. If Meta refuses, make the catalogue in Commerce Manager and link it by ID.
- How often Meta fetches `image_url` again. The CRM keeps uploaded photos while the product uses
  them, so a re-fetch works.
