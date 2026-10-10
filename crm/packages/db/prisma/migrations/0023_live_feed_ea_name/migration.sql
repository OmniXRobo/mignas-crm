-- Which EA runs on a live feed's account (owner, 2026-10-10). Shown to clients on the live
-- dashboard; Owners and the Founder change it when they swap the EA on that account.
ALTER TABLE "live_feeds" ADD COLUMN "ea_name" TEXT;
