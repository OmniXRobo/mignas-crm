# Figures for the social media report (ADR 0074)

Read on 2026-12-29 from the platforms' own documentation. The worker reads each connected account
once an hour with GET requests (queue `social-metrics`). What a platform does not give is stored as
null with a reason and shown as not available.

## What each platform gives

| Platform       | Views | Reach | Engagement | Followers | Messages | Leads | How                                    |
| -------------- | ----- | ----- | ---------- | --------- | -------- | ----- | -------------------------------------- |
| Facebook Pages | yes   | yes   | yes        | yes       | yes      | CRM   | Graph API                              |
| Instagram      | yes   | yes   | yes        | yes       | yes      | CRM   | Graph API                              |
| LinkedIn page  | yes   | yes   | yes        | yes       | no       | CRM   | Community Management API               |
| LinkedIn self  | no    | no    | no         | no        | no       | CRM   | Member posting app has no read access  |
| X, direct      | yes   | no    | yes        | yes       | yes      | CRM   | X API v2                               |
| X, Buffer      | (1)   | (1)   | (1)        | no        | no       | CRM   | Buffer                                 |
| TikTok         | (1)   | (1)   | (1)        | no        | no       | CRM   | Buffer                                 |
| Pinterest      | (1)   | (1)   | (1)        | no        | no       | CRM   | Buffer                                 |
| YouTube        | yes   | no    | yes        | yes       | no       | CRM   | Data API v3                            |
| Snapchat       | no    | no    | no         | no        | no       | CRM   | Posted by hand; only the count is kept |
| Threads        | no    | no    | no         | no        | no       | CRM   | The CRM has no Threads connection      |

(1) What Buffer has read for that post. Buffer sends 0 for a figure it could not read, so 0 from
Buffer is treated as not given.

Posts made by hand (groups, Snapchat, personal places) are counted and have no figures.

## Requests

- **Facebook**: `/{post}/insights?metric=post_media_view,post_total_media_view_unique&period=lifetime`
  for views and reach, the post's `reactions`, `comments` and `shares` counts for engagement, and
  the Page's `followers_count`. Needs `read_insights`, `pages_read_engagement` and the ANALYZE task
  on the Page. A video's insights are read on its post (`post_id`).
- **Instagram**: `/{media}/insights` with `views`, `reach`, `total_interactions` and the single
  counts; `followers_count`. Needs `instagram_manage_insights`.
- **LinkedIn** pages: [`organizationalEntityShareStatistics`](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/share-statistics)
  (posts it leaves out had no activity, so they are 0) and
  [`networkSizes`](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-network-size)
  with `COMPANY_FOLLOWED_BY_MEMBER`. Needs `rw_organization_admin`.
- **X**: `GET /2/tweets?ids=…&tweet.fields=public_metrics` and `users/me`. X bills each post read, so
  posts are read hourly for two days and then once a day.
- **YouTube**: `videos?part=statistics` and `channels?part=statistics`. A channel that hides its
  subscribers gives none. The Data API has no reach.
- **Buffer**: `post { metrics { type value } metricsUpdatedAt }`, with a key that may read insights.

## How they are kept

- `social_post_metrics`: the latest lifetime figures of each post. Read hourly for 30 days after
  publishing, once a day until 90 days, then kept as they are. At most 100 posts per account a run.
- `social_account_metrics_daily`: followers per account and day (the business's time zone). Starts
  with the first sync; earlier days are shown as not recorded.
- An error keeps the last figures and their time, and the report shows the error on that platform.

## Leads and messages

- Leads are the CRM's own lead records with a social source or `utm_source`. Meta lead forms and
  click-to-WhatsApp ads do not say whether the ad ran on Facebook or Instagram, so they are in the
  row "Other". Duplicates and imported registers are left out.
- Messages are direct messages received by the CRM on Facebook, Instagram and X.

## Reasons shown for a missing figure

| Code            | Meaning                                                        |
| --------------- | -------------------------------------------------------------- |
| `not_connected` | No account of this platform is connected                       |
| `not_supported` | The platform, or the way it is connected, has no such figure   |
| `permission`    | The connection lacks the permission: connect the account again |
| `not_ready`     | Published, but the platform has no figure yet                  |
| `not_synced`    | The first hourly read has not run                              |
| `error`         | The platform answered with an error                            |
| `no_history`    | Followers were not recorded at that time                       |
| `by_hand`       | Posted by hand: the CRM has no link to the platform's figures  |
| `leads_off`     | Lead automation is off, so lead sources are not recorded       |
