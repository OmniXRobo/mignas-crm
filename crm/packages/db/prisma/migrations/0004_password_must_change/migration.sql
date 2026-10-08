-- Accounts created with a one-time password (the seeded Founder) must choose their own at first sign-in.
ALTER TABLE "users" ADD COLUMN "password_must_change" BOOLEAN NOT NULL DEFAULT false;
