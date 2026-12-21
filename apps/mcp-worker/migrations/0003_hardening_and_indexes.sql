-- Skilltome hardening migration: consent audit trail, submission uniqueness, and missing lookup indexes
ALTER TABLE user ADD COLUMN terms_accepted_at INTEGER;
ALTER TABLE user ADD COLUMN legal_version TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_submissions_ability_id ON submissions (ability_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_submissions_repo_lower_path ON submissions (LOWER(repo), path);
CREATE UNIQUE INDEX IF NOT EXISTS idx_account_provider_account ON account (provider_id, account_id);
CREATE INDEX IF NOT EXISTS idx_verification_identifier ON verification (identifier);
CREATE INDEX IF NOT EXISTS idx_rate_limit_last_request ON rate_limit (last_request);
