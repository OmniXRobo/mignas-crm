# ADR 0042: Products from the catalogue in chats

Date: 2026-12-03 · Status: accepted

## Context

The owner asked to "put the catalog" in the CRM, as in the WhatsApp Business app. WhatsApp
Cloud API businesses keep their products in a Meta Commerce Manager catalogue connected to their
WhatsApp Business account; chats can then carry single-product, multi-product and catalogue
messages, and customers can send a cart back as an order.

## Decision

- **Per number, behind configuration.** Management (`integration.manage`) links a catalogue to
  each WhatsApp number by its Commerce Manager ID, under Settings, WhatsApp connection. The CRM
  checks it by reading its products with the number's token, and sets Meta's commerce settings
  for the number (`is_catalog_visible`, `is_cart_enabled`). Nothing about a business's products is
  in code, and the products stay in Commerce Manager: the CRM does not copy or edit them.
- **Sending.** In a chat, the attach menu has Products. Staff pick one product (single-product
  message), up to 30 (multi-product message with a title and a message, one section), or the
  whole catalogue (catalogue message, optionally with one product as its picture). Products that
  are no longer in the catalogue are refused before anything is sent. Like every other free-form
  message, these need the customer to have written in the last 24 hours.
- **Orders.** A cart the customer sends arrives as an order in the chat, with each product's
  name (looked up in the catalogue when shown), quantity, price and the total.
- **Record.** Each message keeps what the customer saw (product names and prices at the time) in
  the chat history, the chat export and the audit log (`conversation.message_sent`). Linking or
  changing a catalogue is audited as `channel.catalog_updated`.

## Consequences

- The picker shows the first 250 products of a catalogue; larger catalogues need search in
  Commerce Manager or a later paging step.
- The product list and commerce settings are read from Meta each time the picker opens (cached
  for 5 minutes in the browser), so price changes in Commerce Manager show up without a sync.
- See docs/integrations/meta-whatsapp.md, "Catalogue and product messages", for what was checked
  in Meta's documentation and what still needs a live test.
