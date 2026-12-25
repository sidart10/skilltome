# Skilltome Scheduled Work & Cron Inventory

All recurring jobs across Cloudflare Workers (`apps/mcp-worker/wrangler.jsonc` + `apps/mcp-worker/src/scheduler.js`) and GitHub Actions (`.github/workflows/`).

## 1. Schedule Inventory

| Runner | Schedule (UTC) | Job / Workflow | Purpose | Secrets / Auth | Limits / Retry |
|---|---|---|---|---|---|
| Cloudflare Worker | `0 3 * * *` | `cleanup` (`handleCronTrigger`) | Purges expired `session` / `verification`, `rate_limit` (`>24h`), legacy `telemetry_events` (`>30d`), `mcp_call_logs` (`>90d`), expired `oauth_codes`, revoked/expired `oauth_tokens`, unused `oauth_clients` (`7d` never-used / `365d` idle), old `quota_counters` & `scheduler_runs`. | D1 `TELEMETRY_DB` binding only | Platform Cron execution; no HTTP trigger. |
| Cloudflare Worker | `17 4 * * *` | `official_sync` (`handleCronTrigger`) | Probes every `remote-mcp` endpoint (`runRemoteMcpHealthProbes`), updates `remote_mcp_health`, then dispatches `discover-catalog.yml` (`mode=official-sync`, `dry_run=false`, `max_new=15`). | `GITHUB_DISPATCH_TOKEN` (+ optional `GITHUB_ISSUES_TOKEN`) | `10s` probe/API timeouts; 3 consecutive failures move item to `drift-hold`. |
| Cloudflare Worker | `23 14 * * *` | `viral_scout` (`handleCronTrigger`) | Checks daily `skillsmp` quota in `quota_counters` (`<=50/day`), then dispatches `discover-catalog.yml` (`mode=viral-scout`, `dry_run=false`, `max_new=15`). | `GITHUB_DISPATCH_TOKEN` | Atomic D1 quota guard; skips cleanly if token absent. |
| Cloudflare Worker | `37 5 * * SUN` | `deep_audit` (`handleCronTrigger`) | Runs `remote-mcp` health probes, then dispatches `discover-catalog.yml` (`mode=deep-audit`, `dry_run=true`, `max_new=15`). | `GITHUB_DISPATCH_TOKEN` | Always `dry_run=true` (no auto-PR mutation). |
| GitHub Actions | `0 12 * * *` | `prod-smoke-test.yml` | Runs `scripts/smoke-test.mjs` against `https://skilltome.xyz` and `https://mcp.skilltome.xyz`. | None (`permissions: {}`) | Read-only check; manual `workflow_dispatch` also supported. |
| GitHub Actions | `0 13 * * 1` | `upstream-outdated.yml` | Checks pinned 40-char manifest SHAs against upstream HEADs (`check-outdated.js`) and updates the rolling drift issue. | `GITHUB_TOKEN` (`issues: write` job-level) | Updates rolling issue by marker comment (no duplicate issues). |

## 2. Idempotency & Safety Controls

- **Conditional SQL transitions (`scheduler.js`):** `runRemoteMcpHealthProbes` updates `ability_lifecycle` conditionally so automated `drift-hold` transitions cannot overwrite manual admin `quarantined` / `tombstoned` / `removed` overrides.
- **Atomic daily quotas:** `checkAndIncrementQuota` (`scheduler.js:56-91`) uses a single SQLite `INSERT ... ON CONFLICT ... WHERE count < ? RETURNING count` statement.
- **Alert deduplication:** `dispatchCriticalAlert` (`scheduler.js:395-505`) looks up open issues matching label + title before creating, updating existing rolling issues in place.
- **Spend circuit breakers & kill switch:** `discover-catalog.yml` enforces `$15/mo` soft alert, `$25/mo` hard stop (`budget_ledger` + Anthropic Console cap), `100` calls/day Stage 2 cap, and the dual `AUTO_MERGE_ENABLED` kill switch (GitHub repo var **and** D1 `runtime_config.auto_merge_enabled = '1'`).
- **Branch protection note:** Because `main` requires `1` approving review (`enforce_admins: true`), scheduled discovery PRs wait for a human review before merging.

## 3. Internal-Call Authentication

- **Worker → GitHub:** `GITHUB_DISPATCH_TOKEN` (fine-grained PAT scoped to `actions: write` and `issues: write` on `sidart10/skilltome`). Optional `GITHUB_ISSUES_TOKEN` separates issue alerts from dispatch.
- **GitHub Actions → Worker:** `SKILLTOME_ADMIN_TOKEN` matches Worker `ADMIN_API_TOKEN` for reading `auto_merge_enabled` (fails closed to `false` when unset).
- **GitHub Actions → Anthropic:** Keyless OIDC token exchange (`scripts/exchange-anthropic-oidc.mjs`, `id-token: write` on trusted `main` jobs only; auto-refreshed mid-run in `packages/inspector/src/stage2.js`).

## 4. Monitoring Last Runs

- **Worker Cron runs:** Query `scheduler_runs` (`cron_expr`, `job_kind`, `started_at`, `finished_at`, `status`, `summary_json`) via `wrangler d1 execute skilltome-db --remote --command "SELECT * FROM scheduler_runs ORDER BY id DESC LIMIT 20;"`.
- **GitHub Actions runs:** `gh run list --workflow discover-catalog.yml --limit 10` (or `prod-smoke-test.yml`, `upstream-outdated.yml`).
- **Note on missing tokens:** When `GITHUB_DISPATCH_TOKEN` is absent, Worker Cron records `skipped: true` rather than throwing, keeping probes and cleanup functional.
