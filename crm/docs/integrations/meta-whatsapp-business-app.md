# Meta: WhatsApp Business app numbers on the Cloud API ("coexistence")

Read on 2026-11-28 from developers.facebook.com. Used by ADR 0034. Anything marked
**unverified** must be checked against a live payload before relying on it.

Sources:

- [Onboard WhatsApp Business app users](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users/) (updated 2026-10-29)
- [Embedded Signup implementation](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/implementation/) (updated 2026-06-28)
- [Onboarding business customers as a Tech Provider](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-customers-as-a-tech-provider/) (updated 2026-08-05)

## Eligibility

- We must be a **Solution Partner or Tech Provider**, using **Embedded Signup** with session logging.
- The business uses **WhatsApp Business app 2.24.17 or newer**.
- Countries: Meta's page lists none. Third-party guides name some unsupported countries
  (e.g. Switzerland, Australia, Japan). **UAE is neither listed nor excluded: test with one number.**
- Embedded Signup v2 and v3 were deprecated on 2026-10-15; we use the current flow (v4). On v5
  the business-app path is on by default.

## Browser flow

- SDK: `https://connect.facebook.net/en_US/sdk.js`; `FB.init({ appId, autoLogAppEvents, xfbml, version })`.
- `FB.login(cb, { config_id, response_type: 'code', override_default_response_type: true, extras: { setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' } })`.
  The callback gives `authResponse.code`, valid **30 seconds**.
  `featureType`/`sessionInfoVersion` come from the coexistence page's v4 instructions; **unverified** on the implementation page.
- `message` event from an origin ending in `facebook.com`, JSON:
  `{ type: 'WA_EMBEDDED_SIGNUP', event, data: { phone_number_id, waba_id, business_id, … } }`.
  `event` is `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` for this path (`FINISH` is the API-only path);
  `CANCEL` carries `current_step` or `error_message`.
- Our popup needs the opener: `Cross-Origin-Opener-Policy: same-origin-allow-popups`.

## Server steps

1. `GET /oauth/access_token?client_id=<APP_ID>&client_secret=<APP_SECRET>&code=<CODE>` → the
   business token. The page shows the answer only as `<BUSINESS_TOKEN>`; we accept `{ access_token }`
   or a bare string (**unverified** which).
2. `GET /<PHONE_NUMBER_ID>?fields=is_on_biz_app,platform_type` → expect `is_on_biz_app: true`,
   `platform_type: "CLOUD_API"`.
3. `POST /<WABA_ID>/subscribed_apps` with the business token → `{ "success": true }`.
4. **Do not** call `/register`: the number is already registered.
5. Within **24 hours**, once each: `POST /<PHONE_NUMBER_ID>/smb_app_data` with
   `{ "messaging_product": "whatsapp", "sync_type": "smb_app_state_sync" }` (contacts) and
   `{ …, "sync_type": "history" }`. Answer `{ messaging_product, request_id }` (keep the id for
   support). Repeating needs the business to disconnect and onboard again.

## Webhook fields (subscribe in App Dashboard > WhatsApp > Configuration)

All share `object: "whatsapp_business_account"`, `entry[].id` = WABA (except PARTNER_REMOVED,
below), `value.metadata { display_phone_number, phone_number_id }`.

- **`smb_message_echoes`**: `value.contacts[] { profile.username?, wa_id?, user_id, parent_user_id? }`,
  `value.message_echoes[] { from (business), to?, to_user_id, to_parent_user_id?, id, timestamp, type, <type> }`.
- **`history`**: `value.history[] { metadata { phase 0|1|2, chunk_order, progress 0-100 }, threads[] }`.
  Thread: `id?`, `context { wa_id?, user_id, parent_user_id?, username? }`, `messages[]`.
  Message: `from`, `from_user_id` (only the customer's), `from_parent_user_id?`, `to` (only the
  business's), `id`, `timestamp` (device time), `type`, `<type>`, `history_context.status`
  (`delivered | error | pending | played | read | sent`). `type: "media_placeholder"` means the
  media follows in a separate `history` webhook whose value has `messages[]` (not `history[]`) with
  the media id, only for media from the **last 14 days**. Chunks may arrive out of order;
  progress 100 = done. Declined: `history[] { errors[] { code: 2593109, … } }`.
  Scope: **180 days**, no group chats.
- **`smb_app_state_sync`**: `value.state_sync[] { type: "contact", contact { full_name?, first_name?, phone_number?, user_id, parent_user_id?, username? }, action: "add" | "remove", metadata.timestamp }`.
- **`account_update`**: `PARTNER_REMOVED` has `entry[].id` = partner business id and
  `value { event, waba_info { waba_id, owner_business_id }, disconnection_info { reason, initiated_by } }`;
  reasons `ACCOUNT_DISCONNECTED, BUSINESS_DOWNGRADE, CHANGE_NUMBER, COMPANION_INACTIVITY (~30 days),
PRIMARY_INACTIVITY (~14 days), USER_RE_REGISTERED`. `ACCOUNT_OFFBOARDED` and
  `ACCOUNT_RECONNECTED` have `entry[].id` = WABA and only `value.event`.
- Customers' messages and statuses on the number arrive on the normal `messages` field.

## Limits and behaviour

- Throughput fixed at **20 messages/second** for numbers on both.
- Up to **4 companion devices**; WhatsApp for Windows and WearOS are not supported, and all
  companions are unlinked at onboarding (re-link supported ones).
- In the app after onboarding: broadcast lists disabled (existing become read-only);
  disappearing messages, view once and live location turned off for 1:1 chats.
- Not mirrored: group chats, calls, catalog/orders/status, greeting/away messages, quick replies,
  labels, channels.
- Edits (within 15 minutes) and revokes (within 2 days) are reported.
- Messages sent from the app stay **free** and are **not subject to the 24-hour window**; they do
  not open or extend Cloud API windows.
- Offboarding: not with the Deregister API; the business disconnects in the app (Settings >
  Account > Business Platform), which sends `account_update` PARTNER_REMOVED.
- Error 131060 on unsupported messages is expected for first-time messages or unsupported companions.

## Consultants connect their own number (ADR 0062)

The same Embedded Signup flow runs from **My WhatsApp** for any staff member who answers chats
(`POST /api/v1/whatsapp/mine/connect` with the code, WABA id and phone number id that the popup
returns). The number is linked to the person who connected it; the Meta app id, secret and the
Embedded Signup configuration id stay in Settings › WhatsApp. Check Connection runs the same
checks as for any number (phone number read, app subscribed) and stores the result; Reconnect
runs the signup again; the contacts and history sync can be asked for again within Meta's
24-hour window after onboarding. The CRM never uses an unofficial WhatsApp Web session.
