-- A photo or logo under each person's email signature (ADR 0065).
ALTER TABLE "mail_accounts"
  ADD COLUMN "signature_image" BYTEA,
  ADD COLUMN "signature_image_type" TEXT,
  ADD COLUMN "signature_image_width" INTEGER,
  ADD COLUMN "signature_image_height" INTEGER,
  ADD COLUMN "signature_image_size" INTEGER,
  ADD COLUMN "signature_image_updated_at" TIMESTAMPTZ(3);
