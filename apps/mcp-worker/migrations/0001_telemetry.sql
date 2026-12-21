-- Skilltome anonymous telemetry schema (Cloudflare D1 / SQLite)
-- Zero PII: no IP address, no user-agent, no email, no user or session identifier.

CREATE TABLE IF NOT EXISTS telemetry_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ability_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  platform TEXT NOT NULL,
  day TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_telemetry_events_day_ability
  ON telemetry_events (day, ability_id);

CREATE TABLE IF NOT EXISTS telemetry_daily (
  day TEXT NOT NULL,
  ability_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  platform TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, ability_id, event_type, platform)
);

CREATE INDEX IF NOT EXISTS idx_telemetry_daily_day_count
  ON telemetry_daily (day, count DESC);
