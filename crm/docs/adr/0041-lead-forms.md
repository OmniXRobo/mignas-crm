# ADR 0041: Meta lead forms go to the linked consultant

Date: 2026-12-03 · Status: accepted

## Context

Businesses run Facebook and Instagram lead ads with Instant Forms. Until now the leads stayed in
Meta's Leads Center and someone had to copy them across. Click-to-WhatsApp ads already reach the
right people (ADR 0028); lead forms did not. The owner asked for leads to be "auto assigned to the
linked consultant".

## Decision

- **Pages, per business.** Management (the Founder, `integration.manage`) connects each Facebook
  Page with its Page ID and a long-lived Page access token. The CRM checks the token with Meta,
  installs the app on the Page for the `leadgen` field (`POST {page}/subscribed_apps`) and stores
  the token encrypted (`lead_page.access_token`). Nothing about a business's Pages lives in code.
- **Receiving.** Lead notifications arrive on the same signed Meta webhook as WhatsApp
  (`object: page`, field `leadgen`). They are stored first and recorded once per `leadgen_id`
  (unique per organisation), so Meta's repeats do nothing. Pages that are not connected, or were
  disconnected, are ignored.
- **Filing.** The worker (`leads` queue, every 5 s) reads each lead from Meta
  (`GET {leadgen_id}?fields=created_time,id,ad_id,form_id,field_data` with the Page token),
  encrypts the answers (`lead.fields`) and opens or reuses the WhatsApp chat for the phone number
  given, from the form's chosen number or the first WhatsApp Cloud API number. Network errors,
  429 and 5xx are retried, up to 8 times; anything else marks the lead "Could not fetch".
- **Who gets it.** The form's own consultants first, then the people chosen for the ad (ADR 0028),
  then the number's automatic sharing (ADR 0027), each time to whoever has the fewest open chats.
  A returning customer stays with whoever already has their chat. The hand-over is recorded as
  `auto_lead` in the assignment history and the audit log gets `lead.received`.
- **No phone, no number.** A lead without a usable phone number, or a business without a
  WhatsApp number, is kept with its answers and a clear note, without a chat.
- **Screens.** A Lead forms page (`conversation.assign`, managers and up) shows the Pages, each
  form with its number and consultants, and the latest leads with their answers. Forms appear by
  themselves with their first lead, or can be added by ID beforehand. Inside a chat, the contact
  panel shows "Lead form answers" to anyone who can see that chat.

## Consequences

- Each business needs a Meta app with the Webhooks product subscribed to the Page `leadgen`
  field and the `leads_retrieval` and `pages_manage_metadata` permissions (see
  docs/integrations/meta-lead-ads.md). Until a Page is connected the page shows how to start.
- Messages to a lead still follow WhatsApp's rules: the customer has not written yet, so the first
  message must be an approved template.
- Answers are only decrypted for people who can see the lead's chat or manage lead forms.
