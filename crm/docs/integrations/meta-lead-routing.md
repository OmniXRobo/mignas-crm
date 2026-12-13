# Meta and WhatsApp facts used by lead automation

Checked against the official documentation on 2026-12-13 (ADR 0052).

## Campaign catalog (Marketing API, read only)

With a System User token that has `ads_read` on the ad accounts, the worker reads nightly
(03:40 Dubai) and on "Sync now":

- `GET /act_{id}/campaigns?fields=id,name,effective_status`
- `GET /act_{id}/adsets?fields=id,name,campaign_id,effective_status`
- `GET /act_{id}/ads?fields=id,name,adset_id,campaign_id,effective_status`
- `GET /{page-id}/leadgen_forms?fields=id,name,status` with each connected Page's token

All with `limit=200` and the `paging.next` cursor. Sources:
[Ad Account campaigns](https://developers.facebook.com/docs/marketing-api/reference/ad-account/campaigns/),
[Ad Account adsets](https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/adsets),
[Ad](https://developers.facebook.com/docs/marketing-api/reference/ad-group),
[Lead forms](https://developers.facebook.com/docs/marketing-api/guides/lead-ads/forms-questions).

The token is stored encrypted (FieldCrypto, context `lead_routing.meta_ads_token`) and never
returned by the API. Without it the catalog stays empty and rules still match by ID.

## Facts per source

| Source                                       | Facts                                                                                                      |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Meta lead form (`leadgen` webhook, ADR 0041) | form ID, ad ID, ad set, campaign (from the lead), answers → service, phone → country                       |
| Click-to-WhatsApp ad (message `referral`)    | `source_id` (ad ID), `headline`, `body`; plus first message, receiving number                              |
| WhatsApp chat                                | receiving number, first message text or button/list reply, phone → country, language guessed from the text |
| Intake API                                   | everything the sender gives (source, campaign/ad IDs and names, UTM, service, country, language)           |

Names are matched only after IDs, because ads and campaigns can be renamed. Keyword matching is
whole-word, case and accent insensitive (Arabic diacritics too).

## Intake API

`POST /api/v1/webhooks/leads`, `Authorization: Bearer fdl_…` (keys made in Lead automation →
Distribution settings, shown once, stored as SHA-256, revocable). Body: `externalId` (your own id;
sending it again returns `200` with the same lead), `source`, `name`, `phone` (international) or
`email`, `message`, `service`, `country`, `language`, `utmSource`, `utmMedium`, `utmCampaign`,
`campaignId`, `campaignName`, `adId`, `adName`, `pageUrl`, `consent`. Answers `201` with
`{ id, status, duplicate }`. Limited to 120 requests a minute per client.
