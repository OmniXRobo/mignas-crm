# ADR 0019: WhatsApp message templates copied from Meta and sent from the chat

- Status: accepted
- Date: 2026-10-05
- Decider: the build thread (the Founder's standing "keep building" instruction; templates were next on the inbox plan)

## Context

WhatsApp only allows free text within 24 hours of the customer's last message. After that, a business may only send a template that Meta has approved. OmniX Global Ai already has templates in its WhatsApp Business Account (made for Respond.io), and new ones are made and approved in Meta's WhatsApp Manager. Meta's template docs were read on 2026-10-05 (docs/integrations/meta-whatsapp.md, "Templates").

## Decision

- **Copied, not made, in FlyDesk.** FlyDesk copies the account's templates (`GET /{waba_id}/message_templates`, every page) into `message_templates` (migration 0011), shared by every number on the same account. Templates are still made and edited in WhatsApp Manager, which already has Meta's preview and review flow. Making templates inside FlyDesk can come later.
- **When the copy is refreshed:** when a chat's list is opened and the copy is older than 15 minutes, when someone presses Refresh (at most once every 20 seconds), and when Meta's `message_template_status_update` webhook names a template FlyDesk does not have yet. That webhook also updates status and rejection reasons straight away. A failed copy keeps the old list and shows Meta's error next to it.
- **What can be sent:** approved templates with text, photo, video, document or location headers, a body, a footer, and quick-reply, link, phone or coupon-code buttons. Authentication (sign-in code) templates, carousels, catalog, flow and other button types are listed but marked as not sendable from a chat.
- **Sending** goes through the same pipeline as every reply (stored first, one click id, then sent; Meta's refusal shown on the message). Variables are filled in a form with a live preview. Named variables are sent with `parameter_name`, numbered ones in order. A file header is uploaded to Meta first. The chat keeps the text as the customer saw it (title, message, footer, button labels).
- **Who:** anyone who may reply in the chat. Audit: `conversation.template_sent` with the template's name and language.

## Consequences

- WhatsApp charges for template messages. The send screen reminds staff of this and says to send marketing templates only to customers who agreed to them.
- The Meta app must have the `message_template_status_update` webhook field ticked for status changes to arrive at once; without it, they arrive with the next copy (at most 15 minutes old when a list is opened).
- A chat with a brand-new number (someone who never wrote) still needs that person in FlyDesk first; starting a new chat from a phone number is not built yet.
