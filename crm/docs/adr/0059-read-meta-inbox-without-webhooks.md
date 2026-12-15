# ADR 0059: Read Facebook and Instagram messages without waiting for webhooks

Date: 2026-12-15 · Status: accepted

## Context

The social inbox (ADR 0047) received Facebook and Instagram DMs and comments only through Meta
webhooks. The business connected its Page and the inbox stayed at "Nothing here yet." Webhooks
can be silent for several reasons outside the CRM: the Meta app is still in development mode
(Meta then sends webhooks only for people with a role on the app), the app-level webhook
fields (`messages`, `feed`, Instagram `comments`, `messages`) are not ticked in the Meta dashboard,
or the Page subscription was replaced. The CRM itself replaced it: connecting a Page for lead forms
(ADR 0041) called `POST /{page-id}/subscribed_apps?subscribed_fields=leadgen`, and that list
replaces the Page's fields for our app, so the Page stopped sending messages and comments.
Messages sent before the Page was connected also never reached the inbox.

## Decision

1. Facebook and Instagram get a `poll` like YouTube, X and LinkedIn, every 10 minutes, reading
   the latest 25 conversations (20 messages each) and the comments on the latest 10 posts
   (calls in docs/integrations/social-media.md). Webhooks stay the fast path. Threads and
   messages use the same ids as the webhooks, and messages are unique per thread and Meta id, so
   a message seen by both is kept once.
2. Each part (DMs, comments) is read on its own; when one fails and another works, what was read
   is kept and the failure is shown on the account. A poll clears only an error that a poll
   left; publishing errors stay until publishing works again.
3. Connecting a Page for lead forms keeps `messages,message_echoes,feed` when the same Page is
   connected to the social inbox.

## Consequences

- The first poll after this release backfills recent conversations and comments; they arrive
  as unread.
- About four Graph calls per Page every 10 minutes, well inside Meta's Page rate limits.
- Webhooks still need the Meta app to be live and subscribed for messages to arrive within
  seconds rather than minutes.
