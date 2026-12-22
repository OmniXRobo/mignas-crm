# ADR 0071: Publish TikTok and Pinterest posts through Buffer

Date: 2026-12-22 · Status: accepted

## Context

The business asked for TikTok and Snapchat to work and for Pinterest to be added, at no cost.
Direct access needs approvals it does not have: TikTok's Content Posting API needs an audit,
Pinterest's API needs Standard access, and Snap's Public Profile API is allowlist-only.

ADR 0070 already publishes X through the business's own Buffer account, for X only. Buffer's API
also publishes to TikTok and Pinterest, and its Free plan has three channels. It does not support
Snapchat. Details and sources: `docs/integrations/x-buffer.md`, `social-media.md`.

## Decision

- **Buffer carries X, TikTok and Pinterest.** This widens ADR 0070's "X only". The other
  platforms keep their own connection. TikTok and Pinterest accounts are always `buffer`; only X
  has a choice between Buffer and its direct API.
- **One queue.** The jobs, limits, Free Plan Protection, retries, reconciliation and "published
  only when Buffer says sent" of ADR 0070 apply unchanged to the new platforms.
- **Pinterest board.** Buffer requires one. The boards are read with the channels, an admin picks
  the usual one, and a post can name another. Without a board the post waits in Requires review;
  the CRM never picks one by itself.
- **Captions are shortened, not refused.** One content goes to several platforms, so TikTok and
  Pinterest texts are cut to their limits. The composer says so.
- **AI pictures are declared.** A picture made by the CRM's AI is sent to TikTok as AI-generated.
- **Snapchat stays by hand.** The CRM prepares the caption and file and reminds a person. No
  unofficial API is used.

## Consequences

- Migration 0048 is additive: the `pinterest` platform value and two columns. PostgreSQL cannot
  drop an enum value; see Rollback in `x-buffer.md`.
- X, TikTok and Pinterest fill the Free plan's three channels. A fourth account needs a paid plan.
- Messages and comments of TikTok and Pinterest are not read.
- Automated tests use a fake Buffer server. The first real post on each platform is made and
  checked by an administrator.
