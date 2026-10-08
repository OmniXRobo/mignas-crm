-- EA store: products, crypto payments, licences, MT5 accounts, live feed (ADR 0031).
-- CreateEnum
CREATE TYPE "ProductStatus" AS ENUM ('draft', 'active', 'archived');

-- CreateEnum
CREATE TYPE "PlanPeriod" AS ENUM ('monthly', 'yearly', 'lifetime');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('awaiting_payment', 'verifying', 'paid', 'rejected', 'cancelled');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('checking', 'confirmed', 'rejected');

-- CreateEnum
CREATE TYPE "LicenceStatus" AS ENUM ('active', 'expired', 'revoked');

-- AlterTable
ALTER TABLE "portal_accounts" ADD COLUMN     "country" TEXT,
ADD COLUMN     "phone_e164" TEXT;

-- CreateTable
CREATE TABLE "products" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "tagline" TEXT,
    "description" TEXT,
    "markets" TEXT,
    "status" "ProductStatus" NOT NULL DEFAULT 'draft',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "price_monthly" INTEGER,
    "price_yearly" INTEGER,
    "price_lifetime" INTEGER,
    "currency" CHAR(3) NOT NULL DEFAULT 'USD',
    "ib_free" BOOLEAN NOT NULL DEFAULT false,
    "install_guide" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_by" UUID,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_files" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "uploaded_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "product_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "crypto_wallets" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "network" TEXT NOT NULL,
    "asset" TEXT NOT NULL DEFAULT 'USDT',
    "address" TEXT NOT NULL,
    "label" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_by" UUID,

    CONSTRAINT "crypto_wallets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "portal_account_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "period" "PlanPeriod" NOT NULL,
    "amount_minor" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'USD',
    "status" "OrderStatus" NOT NULL DEFAULT 'awaiting_payment',
    "paid_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "portal_account_id" UUID NOT NULL,
    "wallet_id" UUID NOT NULL,
    "network" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "tx_hash" TEXT,
    "amount_minor" INTEGER NOT NULL,
    "received_minor" INTEGER,
    "receipt_key" TEXT,
    "receipt_name" TEXT,
    "receipt_mime" TEXT,
    "status" "PaymentStatus" NOT NULL DEFAULT 'checking',
    "check_note" TEXT,
    "check_attempts" INTEGER NOT NULL DEFAULT 0,
    "next_check_at" TIMESTAMPTZ(3),
    "verified_by" TEXT,
    "verified_by_id" UUID,
    "verified_at" TIMESTAMPTZ(3),
    "reject_reason" TEXT,
    "chain_data" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "licences" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "portal_account_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "order_id" UUID,
    "key_enc" BYTEA,
    "key_hash" TEXT NOT NULL,
    "key_prefix" TEXT NOT NULL,
    "legacy" BOOLEAN NOT NULL DEFAULT false,
    "period" "PlanPeriod",
    "source" TEXT NOT NULL,
    "status" "LicenceStatus" NOT NULL DEFAULT 'active',
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3),
    "account_login" TEXT,
    "trading_account_id" UUID,
    "issued_by_id" UUID,
    "revoked_at" TIMESTAMPTZ(3),
    "revoked_by_id" UUID,
    "revoke_reason" TEXT,
    "last_check_at" TIMESTAMPTZ(3),
    "last_check_account" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "licences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trading_accounts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "portal_account_id" UUID NOT NULL,
    "broker" TEXT NOT NULL,
    "server" TEXT NOT NULL,
    "login" TEXT NOT NULL,
    "password_enc" BYTEA NOT NULL,
    "ib_status" TEXT NOT NULL DEFAULT 'not_ib',
    "ib_note" TEXT,
    "ib_checked_at" TIMESTAMPTZ(3),
    "ib_checked_by_id" UUID,
    "product_id" UUID,
    "licence_id" UUID,
    "setup_status" TEXT NOT NULL DEFAULT 'none',
    "setup_note" TEXT,
    "agent_id" UUID,
    "last_heartbeat_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "trading_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ea_agents" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "last_seen_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "ea_agents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "live_feeds" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "snapshot" JSONB,
    "history" JSONB NOT NULL DEFAULT '[]',
    "updated_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "live_feeds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_settings" (
    "organization_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_by" UUID,

    CONSTRAINT "app_settings_pkey" PRIMARY KEY ("organization_id","key")
);

-- CreateIndex
CREATE INDEX "products_organization_id_status_sort_order_idx" ON "products"("organization_id", "status", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "products_organization_id_slug_key" ON "products"("organization_id", "slug");

-- CreateIndex
CREATE INDEX "product_files_product_id_kind_idx" ON "product_files"("product_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "crypto_wallets_organization_id_network_asset_address_key" ON "crypto_wallets"("organization_id", "network", "asset", "address");

-- CreateIndex
CREATE INDEX "orders_organization_id_status_created_at_idx" ON "orders"("organization_id", "status", "created_at" DESC);

-- CreateIndex
CREATE INDEX "orders_portal_account_id_created_at_idx" ON "orders"("portal_account_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "payments_status_next_check_at_idx" ON "payments"("status", "next_check_at");

-- CreateIndex
CREATE INDEX "payments_organization_id_status_created_at_idx" ON "payments"("organization_id", "status", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "payments_network_tx_hash_key" ON "payments"("network", "tx_hash");

-- CreateIndex
CREATE UNIQUE INDEX "licences_order_id_key" ON "licences"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "licences_key_hash_key" ON "licences"("key_hash");

-- CreateIndex
CREATE INDEX "licences_portal_account_id_status_idx" ON "licences"("portal_account_id", "status");

-- CreateIndex
CREATE INDEX "licences_organization_id_status_expires_at_idx" ON "licences"("organization_id", "status", "expires_at");

-- CreateIndex
CREATE INDEX "trading_accounts_setup_status_agent_id_idx" ON "trading_accounts"("setup_status", "agent_id");

-- CreateIndex
CREATE UNIQUE INDEX "trading_accounts_organization_id_server_login_key" ON "trading_accounts"("organization_id", "server", "login");

-- CreateIndex
CREATE UNIQUE INDEX "ea_agents_token_hash_key" ON "ea_agents"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "live_feeds_token_hash_key" ON "live_feeds"("token_hash");

-- AddForeignKey
ALTER TABLE "product_files" ADD CONSTRAINT "product_files_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_portal_account_id_fkey" FOREIGN KEY ("portal_account_id") REFERENCES "portal_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_wallet_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "crypto_wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licences" ADD CONSTRAINT "licences_portal_account_id_fkey" FOREIGN KEY ("portal_account_id") REFERENCES "portal_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licences" ADD CONSTRAINT "licences_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licences" ADD CONSTRAINT "licences_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trading_accounts" ADD CONSTRAINT "trading_accounts_portal_account_id_fkey" FOREIGN KEY ("portal_account_id") REFERENCES "portal_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

