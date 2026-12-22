-- Persistent OAuth 2.1 token families, concurrent refresh leeway, and mid-refresh grace window
-- Additive migration on Cloudflare D1 / SQLite (safe to apply before Worker rollout).

ALTER TABLE oauth_tokens ADD COLUMN family_id TEXT;
ALTER TABLE oauth_tokens ADD COLUMN rotated_at INTEGER;
ALTER TABLE oauth_tokens ADD COLUMN leeway_uses INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_oauth_tokens_family_id ON oauth_tokens (family_id);
