-- Phase B Scaling (~1,000+ items): D1 catalog mirror & SQLite FTS5 BM25 search
-- Additive migration on Cloudflare D1 / SQLite (preserves all 0001-0008 tables untouched).
-- Do NOT activate live D1 FTS5 routing until owner enables ENABLE_D1_FTS_SEARCH="true".

CREATE TABLE IF NOT EXISTS abilities_mirror (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  category TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT 'listed',
  craft_score INTEGER NOT NULL DEFAULT 0,
  display_name TEXT NOT NULL,
  tagline TEXT NOT NULL,
  repo TEXT NOT NULL DEFAULT '',
  vendor TEXT NOT NULL DEFAULT '',
  source_kind TEXT NOT NULL DEFAULT 'git',
  tags_json TEXT NOT NULL DEFAULT '[]',
  compat_json TEXT NOT NULL DEFAULT '{}',
  payload_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_abilities_mirror_type_cat ON abilities_mirror (type, category);
CREATE INDEX IF NOT EXISTS idx_abilities_mirror_tier_score ON abilities_mirror (tier, craft_score DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS abilities_fts USING fts5(
  id UNINDEXED,
  display_name,
  tagline,
  plain_summary,
  tags,
  category,
  repo,
  vendor,
  tokenize='porter unicode61'
);
