-- Platform v2: Runtime 5-state ability lifecycle overrides, kill switch, and discovery/dedup state
-- Additive migration on Cloudflare D1 / SQLite (preserves all 0001-0006 tables untouched).

CREATE TABLE IF NOT EXISTS ability_lifecycle (
  ability_id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('active', 'drift-hold', 'quarantined', 'tombstoned', 'removed')),
  reason TEXT,
  effective_at INTEGER NOT NULL,
  superseded_by TEXT,
  held_commit TEXT,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ability_lifecycle_state ON ability_lifecycle (state);

CREATE TABLE IF NOT EXISTS runtime_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO runtime_config (key, value, updated_at)
VALUES ('auto_merge_enabled', '0', 0);

CREATE TABLE IF NOT EXISTS canonical_aliases (
  alias_key TEXT PRIMARY KEY,
  canonical_id TEXT NOT NULL,
  source_tier INTEGER NOT NULL DEFAULT 4,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_canonical_aliases_canonical_id ON canonical_aliases (canonical_id);

CREATE TABLE IF NOT EXISTS seen_repos (
  canonical_key TEXT PRIMARY KEY,
  repo_id INTEGER,
  repo TEXT NOT NULL,
  last_commit TEXT,
  stars INTEGER NOT NULL DEFAULT 0,
  velocity_7d INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'discovered'
);

CREATE INDEX IF NOT EXISTS idx_seen_repos_status ON seen_repos (status);
