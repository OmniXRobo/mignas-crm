# ADR 0050: Gemini as a free-tier Text AI, no silent paid fallback, and our own post photos

Date: 2026-12-12 · Status: accepted

## Context

The admin asked to add Google Gemini as a Text AI option for social posts: save a Gemini API key
securely, pick a model that Google's free tier covers, and draft Facebook and Instagram captions
with it. When the free quota runs out the draft must be kept with a clear message, paid services
must be used only when the admin chooses them, staff must be able to use their own photos, and
the approval and scheduling of posts (ADR 0047) must stay as they are.

## Decision

- **Third text provider, `gemini`,** next to Anthropic and OpenAI in the same AIProvider adapter
  (`packages/social/src/ai.ts`). It calls `models/{model}:generateContent` in JSON mode with the
  key in the `x-goog-api-key` header (docs/integrations/social-media.md). The key is stored like
  the others: `FieldCrypto` ciphertext in `app_settings` (`social.ai`), context `social_ai.gemini`;
  the audit log records only that it changed.
- **Free-tier models only.** `GEMINI_FREE_TIER_MODELS` in `packages/shared` lists the text models
  Google's pricing page marks free (checked 2026-12-12). Settings refuse any other Gemini model,
  the screen offers only these, and the worker refuses to call Gemini with another. The list is
  configuration: it changes when Google changes the free tier, not the code around it.
- **Quota out keeps the work.** A `429 RESOURCE_EXHAUSTED` from Gemini becomes `AiQuotaError`.
  The daily limit (`…PerDay…`, or no limit named) stops drafting at once; a per-minute limit is
  tried again with the usual back-off (3 tries). When drafting stops, a post that already had
  captions (made again) goes back to "Waiting for approval" with them and a notice; a new post
  becomes "Draft failed" with the message, keeps its brief, pages, time and photo, and staff can
  write the captions and press "Send for approval" (`PATCH /social/posts/:id` with
  `submit: true`). It then waits for an approver exactly like an AI draft. Each stop is audited
  (`social_post.draft_failed`).
- **No fallback.** Only the provider the admin selected is called. Nothing switches to Anthropic or
  OpenAI when Gemini is out of quota.
- **Photos are a separate choice, `imageProvider`:** `none` (staff upload their own photos, free)
  or `openai` (AI photos with `gpt-image-2`, paid). New settings default to `none`. Settings saved
  before this ADR keep AI photos if an OpenAI key was saved, because saving that key was the
  admin's choice. Asking for an AI photo while it is off is refused; a plan that asks for photos
  while it is off drafts the captions and notes that a photo must be uploaded.
- **Our own photos:** `POST /social/posts/:id/photo` (multipart, `social_post.create`, version
  checked) while the post is a draft or being drafted. The file is virus-scanned, checked by its
  content to be JPEG, PNG or WebP (up to 15 MB), turned upright and cut to each platform's size.
  Stored as `…/own-<w>x<h>-<id>.jpg`; the AI never replaces such a photo. `DELETE` on the same
  path removes the photo. Both are audited. Approving an Instagram target without a photo is
  refused, because Instagram cannot publish without one.

## Consequences

- With Gemini on the free tier and own photos, a business can run social posts with no AI cost.
- Google bills the same key once billing is set up on its project, which the CRM cannot see; the
  settings screen tells the admin to use a project without billing.
- The free-model list needs a look when Google changes its pricing page.
- No migration: everything lives in the existing `app_settings` value and post columns.
