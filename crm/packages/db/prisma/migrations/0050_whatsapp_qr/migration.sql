-- ADR 0073: consultants' WhatsApp numbers linked by QR code (interim, unofficial linked device).
-- Expand only: one new column with a default and four new tables.

-- How a number is connected: `meta` (Cloud API, Embedded Signup) or `qr` (linked device).
ALTER TABLE channel_accounts ADD COLUMN link_method TEXT NOT NULL DEFAULT 'meta';
ALTER TABLE channel_accounts
  ADD CONSTRAINT channel_accounts_link_method_check CHECK (link_method IN ('meta', 'qr'));

-- One row per QR number: what staff want (`wanted`) and what the gateway reports (`status`).
CREATE TABLE whatsapp_qr_sessions (
  channel_account_id UUID NOT NULL,
  organization_id UUID NOT NULL,
  -- off, link (show a QR code), on (stay connected), unlink (log out and forget the keys)
  wanted TEXT NOT NULL DEFAULT 'off',
  -- Raised by staff actions; the gateway restarts the connection when it changes.
  revision INTEGER NOT NULL DEFAULT 0,
  -- connecting, qr, connected, reconnecting, expired, logged_out, restricted, wrong_phone,
  -- already_linked, unlinked
  status TEXT NOT NULL DEFAULT 'connecting',
  status_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  problem TEXT,
  -- The QR code's text, AES-256-GCM; anyone who can read it could link the phone elsewhere.
  qr_enc BYTEA,
  qr_expires_at TIMESTAMPTZ(3),
  -- The linked device's identity and keys, AES-256-GCM. Whoever holds them can read the chats.
  creds_enc BYTEA,
  -- The phone's number, digits only. Kept after unlinking so the same phone gets its chats back.
  wa_id TEXT,
  daily_cap INTEGER,
  last_connected_at TIMESTAMPTZ(3),
  -- The next cold message may not go out before this (the random 30-90 second gap).
  next_paced_at TIMESTAMPTZ(3),
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT whatsapp_qr_sessions_pkey PRIMARY KEY (channel_account_id),
  CONSTRAINT whatsapp_qr_sessions_channel_account_id_fkey FOREIGN KEY (channel_account_id)
    REFERENCES channel_accounts (id) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT whatsapp_qr_sessions_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES organizations (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT whatsapp_qr_sessions_daily_cap_check CHECK (daily_cap BETWEEN 1 AND 100)
);
CREATE INDEX whatsapp_qr_sessions_organization_id_idx ON whatsapp_qr_sessions (organization_id);
CREATE INDEX whatsapp_qr_sessions_wanted_idx ON whatsapp_qr_sessions (wanted);
-- A phone is linked only once in a business at a time.
CREATE UNIQUE INDEX whatsapp_qr_sessions_live_phone_key
  ON whatsapp_qr_sessions (organization_id, wa_id) WHERE wa_id IS NOT NULL AND wanted = 'on';

-- The Signal encryption keys of a linked device, one row per key, each AES-256-GCM.
CREATE TABLE whatsapp_qr_keys (
  channel_account_id UUID NOT NULL,
  type TEXT NOT NULL,
  key_id TEXT NOT NULL,
  value_enc BYTEA NOT NULL,
  updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT whatsapp_qr_keys_pkey PRIMARY KEY (channel_account_id, type, key_id),
  CONSTRAINT whatsapp_qr_keys_channel_account_id_fkey FOREIGN KEY (channel_account_id)
    REFERENCES whatsapp_qr_sessions (channel_account_id) ON DELETE CASCADE ON UPDATE CASCADE
);

-- Every message sent from the CRM on a QR number: the queue, the daily count and the sending log.
CREATE TABLE whatsapp_qr_sends (
  -- The message's own id.
  id UUID NOT NULL,
  message_created_at TIMESTAMPTZ(3) NOT NULL,
  organization_id UUID NOT NULL,
  channel_account_id UUID NOT NULL,
  conversation_id UUID NOT NULL,
  contact_id UUID NOT NULL,
  sent_by_user_id UUID,
  api_key_id UUID,
  -- Cold or bulk: waits the random gap and must not repeat the same text to many people.
  paced BOOLEAN NOT NULL,
  -- sha256 of the normalised text or file; spots the same message going to many people.
  fingerprint TEXT NOT NULL,
  -- queued, sending, sent, failed
  status TEXT NOT NULL DEFAULT 'queued',
  error TEXT,
  attempted_at TIMESTAMPTZ(3),
  sent_at TIMESTAMPTZ(3),
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT whatsapp_qr_sends_pkey PRIMARY KEY (id),
  CONSTRAINT whatsapp_qr_sends_channel_account_id_fkey FOREIGN KEY (channel_account_id)
    REFERENCES whatsapp_qr_sessions (channel_account_id) ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX whatsapp_qr_sends_channel_account_id_created_at_idx
  ON whatsapp_qr_sends (channel_account_id, created_at DESC);
CREATE INDEX whatsapp_qr_sends_organization_id_created_at_idx
  ON whatsapp_qr_sends (organization_id, created_at DESC);
CREATE INDEX whatsapp_qr_sends_waiting_idx
  ON whatsapp_qr_sends (status, created_at) WHERE status IN ('queued', 'sending');

-- Customers who wrote STOP. Nothing goes to them on any QR number of the business until START.
CREATE TABLE whatsapp_opt_outs (
  organization_id UUID NOT NULL,
  contact_id UUID NOT NULL,
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT whatsapp_opt_outs_pkey PRIMARY KEY (organization_id, contact_id),
  CONSTRAINT whatsapp_opt_outs_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES organizations (id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT whatsapp_opt_outs_contact_id_fkey FOREIGN KEY (contact_id)
    REFERENCES contacts (id) ON DELETE CASCADE ON UPDATE CASCADE
);
