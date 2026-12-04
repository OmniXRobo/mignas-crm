-- Each business's own Zoom or Google Meet account for making meeting links (ADR 0046).
CREATE TABLE "meeting_providers" (
    "organization_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "secret_enc" BYTEA NOT NULL,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "meeting_providers_pkey" PRIMARY KEY ("organization_id", "provider"),
    CONSTRAINT "meeting_providers_provider_check" CHECK ("provider" IN ('zoom', 'google_meet'))
);

ALTER TABLE "meeting_providers" ADD CONSTRAINT "meeting_providers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
