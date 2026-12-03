# ADR 0040: Writing WhatsApp templates in the CRM

Date: 2026-12-03 · Status: accepted

## Context

Until now templates were written in Meta's WhatsApp Manager and only copied into the CRM
(ADR 0019). Managers asked to write them in the CRM, send them to Meta for approval and see the
decision there, without a Meta login for every manager.

## Decision

- A Templates page lists every template of the chosen number with its status (Approved, Waiting
  for approval, Rejected with Meta's reason, Paused…). Anyone who can reply in chats can see it;
  writing and deleting need `template.submit`, which Owners and Admins have.
- The builder covers what businesses use day to day: a title, photo, video or PDF at the top; the
  message with variables (`{{1}}` or `{{first_name}}`) and an example for each; a footer; reply,
  website (up to 2) and call (1) buttons. Categories are Utility and Marketing. Sign-in code
  templates, carousels, catalog, coupon and flow buttons, variables in the title and in links stay
  in WhatsApp Manager.
- The draft is checked before Meta sees it (name format, variable order, examples, lengths), and a
  live preview shows the message as the client will see it.
- A media header's example goes up through Meta's Resumable Upload API with the number's token;
  the handle goes in `example.header_handle`. Meta keeps that file; the CRM does not store it.
- `POST /{waba_id}/message_templates` creates it. The answer (id, status) is saved straight away
  so it shows as "Waiting for approval"; Meta's decision arrives through the existing
  `message_template_status_update` webhook and the list refresh.
- Deleting calls Meta and removes every language of that name, as Meta does; the page says so.
- Meta's own error message is shown on the form when it refuses a template.
- Submissions and deletions are audited (`template.submitted`, `template.deleted`).

## Consequences

- Two details could not be confirmed from Meta's pages on 2026-12-03 and are marked unverified in
  docs/integrations/meta-whatsapp.md: whether the Resumable Upload API takes the System User
  token, and the delete call's `name` parameter. Both are checked on the first real use.
- Editing an existing template is not offered yet; delete and write a new one.
