-- Platform v2: Cloud orchestration, remote-mcp health probes, spend budget ledger, quota counters & scheduler runs
-- Additive zero-PII operational migration on Cloudflare D1 / SQLite (preserves 0001-0007 untouched).

CREATE TABLE IF NOT EXISTS remote_mcp_health (
  ability_id TEXT PRIMARY KEY,
  remote_url TEXT NOT NULL,
  mcp_namespace TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  first_failure_at INTEGER,
  last_ok_at INTEGER,
  last_checked_at INTEGER NOT NULL,
  last_status INTEGER,
  last_error TEXT,
  tls_host_verified INTEGER NOT NULL DEFAULT 1 CHECK (tls_host_verified IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_remote_mcp_health_failures
  ON remote_mcp_health (consecutive_failures, last_checked_at);

CREATE TABLE IF NOT EXISTS budget_ledger (
  period_key TEXT PRIMARY KEY,
  period_kind TEXT NOT NULL CHECK (period_kind IN ('day', 'month')),
  stage2_calls INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_usd REAL NOT NULL DEFAULT 0,
  soft_alert_sent INTEGER NOT NULL DEFAULT 0 CHECK (soft_alert_sent IN (0, 1)),
  hard_stop_triggered INTEGER NOT NULL DEFAULT 0 CHECK (hard_stop_triggered IN (0, 1)),
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS quota_counters (
  quota_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS scheduler_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cron_expr TEXT NOT NULL,
  job_kind TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'partial', 'error')),
  summary_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_scheduler_runs_job_started
  ON scheduler_runs (job_kind, started_at DESC);
