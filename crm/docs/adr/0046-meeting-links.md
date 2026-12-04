# ADR 0046: Zoom and Google Meet links from each business's own account

Date: 2026-12-04 · Status: accepted

## Context

Consultants book Zoom and Google Meet appointments (ADR 0045) and asked whether several of them
can use the same Zoom or Meet at the same time, and if so for the CRM to make the links. A Zoom
licence hosts one meeting at a time (two on Business plans); a Google Meet space holds one
conference at a time, but any number of spaces can be made. Facts and sources:
docs/integrations/meeting-links.md.

## Decision

- **Each business connects its own account** in Settings (`integration.manage`), stored in
  `meeting_providers` (one row per business and provider). The Zoom client secret and the Google
  private key are encrypted with `FieldCrypto` and never returned. Saving checks the credentials
  by fetching a token, so a wrong secret or missing delegation is shown at once. Changes are
  audited (`meeting_provider.saved`, `.removed`) without secrets.
- **Zoom:** a Server-to-Server OAuth app. Meetings are scheduled for the business's chosen host
  (an email, or `me`), or, when "host each meeting as the consultant" is on, for the consultant's
  sign-in email, so consultants with their own Zoom users can meet at the same time. When the
  host is shared, the CRM warns if another Zoom appointment overlaps.
- **Google Meet:** a service account with domain-wide delegation for
  `meetings.space.created`, acting as a chosen Workspace user or the consultant. Every
  appointment gets its own space. Access type is OPEN (clients join without knocking) by default,
  TRUSTED when the business turns that off.
- **Making a link** (`POST /appointments/meeting-link`) needs `conversation.reply` on the chat; the
  link fills the appointment's link field, which the consultant can still change. Audited as
  `appointment.link_created`. Provider errors are shown as they come (HTTP 502), and without a
  connected account the button is replaced by a "not connected" note and links are pasted.
- Tokens are cached in memory until a minute before they expire; nothing is cached on disk.

## Consequences

- A business without Zoom or Google Workspace keeps pasting links; nothing else changes.
- Zoom's create-meeting fields are partly confirmed only from Zoom's sample and forum answers;
  the first real meeting confirms them (noted in the integration doc).
- Meetings are not deleted in Zoom or Google when an appointment is cancelled; a Meet space has
  no conference until someone joins, and a scheduled Zoom meeting simply goes unused.
