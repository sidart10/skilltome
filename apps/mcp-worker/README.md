# @skilltome/mcp-worker

Stateless Cloudflare Worker (`skilltome-mcp-worker`) hosted on **`https://mcp.skilltome.xyz`** with `nodejs_compat` and Cloudflare D1 (`skilltome-db`, binding `TELEMETRY_DB`).

More than just the MCP server, this Worker is the entire backend for `skilltome.xyz`: Better Auth OAuth sign-in, OAuth 2.1 DCR/CIMD authorization server, Cloud My Kit & curated Starter Kits API, revocable `st_live_` tokens, `/submit` → GitHub Issue intake, anonymous telemetry/trending, 5-state lifecycle quarantine/tombstones, admin controls, and 4 scheduled Cron orchestrators.

Catalog JSON is fetched from `CATALOG_URL` (`https://skilltome.xyz/api/v1/catalog.json`) and cached in isolate memory for `120s` (lifecycle overrides cached `15s`).

## Source Module Map (`src/` — 15 files)

| Module | Responsibility |
|---|---|
| `src/worker.js` | HTTP router, CORS/CSRF/security headers, `ADMIN_API_TOKEN` constant-time check, private/public route guards, Cron entrypoint. |
| `src/mcp.js` | Stateless Streamable HTTP MCP handler (`2025-11-25`, `2025-06-18`, `2025-03-26`), 8 tool definitions, `load_ability` fetch (`redirect: 'manual'`), zero-PII `mcp_call_logs`. |
| `src/auth.js` | Per-request Better Auth factory (Drizzle D1 adapter), GitHub/Google OAuth (`90d` sliding sessions), origin allowlist, `st_live_` token generator/SHA-256 helper. |
| `src/oauth.js` | OAuth 2.1 AS & PRM metadata, RFC 7591 DCR, SSRF-guarded CIMD metadata fetch, PKCE S256, `30s` refresh leeway / `60s` access grace, family revocation. |
| `src/kits.js` | Cloud My Kit CRUD, guest-to-cloud merge, private-by-default visibility, curated Starter Kit lookups (`@skilltome/schema`). |
| `src/tokens.js` | Revocable `st_live_` token mint (`MAX_ACTIVE_TOKENS = 10` atomic insert), list (metadata only), and revoke. |
| `src/submissions.js` | `/submit` payload canonicalization, schema/SPDX/dedup validation, D1 insert, GitHub Issue creation (`GITHUB_SUBMISSIONS_TOKEN`), fallback URL builder. |
| `src/telemetry.js` | Zero-PII `telemetry_daily` ingestion (`DNT: 1` → `204`), trending query, in-memory & durable D1 fixed-window HMAC rate limiters. |
| `src/lifecycle.js` | 5-state lifecycle resolution (`active`, `drift-hold`, `quarantined`, `tombstoned`, `removed`), cache, and `auto_merge_enabled` toggle. |
| `src/tombstones.js` | Dynamic `canonical_aliases` & `supersededBy` redirect resolution (8-hop cycle guard) and paginated `/api/v1/tombstones` + HTML notice CSP. |
| `src/scheduler.js` | 4 Cron triggers (`cleanup`, `official_sync`, `viral_scout`, `deep_audit`), `remote-mcp` health probes, D1 quotas, `budget_ledger`, GitHub `workflow_dispatch`, `dispatchCriticalAlert`. |
| `src/catalog-fts.js` | Phase B (gated OFF): D1 SQLite FTS5 mirror sync & BM25 search (`ENABLE_D1_FTS_SEARCH`). |
| `src/r2-bundles.js` | Phase B (gated OFF): single-archive R2 bundle serving (`ENABLE_R2_BUNDLES`, `BUNDLES_BUCKET`). |
| `src/db-schema.js` | Drizzle SQLite schema definitions for Better Auth tables (`user`, `session`, `account`, `verification`, `rate_limit`). |
| `src/index.js` | Package re-exports for tests and programmatic consumers. |

## D1 Migrations (`migrations/` — 9 files, 25 tables)

| Migration | Schema Added |
|---|---|
| `0001_telemetry.sql` | `telemetry_events`, `telemetry_daily` |
| `0002_auth_kits_submissions.sql` | `user`, `session`, `account`, `verification`, `rate_limit`, `kits`, `kit_items`, `mcp_tokens`, `submissions` |
| `0003_hardening_and_indexes.sql` | `user.terms_accepted_at` / `legal_version`, unique submission & account indexes |
| `0004_partial_submission_indexes.sql` | Partial unique indexes on `submissions` (`queued`, `issue_opened`) |
| `0005_mcp_oauth_and_logs.sql` | `oauth_clients`, `oauth_codes`, `oauth_tokens`, `mcp_call_logs` |
| `0006_persistent_auth.sql` | `oauth_tokens.{family_id,rotated_at,leeway_uses}` + family index |
| `0007_lifecycle_and_discovery.sql` | `ability_lifecycle`, `runtime_config`, `canonical_aliases`, `seen_repos` |
| `0008_orchestration_and_budgets.sql` | `remote_mcp_health`, `budget_ledger`, `quota_counters`, `scheduler_runs` |
| `0009_catalog_fts5.sql` | `abilities_mirror`, `abilities_fts` (Phase B virtual FTS5 table — gated OFF) |

## Local Development

Use the installed `wrangler` binary (never `npx wrangler`):

```bash
cp apps/mcp-worker/.dev.vars.example apps/mcp-worker/.dev.vars
# Set a random local BETTER_AUTH_SECRET in apps/mcp-worker/.dev.vars
npm run db:migrate:local -w @skilltome/mcp-worker
npm run dev -w @skilltome/mcp-worker          # http://127.0.0.1:8787
npm test -w @skilltome/mcp-worker             # 6 test suites
```

## Quick `curl` Smoke Checks (Local)

```bash
curl -sS http://127.0.0.1:8787/health
curl -sS http://127.0.0.1:8787/api/v1/auth/providers
curl -sS http://127.0.0.1:8787/.well-known/oauth-authorization-server
curl -sS -i -X POST http://127.0.0.1:8787/mcp/personal -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"ping"}'   # expect 401 + WWW-Authenticate
curl -sS -X POST http://127.0.0.1:8787/mcp -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Related Documentation

- Wire contract & all 8 MCP tools: [`docs/mcp-contract.md`](../../docs/mcp-contract.md)
- Client verification matrix: [`docs/mcp-distribution.md`](../../docs/mcp-distribution.md)
- Load-bearing flows: [`docs/flows.md`](../../docs/flows.md)
- Access matrix & D1 isolation: [`docs/permissions.md`](../../docs/permissions.md)
- Env vars & secrets: [`docs/variables.md`](../../docs/variables.md)
- Cron schedules & alerts: [`docs/cron.md`](../../docs/cron.md) · [`docs/emails.md`](../../docs/emails.md)
- Scoped coding rules: [`.agents/rules/mcp-worker.md`](../../.agents/rules/mcp-worker.md)
