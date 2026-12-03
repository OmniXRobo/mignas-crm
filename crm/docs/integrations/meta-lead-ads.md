# Meta lead ads (Instant Forms)

Checked 2026-12-03 against:

- https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-leadgen
- https://developers.facebook.com/documentation/ads-commerce/marketing-api/guides/lead-ads/retrieving

Used by ADR 0041.

## Verified

- **Webhook.** Page object, field `leadgen`. Payload: `{"object":"page","entry":[{"id","time",
"changes":[{"field":"leadgen","value":{"leadgen_id","page_id","form_id","adgroup_id","ad_id",
"created_time"}}]}]}`. `created_time` is Unix seconds in the webhook.
- **Install the app on the Page.** `POST {page-id}/subscribed_apps?subscribed_fields=leadgen` with a
  Page access token from someone who can advertise on the Page. `GET {page-id}/subscribed_apps`
  lists what is installed. Notifications only arrive while the Page has the app installed and has
  not turned off the app platform. Pings can be a few minutes late.
- **Read a lead.** `GET {leadgen_id}` returns `created_time`, `id`, `ad_id`, `form_id` and
  `field_data`, an array of `{"name": "<question key>", "values": ["…"]}`. Custom disclaimer answers
  are not in `field_data`.
- **Permissions.** `leads_retrieval` is required to read leads; `pages_manage_metadata` to install
  the app for webhooks; the guide also lists `pages_show_list`, `pages_read_engagement` and
  `ads_management`. Meta recommends a long-lived Page token for continuous fetching.
- **Leads Access Manager.** When a business customises lead access, the token's person must be
  allowed to see leads, or reads fail.
- **Rate limit.** 200 × 24 × (leads created on the Page in the past 90 days) calls per 24 hours.

## Not confirmed in the pages read

- That `leadgen` notifications carry `X-Hub-Signature-256` like other Meta webhooks. The CRM
  checks the signature on every Meta webhook, so an unsigned one would be refused; test with
  Meta's Lead Ads Testing Tool after connecting a Page.
- The exact `field_data` keys for standard questions (`full_name`, `first_name`, `last_name`,
  `phone_number`, `email` are what the CRM reads for the contact; every answer is kept as given).

## Set-up for a business

1. In the business's Meta app, add Webhooks, pick **Page**, use the same callback URL and verify
   token as WhatsApp, and subscribe to `leadgen`.
2. Give the app `leads_retrieval` and `pages_manage_metadata` (App Review for live use).
3. Create a long-lived Page access token for the Page the lead ads run on.
4. In the CRM, Lead forms → Connect a Page: paste the Page ID and token. Never paste the token into
   a chat.
5. Send a test lead with Meta's Lead Ads Testing Tool and check it appears under Latest leads.
