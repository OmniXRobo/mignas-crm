# ADR 0056: Connecting a Facebook Page with any token, AI writing in the library, and library auto-schedule

Date: 2026-12-15 · Status: accepted

## Context

The business asked for four things:

- create posts by hand with photos, videos and hashtags
- have the AI write posts
- schedule automatically from the library, repeating between dates
- post to Facebook and LinkedIn groups

Most of this already existed:

- library posts with uploads and hashtags, and recurring schedules with a start date, an end date or a number of runs (ADR 0051)
- groups (ADR 0054)
- AI posts, but only on the separate Posts page (ADR 0047)

Three things were missing or hard to use:

1. **Connecting the Facebook Page broke.** The Page's token expired on 11 December 2026. Graph API Explorer gives a short-lived token by default. When the admin tried to reconnect, the browser's password manager filled the dialog with the saved CRM login: the user name went into "Page id" and the password into "Page access token". Both fields were refused.
2. **The AI could not write in the library editor.**
3. **One schedule posted one library item.** "Auto schedule from the library" was not possible.

## Decision

### 1. Connect with any token, keep a Page token that does not expire

`POST /social/setup/meta/pages` takes a pasted token and returns the Pages it can connect. It never returns a token. `packages/social/src/meta-pages.ts` does the work, following Meta's "Long-Lived Access Tokens" guide:

| Pasted token                          | What the CRM does                                                                                                                                                                                                                                                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A Page token                          | `GET /me` answers with the Page, so the token is used as it is.                                                                                                                                                                                                                                                                |
| A User or System User token           | `GET /me/accounts?fields=id,name,access_token` (paged by `after`) lists each Page with its own Page token.                                                                                                                                                                                                                     |
| A User token, with the Meta app saved | It is first exchanged for a long-lived one: `GET /oauth/access_token?grant_type=fb_exchange_token&client_id&client_secret&fb_exchange_token`. The Meta app is the one already saved for WhatsApp (ADR 0016), and the App Secret is decrypted only for this call. Page tokens from a long-lived User token have no expiry date. |

When the exchange is refused, for example for a System User token or another app's token, the Page tokens listed by the pasted token are kept.

`checkMeta` and `connectMeta` resolve the Page's own token in the same way. They then run the existing call-by-call check (ADR 0047, #210) on that Page token, and store only that Page token, encrypted.

ADR 0047 says the pasted token is never swapped. That rule is narrowed:

- The CRM still never stores or uses a User, System User or App token for Page calls.
- It now asks Meta for the Page's own token instead of refusing.

Other changes:

- If the token cannot manage the requested Page, the error lists the Pages it can manage.
- `token_expires_at` is saved from `debug_token`, so the existing expiry hold (ADR 0054) and the "Reconnect" hint work.
- The dialog puts the token first, in a plain text area, with `autocomplete="off"` and password-manager opt-outs. The Page id is an `autocomplete="off"` text field filled in by choosing the Page. Browsers do not fill a saved login into a form without a password field.
- Connected Pages get a **Reconnect** button. It is highlighted when the token has expired or expires within 7 days.

### 2. "Write with AI" in the library editor

`POST /social/library/ai-write` takes `{ brief, caption?, hashtags? }` and returns `{ title, caption, hashtags }`.

- It needs `social_post.create`.
- It uses the business's text AI (Anthropic, OpenAI or Gemini, ADR 0047/0050) with the saved brand voice, language and hashtags.
- One caption is written for Facebook, Instagram and LinkedIn, with 5–12 hashtags.
- With a caption, it improves the draft and keeps its facts.
- Nothing is saved: the editor fills its fields and the person saves.
- The call is audited as `social_content.ai_written`, with the provider and no content.
- With no text AI set up, it answers 503 "Not configured". When the Gemini free quota is used up, the reason is shown.

### 3. Library auto-schedule (rotation)

`social_schedules.rotation_content_ids` (migration 0037) lists more library posts for a recurring schedule:

- Run _n_ posts item _n_ mod _k_ of `[content_id, ...rotation]`.
- An item deleted or archived since is passed over for the next one.
- Per-account caption overrides apply only to the schedule's own content.
- The calendar shows each projected run with the post it will use.
- The schedule card shows the order.
- The repeat's start date, end date and maximum number of runs apply as before.

Validation:

- Rotation is allowed only for recurring schedules.
- The rotation cannot include the first post, and each post can appear only once.
- Every post must belong to the business, be live and not be archived.

## Consequences

- Admins can paste whatever Graph API Explorer gives them. With the Meta app saved, the Page keeps working until someone removes the app or changes their password or role.
- A Page token made from a short-lived User token when no Meta app is saved still expires. The dialog says so.
- Group posting stays assisted manual (ADR 0054).
