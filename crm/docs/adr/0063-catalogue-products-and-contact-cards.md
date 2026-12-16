# ADR 0063: Catalogue products managed in the CRM, and contact cards in chats

Date: 2026-12-16 · Status: accepted

## Context

The owner asked for the WhatsApp features "same as WhatsApp" in the CRM: templates approved by
Meta, voice notes, files, location, calls, status, catalogue and channels. Most were already
built (templates ADR 0019/0040, media and voice notes ADR 0016, calls ADR 0018, catalogue in chat
ADR 0042). Two gaps remained that Meta's official APIs support: adding products to the catalogue
(ADR 0042 left that to Commerce Manager) and sharing a contact card. WhatsApp Status and Channels
have no Cloud API (checked 2026-12-16, docs/integrations/meta-whatsapp.md).

## Decision

- **Catalogue page** (`/catalogue`, new permission `catalog.manage`: Founder, Owners, Admins).
  It lists the linked catalogue's products (up to 2,000, 250 a page) with photo, price, code and
  availability, and adds, changes and removes products through Meta's Catalog API with the
  number's token. Products stay in Meta; the CRM stores none of them. `catalog.manage` is a core
  permission, not part of the EA store module, so it stays on when `module.ea_store` is off.
- **Photos.** Meta takes a public `image_url`. A photo uploaded in the CRM (JPEG or PNG by its
  bytes, up to 8 MB, virus-scanned) is stored in MinIO under `catalog-images/<192 random
bits>.<ext>` and served without a session at `/api/v1/catalog/images/<name>` (the same pattern
  as Instagram post photos, ADR 0051). It is deleted when the product is removed or gets a new
  photo. A public https link to an existing photo also works. `PUBLIC_API_URL` sets the address
  (default: staff origin + `/api/v1`).
- **Prices** are typed as numbers ("1,500.50") and sent as minor units; the product code
  (`retailer_id`) cannot change after it is made.
- **New catalogue.** When a number has none, management (`integration.manage`) can make one: the
  CRM reads the WhatsApp account's owner business, creates a catalogue there, connects it to the
  WhatsApp account and links it to the number with the shop button and cart on.
- **Contact cards.** The chat's attach menu has Contact: a name and up to five numbers, sent as a
  Cloud API `contacts` message. Numbers with a country code carry `wa_id` (Message and Save
  buttons); local numbers go as typed. Contact cards can be forwarded like other messages.
- **Audit:** `catalog.product_created`, `catalog.product_updated`, `catalog.product_deleted`,
  `catalog.created`; contacts use `conversation.message_sent`.

## Consequences

- The System User token needs `catalog_management` (and `business_management` to make a
  catalogue) and access to the catalogue in Business Settings. Without them Meta's refusal is shown.
- Meta reviews new products before customers see them, usually within minutes.
- WhatsApp Status and Channels stay in the phone app: Meta offers no API to post them.
- Migration 0042 gives `catalog.manage` to the seeded Founder, Owner and Admin roles.
