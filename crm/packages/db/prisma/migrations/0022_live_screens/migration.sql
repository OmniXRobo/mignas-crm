-- Live MT5 screens (owner, 2026-10-10): a live feed can carry one of our MT5 accounts. The MT5
-- server agent runs that account in its own MetaTrader on our server and films the screen for
-- the client dashboard. Only the Founder sets the account; the password is AES-256-GCM.
ALTER TABLE "live_feeds"
    ADD COLUMN "mt5_login" TEXT,
    ADD COLUMN "mt5_server" TEXT,
    ADD COLUMN "mt5_password_enc" BYTEA,
    ADD COLUMN "mt5_password_kind" TEXT,
    ADD COLUMN "screen_symbol" TEXT NOT NULL DEFAULT 'XAUUSD',
    ADD COLUMN "screen_slot" INTEGER,
    ADD COLUMN "screen_version" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "screen_status" TEXT,
    ADD COLUMN "screen_seen_at" TIMESTAMPTZ(3);
