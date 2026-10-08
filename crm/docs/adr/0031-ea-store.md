# ADR 0031: EA store, crypto payments and licences

Date: 2026-10-08 · Status: accepted

## Context

OmniX Global Ai sells Expert Advisors (MT5 trading robots). The owner's items 1, 5, 6, 7, 8 and
18: clients see the EAs with monthly, yearly and lifetime plans; pay in crypto only (scan a QR or
copy the address, pay, add the receipt, confirmed automatically on Tronscan / BscScan); then see
and copy their licence key with its expiry, the EA model, presets and a "How to install" .txt.
One client may hold every EA. An MT5 account opened and funded through our IB link gets the EA
free for that account only. Clients link a real MT5 account and we run the EA for them on our
Contabo MT5 server. The portal shows the company's own MT5 trading live.

CRM_2 stored licences only as a hash and prefix, so old keys cannot be shown again.

## Decision

**Catalogue.** `products` (prices in USD cents per plan, null = not offered; `ib_free`;
"How to install" text) and `product_files` (performance PDF, `.set` preset, `.ex5`/`.zip` EA,
picture) in private storage, virus-scanned. Signed-in clients see performance sheets and
pictures; presets and the EA file need an active licence for that EA. Owners and the Founder
edit the catalogue (`product.manage`); everyone on staff can read it.

**Checkout.** An order freezes the price. The client pays one of our wallets (USDT on Tron TRC20,
BNB Smart Chain BEP20 or Ethereum ERC20; the network is always named next to the address) and
gives the transaction id, a receipt picture, or both.

- With a transaction id, `@flydesk/store` reads it straight from the chain
  (docs/integrations/crypto-payments.md): only the official USDT contract's Transfer events to
  our address count; Tron must be solidified, BSC 15 and Ethereum 12 confirmations. It is checked
  at once and then by the worker every 15 s (20 s doubling to 10 min). A transfer is accepted
  when it was made no earlier than 15 minutes before the order and is at most 1% or USD 1 short
  (exchanges take fees out of withdrawals). A transaction id pays one order only
  (`unique(network, tx_hash)`).
- Anything the chain does not settle (short, wrong address, failed, not found after about 48
  hours, receipt only) waits for staff with the reason in words. Staff with `payment.verify`
  (Admins up) confirm, reject with a reason, or ask the chain again.
- Confirming locks the payment row, so the checker and a person can never issue twice.

**Licences.** Keys are `OMX-XXXXX-XXXXX-XXXXX-XXXXX` (Crockford base32, 100 bits), stored
AES-256-GCM encrypted (`licence.key`) so the client can copy theirs any time, plus a SHA-256 for
lookups and the first 9 characters for staff. Staff never see a full key. Paying again for the
same EA extends the current licence (same key, time added to what is left). Owners and the
Founder cancel licences (`license.revoke`); Admins issue them by hand and release one from its
MT5 account.

**EA check.** `POST /api/v1/licences/check {key, account, product}` (public, rate-limited,
docs/integrations/licence-check.md). A licence is tied to the first MT5 account that uses it.
Keys migrated from CRM_2 are matched on CRM_2's hash (`legacy`), so old EAs keep working; active
CRM_2 subscribers also get a new key with the same expiry so they can see and copy it.

**MT5 accounts and IB.** A client links broker, server, login and master password (encrypted,
`trading_account.password`), picks an EA, and says whether the account was opened through our
IB link. Staff (`trading_account.manage`) confirm IB accounts against the broker's IB portal;
that grants a lifetime IB licence for that one account. When the account is entitled to the EA,
it is queued for our MT5 server's agent (docs/integrations/mt5-agent.md), which authenticates
with a token made by the Founder (`integration.manage`), takes the job, starts the terminal and
reports back. A licence that ends stops the EA.

**Live dashboard.** The "OmniX Live Feed" EA on our own accounts posts snapshots with a token
(docs/integrations/mt5-live-feed.md); the portal shows balance, equity, open positions and a
week of equity points.

**Staff scope.** Store records follow the client's WhatsApp chat: Staff see clients whose chat
they hold, Team Leaders clients whose chat came in on their department's numbers, Admins and up
everyone. A portal account belongs to a chat through its contact or the same phone number.

**Sign-up.** Clients register themselves on the portal (name, email, WhatsApp number, country)
and sign in with an emailed code; the account joins their WhatsApp contact by phone number.

## Consequences

- Public blockchain endpoints work without keys; a free TronGrid key (server `.env`, never chat)
  avoids TronGrid's tight keyless limit.
- No automatic matching without a transaction id: a receipt alone always goes to staff.
- The MT5 agent and the live-feed EA are separate programs that run on Windows; they are shipped
  in `ea-tools/` with their own instructions.
