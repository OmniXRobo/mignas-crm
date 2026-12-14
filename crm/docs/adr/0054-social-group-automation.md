# ADR 0054: Facebook and LinkedIn group automation: library, relevance, protection and assisted publishing

Date: 2026-12-14 · Status: accepted

## Context

The business asked for group publishing inside Social Media Management:

- A group library for Facebook and LinkedIn per company.
- AI selection of relevant groups for each post with a 0–100 score.
- Configurable account protection limits.
- Automatic pause on warnings and errors, resuming only after confirmation.
- Pacing of overflow onto later days, and recurring group campaigns that re-check every run.
- A dashboard and results by group, category, campaign and hour, tied to the leads they bring.

The request itself says:

- Do not hard-code a "safe" number.
- No quantity of posts can be guaranteed safe.
- Where permissions or limits cannot be verified, use assisted manual publishing.
- Never use browser bots, account rotation, unofficial APIs or CAPTCHA bypassing.

Checked on 2026-12-14:

- **Facebook.** Meta deprecated the Groups API in Graph API v19.0 and removed group publishing for every version in April 2024. No official API lists a user's groups, imports them or posts to them.
- **LinkedIn.** No public API posts to groups. The Community Management API covers organization pages, and the Compliance API is for regulated archiving, not posting.

So there is no official route to post automatically to either kind of group. "Mode A, official automatic publishing" cannot be offered for groups. Every group post is Mode B, assisted.

## Decision

### Group library

The library is the existing `social_destinations` table, for kinds `facebook_group` and `linkedin_group`. A new tab, Social → Manage → Group library, manages it.

- **Address check.** Group addresses are normalised by `groupUrlKey`: it strips `www`, `m`, `web`, `mbasic` and `business` and requires `/groups/<id>`. The result is stored as `url_key`, which is unique per organisation among live rows (partial index). Duplicates are refused with the name of the existing group.
- **Adding groups.** Groups are added one at a time or by bulk paste, up to 1,000 lines of "address, name". A bulk import reports the duplicates and the lines it could not read. Groups cannot be imported from the platforms because there is no API for it, and the screen says so.
- **What each group records:**
  - categories, countries (ISO codes, plus `GCC` and `WW`), languages and audience
  - promotion rules (allowed, limited, prohibited, unknown) and a rules note the AI reads
  - membership, posting permission and activity
  - member count, days between posts and notes
  - enabled, or blacklisted with a reason
- **AI categorisation.** The AI can fill in only the empty categories, countries and languages. The configured Text AI is used, in chunks of 40, and the run is audited.
- **Company isolation.** A group's `brand` is its company, and a group of one company is never offered for another company's content. All data is also scoped by organisation, as everywhere else.

### Content targeting

`social_contents` gains `target_countries`, `languages`, `audience`, `products`, `objective` and `keywords`, set in the library editor.

### Relevance score (0–100)

`packages/social/src/group-engine.ts` computes a weighted score:

| Factor    | Weight | How it is scored                             |
| --------- | ------ | -------------------------------------------- |
| category  | 35     | AI score, or keyword overlap                 |
| audience  | 15     | AI score, or overlap                         |
| geography | 20     | country overlap, with GCC and WW expanded    |
| language  | 15     | language match                               |
| activity  | 5      | the group's activity setting                 |
| history   | 10     | qualified leads and rejections in that group |

How the AI scores are produced:

- The configured Text AI scores category, audience and conflicts with the group's rules. It sees the caption, hashtags, targeting and the first photo, resized with sharp. Anthropic, Gemini and OpenAI image inputs are supported.
- Scores are cached in `social_group_scores` by content version and the group's `updated_at`, so they are recomputed only when either one changes.
- Without AI, or when the AI call fails, keyword overlap is used and the screen says so.

The minimum score is a business setting, 60 by default. Groups below it are not recommended. Quality comes before quantity.

Hard exclusions, each shown with its reason:

- the platform is not included, or the group is disabled or blacklisted
- the group belongs to another company
- promotion is prohibited, or posting is not permitted
- the account is not a member, or membership is pending
- the platform or the group is paused
- the AI found a conflict with the group's rules
- the post was already published there (if chosen), or is inside the duplicate window

### Selection on Create post

Create post adds these options:

- Select all social media.
- Include Facebook groups and include LinkedIn groups.
- Selection mode: by hand, AI recommended, or all eligible.
- Campaign maximums: per campaign, per 24 h and per batch. These can never be above the business's limits.
- Exclude groups where this post was already published.

The preview shows the paced schedule and every group left out with its reason. The chosen options are stored on the schedule as `group_options`.

### Account protection limits

Limits are in `app_settings` `social.protection`, with no default numbers:

- `maxPer24h`, a rolling window per platform
- `maxPerCampaign` and `maxPerBatch`
- `minIntervalMinutes` between posts and `batchGapMinutes` between batches
- `minDaysPerGroup`, which a group can override
- `duplicateWindowDays`

Until an admin sets them:

- AI and eligible selection are refused (400).
- Groups chosen by hand get a task at the run time with exclusions applied, as under ADR 0051.

The screen states that no number of posts is guaranteed safe.

### Pacing

`distribute()` is pure and unit tested. It places each group at the first time that meets every rule:

- the minimum interval
- the batch size and the batch gap
- the rolling 24-hour maximum, counting tasks already planned or done on that platform
- the group's own next allowed day

Anything beyond the campaign maximum is left out. Overflow moves to later days, up to 60 days ahead. Planning takes a per-organisation advisory lock, so two workers cannot over-book the same window.

### Assisted publishing (Mode B)

Each planned group becomes a `social_manual_task`. The task has:

- the caption with a tracked link: UTM `utm_source=<kind>`, `utm_medium=social_group`, `utm_campaign=<ref>`, or for `wa.me` links "(Ref SG-XXXXXX)" in the text
- a unique `ref_code`, the score and the due time
- buttons to copy the caption, download the media and open the group

A person marks the task posted (with its link), skipped, or rejected by moderators. They can also report a platform warning or restriction. Statuses stay separate (pending, done, skipped, rejected, held). A group post counts as published only when a person confirms it. Nothing is ever posted to a group by the CRM.

### Recurring group campaigns

The selection runs again before every recurrence (`prepareGroups` in `sweepSchedules`). It re-checks relevance, rules, permissions, pauses, history and limits. Groups that no longer qualify get a skipped task with the reason.

### Automatic pause (`social_publishing_holds`)

A hold has a scope: an account, a platform kind or one group. Holds open automatically on:

| Trigger                                                          | Kind of hold                                                                        |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| an expired token, found by a sweep every 60 s, or an auth error  | `token_expired`                                                                     |
| a Graph permission error                                         | `permission`                                                                        |
| Meta code 368, or a 403 spam or abuse message                    | `spam`                                                                              |
| codes 4, 17, 32, 613, 80001 or HTTP 429                          | `rate_limit`                                                                        |
| failed targets in 24 h reaching `pauseAfterProblems` (default 3) | `failures`                                                                          |
| a reported warning or restriction                                | `warning`, `restriction`                                                            |
| a moderator rejection                                            | `moderator_rejection` on the group, and `failures` on the platform at the threshold |

Only the Meta error codes documented by Meta are mapped.

While a hold is open:

- Targets on a held account stay pending and are not tried.
- New runs on that account skip it with the reason.
- Group tasks in a held scope become `held`.
- Admins get a phone notification with the reason.

To resume, a person with `social_account.manage` must:

- write a note and tick a confirmation
- for account holds, have reconnected the account first

When the pause is resumed:

- Work that became stale while paused is skipped.
- Held tasks that no other hold covers return to pending.
- The CRM never bypasses or retries around a restriction.

### Dashboard and results

The dashboard shows groups by platform and status, tasks scheduled, waiting, posted, rejected, skipped and held, the capacity left in the next 24 hours, the next publication, campaigns, and holds. The calendar already shows tasks by day, week and month.

Results are matched to leads through each task's reference:

- Lead routing (ADR 0052) finds the reference in the UTM campaign or in the message and records a `social_group_lead`.
- Results show leads and qualified leads by group, category and campaign, with conversion and the best hours.
- Qualified means the contact's client status is in the business's chosen statuses.

### Permissions

- `social_post.create` reads the library and gets recommendations.
- `social_account.manage` changes the library, limits and holds.
- `social_post.approve` can read.

Every change is in the audit log: `social_group_library.*`, `social_protection.settings_changed`, `social_hold.opened` and `social_hold.resolved`.

## Consequences

- Group posting is always by hand, so throughput depends on staff. The CRM's job is choosing well, pacing, preparing and measuring.
- Membership, permission and rules are what the team records. The CRM cannot read them from the platforms, and says so.
- Results need lead routing to record intakes, through lead automation on or always-record. The results page warns when it is off.
- Limits apply per platform across the whole organisation, not per company, because the accounts and the risk are shared.
- Migration: `0036_social_group_automation`.
