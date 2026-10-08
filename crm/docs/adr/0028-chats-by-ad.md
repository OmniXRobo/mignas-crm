# ADR 0028: New chats shared by the ad the customer came from

Date: 2026-10-07 · Status: accepted

## Context

The owner asked: "Need Staff Assign in our CRM depends on Ads." Customers reach the
customer care number from Facebook and Instagram click-to-WhatsApp ads, and each campaign has its
own team (for example UK visas or tours).

When a customer taps "Send message" on an ad or a post, the first WhatsApp message carries a
`referral` object: `source_id` (the ad or post id), `source_type` ("ad" or "post"), `source_url`,
`headline`, `body`, `media_type`, `image_url` / `video_url` / `thumbnail_url` and `ctwa_clid`.
These names come from Meta's Cloud API webhook reference as remembered; developers.facebook.com is
blocked from the build sandbox, so they are parsed leniently and the whole message is stored raw.
The first real ad message on staging confirms them.

## Decision

- Every referral with a `source_id` creates or refreshes an `ad_sources` row per number (newest
  wording kept). The chat records the latest ad it came from (`conversations.ad_source_id`).
- Each ad has its own list of people (`ad_sources.assign_user_ids`). A new chat, or one whose holder
  has left, from that ad goes to whoever on that list has the fewest open chats, by the same rules
  as ADR 0027 (returning customers stay with their person; never the Founder). An ad with nobody
  chosen follows the number's own "Share new chats automatically" list.
- Chats → Assign chats → "New chats by ad" lists the ads seen, newest first, with headline, text,
  Meta's preview image (not stored), how many chats, and a link to the ad. Who may change it: as
  ADR 0027 (company-wide, or the number's own department). Changes are audited as
  `conversation.ad_assign_changed`.
- The chat list shows an "Ad" tag and the contact panel "Came from ad: <headline>".

No Meta Marketing API is used: ads appear only once a customer has written from them, so nothing
needs ad-account access.

## Consequences

- Migration 0017 (additive): table `ad_sources`, columns `conversations.ad_source_id`, `ad_at`.
- Ads cannot be set up before their first customer; the first chat from a new ad follows the
  number's setting.
