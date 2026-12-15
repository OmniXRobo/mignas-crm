-- ADR 0057: when Check connection last passed for a social account. Additive, nullable: existing
-- rows, tokens, conversations and scheduled posts are untouched.
ALTER TABLE "social_accounts" ADD COLUMN "verified_at" TIMESTAMPTZ(3);
