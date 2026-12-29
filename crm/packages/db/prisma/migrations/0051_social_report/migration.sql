-- ADR 0074: social media report, publishing pauses that lift by themselves, overlap and
-- duplicate checks. Expand only: new nullable columns, columns with defaults and two new tables.

-- Pauses the CRM can lift itself (rate limits, repeated failures): when it tries again.
ALTER TABLE social_publishing_holds ADD COLUMN retry_at TIMESTAMPTZ(3);
-- Pauses open today that no longer need a person are tried again by the next protection sweep.
UPDATE social_publishing_holds SET retry_at = CURRENT_TIMESTAMP
  WHERE resolved_at IS NULL AND scope = 'account' AND kind IN ('rate_limit', 'failures');

ALTER TABLE social_post_targets
  ADD COLUMN not_before TIMESTAMPTZ(3),
  ADD COLUMN failure_kind TEXT,
  ADD COLUMN fingerprint TEXT;
CREATE INDEX social_post_targets_account_id_fingerprint_idx
  ON social_post_targets (account_id, fingerprint);
CREATE INDEX social_post_targets_organization_id_status_published_at_idx
  ON social_post_targets (organization_id, status, published_at);

ALTER TABLE social_schedules
  ADD COLUMN allow_duplicate BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN shifted_from TIMESTAMPTZ(3);
-- Schedules approved while long X captions became threads by themselves keep doing so.
UPDATE social_schedules
  SET provider_options =
    (CASE WHEN jsonb_typeof(provider_options) = 'object' THEN provider_options ELSE '{}'::jsonb END)
    || '{"longAsThread": true}'::jsonb
  WHERE status IN ('active', 'paused', 'awaiting_approval');
UPDATE social_posts
  SET provider_options =
    (CASE WHEN jsonb_typeof(provider_options) = 'object' THEN provider_options ELSE '{}'::jsonb END)
    || '{"longAsThread": true}'::jsonb
  WHERE status IN ('generating', 'awaiting_approval', 'scheduled', 'publishing');

ALTER TABLE social_accounts
  ADD COLUMN sign_in_expires_at TIMESTAMPTZ(3),
  ADD COLUMN expiry_notified_at TIMESTAMPTZ(3),
  ADD COLUMN metrics_synced_at TIMESTAMPTZ(3),
  ADD COLUMN metrics_tried_at TIMESTAMPTZ(3),
  ADD COLUMN metrics_error TEXT;

CREATE TABLE social_post_metrics (
  target_id UUID NOT NULL,
  organization_id UUID NOT NULL,
  account_id UUID NOT NULL,
  platform "SocialPlatform" NOT NULL,
  -- Null: the platform did not give this figure (the reason is in `unavailable`).
  views BIGINT,
  reach BIGINT,
  engagement BIGINT,
  likes BIGINT,
  comments BIGINT,
  shares BIGINT,
  saves BIGINT,
  clicks BIGINT,
  unavailable JSONB NOT NULL DEFAULT '{}',
  synced_at TIMESTAMPTZ(3),
  tried_at TIMESTAMPTZ(3) NOT NULL,
  error TEXT,
  CONSTRAINT social_post_metrics_pkey PRIMARY KEY (target_id),
  CONSTRAINT social_post_metrics_target_id_fkey FOREIGN KEY (target_id)
    REFERENCES social_post_targets (id) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT social_post_metrics_account_id_fkey FOREIGN KEY (account_id)
    REFERENCES social_accounts (id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX social_post_metrics_organization_id_idx ON social_post_metrics (organization_id);
CREATE INDEX social_post_metrics_account_id_idx ON social_post_metrics (account_id);

CREATE TABLE social_account_metrics_daily (
  account_id UUID NOT NULL,
  day DATE NOT NULL,
  organization_id UUID NOT NULL,
  followers BIGINT NOT NULL,
  synced_at TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT social_account_metrics_daily_pkey PRIMARY KEY (account_id, day),
  CONSTRAINT social_account_metrics_daily_account_id_fkey FOREIGN KEY (account_id)
    REFERENCES social_accounts (id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX social_account_metrics_daily_organization_id_day_idx
  ON social_account_metrics_daily (organization_id, day);

-- The report's own permission: everyone who works on social posts or accounts can already see
-- the results it sums up, so they get it, in seeded and custom roles alike.
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT DISTINCT p.role_id, 'social_report.read', 'all'::"Scope", false
FROM role_permissions p
WHERE p.permission_key IN ('social_post.create', 'social_post.approve', 'social_account.manage')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, permission_key, scope, approval)
SELECT r.id, 'social_report.read', 'all'::"Scope", false
FROM roles r
WHERE r.system AND r.key IN ('founder', 'owner')
ON CONFLICT DO NOTHING;
