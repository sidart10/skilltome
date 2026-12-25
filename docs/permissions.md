# Skilltome Permissions & Data-Isolation Matrix

Static access-control baseline for `apps/mcp-worker`, `apps/web`, and Cloudflare D1 (`skilltome-db`). For runtime journeys see [docs/flows.md](flows.md).

## 1. Actors & Credential Sources

| Actor | Credential | Accepted Where | How Verified |
|---|---|---|---|
| **Anonymous** | None | Public pages, public REST routes, `POST /mcp` public tools | Public access; IP-bucketed rate limits on mutating/DCR endpoints (`telemetry.js`). |
| **Browser session** | `__Secure-better-auth.session_token` cookie + trusted `Origin` | All session routes, `POST /mcp`, `POST /mcp/personal`, `/api/v1/kit*`, `/api/v1/me` | Better Auth `auth.api.getSession` (`auth.js:214`) + `isTrustedCookieMutation` (`worker.js:270`). `90d` sliding expiry. |
| **Personal MCP token** | `Authorization: Bearer st_live_...` | `POST /mcp`, `POST /mcp/personal`, `GET /api/v1/me` (omits `email`), `GET /api/v1/kit`, `POST /api/v1/kit/items`, `DELETE /api/v1/kit/items/:id`, `POST /api/v1/kit/merge` | SHA-256 hash lookup in `mcp_tokens` (`revoked_at IS NULL`). |
| **OAuth 2.1 access token** | `Authorization: Bearer st_oauth_...` | **`/mcp` and `/mcp/personal` ONLY** (`allowOAuth: true`) | SHA-256 hash lookup in `oauth_tokens` (`verifyOAuthAccessToken`, `oauth.js:1129`) + exact `resource` audience match + scope check (`kit:read` / `kit:write`). Strictly rejected (`401`/`403`) on every REST `/api/v1/*` route. |
| **Admin bearer token** | `Authorization: Bearer <ADMIN_API_TOKEN>` | `/api/v1/admin/*` ONLY | Constant-time SHA-256 compare (`worker.js:145-174`); rejects `st_live_` / `st_oauth_` prefixes. Fails closed (`503`) if `<24` chars. |
| **Cloudflare Cron** | Worker `scheduled` trigger | `handleCronTrigger` (`scheduler.js:729`) | Internal platform trigger; no HTTP endpoint. |
| **GitHub Actions CI** | Repo secrets / OIDC (`id-token: write` on `main`) | `discover-catalog.yml`, `release.yml`, `ingest-submission.yml` | Least-privilege job permissions; `inspect-pr.yml` excluded from OIDC. |

## 2. Resource × Operation × Actor Matrix

| Endpoint / Tool | Anon | Session (+CSRF) | `st_live_` | `st_oauth_` | Admin |
|---|---|---|---|---|---|
| `GET/HEAD /health`, `/api/v1/auth/providers`, `/api/v1/catalog.json`, `/api/v1/lifecycle`, `/api/v1/tombstones`, `/api/v1/search`, `/api/v1/kits*`, `/api/v1/telemetry/trending`, `/api/v1/abilities/:id.json`, `/bundles/*`, `/s/:id`, `/ability/:id` | Allow | Allow | Allow | Allow (public) | Allow |
| `POST /api/v1/telemetry/event` | Allow (RL; `DNT:1`→`204`) | Allow | Allow | Allow | Allow |
| `/.well-known/*`, `POST /oauth/register`, `GET /oauth/authorize`, `POST /oauth/token`, `POST /oauth/revoke` | Allow (RL / PKCE / client auth) | Allow | Allow | Allow | Allow |
| `GET /api/v1/me` | `401` | Allow (with `email`) | Allow (no `email`) | Deny (`401`) | Deny |
| `GET /api/v1/kit`, `POST /api/v1/kit/items`, `DELETE /api/v1/kit/items/:id`, `POST /api/v1/kit/merge` | `401` | Allow (owner) | Allow (owner) | Deny (`401`) | Deny |
| `PATCH /api/v1/kit` (name / `is_public`) | `401` | Allow (owner) | `403` | Deny (`401`) | Deny |
| `GET/POST /api/v1/tokens`, `DELETE /api/v1/tokens/:id` | `401` | Allow (owner) | `403` | Deny (`401`) | Deny |
| `GET /api/v1/oauth/context`, `POST /api/v1/oauth/approve`, `GET /api/v1/oauth/grants`, `DELETE /api/v1/oauth/grants/:id` | `401` | Allow (owner) | `403` | Deny (`401`) | Deny |
| `POST /api/v1/account/consent`, `DELETE /api/v1/account` | `401` | Allow (owner) | `403` | Deny (`401`) | Deny |
| `POST /api/v1/submissions` | `401` (+ `fallbackIssueUrl` if valid) | Allow (RL `5/hr` user, owner) | `403` | Deny (`401`) | Deny |
| `GET /api/v1/submissions` | `401` | Allow (owner) | `403` | Deny (`401`) | Deny |
| `/api/v1/admin/*` (`config/auto-merge`, `lifecycle`, `budget`, `quota/consume`, `catalog/sync`) | `401` | `401` | `401` | `401` | Allow |
| `POST /mcp` — 5 public tools (`search_abilities`, `inspect_ability`, `list_categories`, `get_install_guide`, `load_ability`) | Allow | Allow | Allow | Allow | Allow |
| `POST /mcp`, `POST /mcp/personal` — `get_my_kit` | `isError` / `401` (`/mcp/personal`) | Allow (owner) | Allow (owner) | Allow (`kit:read` + audience) | Deny |
| `POST /mcp`, `POST /mcp/personal` — `save_to_kit`, `remove_from_kit` | `isError` / `401` (`/mcp/personal`) | Allow (owner) | Allow (owner) | Allow (`kit:write` + audience) | Deny |

> **Hard prohibitions held in code (`apps/mcp-worker/src/mcp.js`):** MCP tools never delete accounts, read user emails, create/list/revoke `st_live_` tokens or OAuth grants, submit repos, open GitHub issues, or run code on the caller's machine.

## 3. D1 Table Ownership & Isolation (25 Tables, Migrations `0001`–`0009`)

Cloudflare D1 is SQLite and has **no database-enforced RLS**. Isolation is strictly code-enforced via parameterized `WHERE user_id = ?` (or `kit_id` derived from `user_id`) queries.

| Table (Migration) | Data Class | Isolation / Enforcement |
|---|---|---|
| `user` (`0002`, `0003`) | Personal (email, name, avatar, consent) | Better Auth + `worker.js` (`WHERE id = ?` on consent & delete). |
| `session` (`0002`) | Auth (token, IP, UA, expiry) | Better Auth; `ON DELETE CASCADE` from `user`; purged daily. |
| `account` (`0002`, `0003`) | Auth (provider ID, encrypted tokens) | Better Auth; `ON DELETE CASCADE` from `user`. |
| `verification` (`0002`, `0003`) | Auth (PKCE/OAuth state) | Better Auth; purged daily after expiry. |
| `rate_limit` (`0002`, `0003`) | Operational (HMAC bucketed keys) | Server-only (`telemetry.js`); purged daily >24h. |
| `kits` (`0002`) | User-owned (`user_id UNIQUE`, `is_public`) | Code-enforced `WHERE user_id = ?` (`kits.js`); public read only when `is_public = 1`. |
| `kit_items` (`0002`) | User-owned (via `kit_id`) | Cascades from `kits`; code-enforced ownership in `kits.js`. |
| `mcp_tokens` (`0002`) | User-owned (prefix + SHA-256 hash) | Code-enforced `WHERE user_id = ?` (`tokens.js`); raw tokens never stored. |
| `submissions` (`0002`, `0003`, `0004`) | User-linked (`ON DELETE SET NULL`) | `GET` filters `WHERE user_id = ?`; `DELETE /api/v1/account` deletes user's rows (`worker.js`). Partial unique indexes apply only to `queued`/`issue_opened`. |
| `oauth_clients` (`0005`) | Client metadata (optional hashed secret) | Server-only (`oauth.js`); unused DCR clients purged after 7d / 365d. |
| `oauth_codes` (`0005`) | Auth (hashed PKCE code, `5m` TTL) | Single-use consume; cascades from `user`; purged daily. |
| `oauth_tokens` (`0005`, `0006`) | Auth (hashed tokens, `family_id`, `rotated_at`, `leeway_uses`) | Code-enforced `WHERE user_id = ?` on grant list/revoke (`oauth.js:1206-1248`). |
| `mcp_call_logs` (`0005`) | Diagnostics (no args/content/email/IP/tokens) | Server-only; deleted on `DELETE /api/v1/account`; purged daily >90d. |
| `telemetry_events` (`0001`) | Legacy anonymous (zero PII) | Server-only; no longer written; purged daily >30d. |
| `telemetry_daily` (`0001`) | Public aggregate counts (zero PII) | Server-only writes; public read via `/api/v1/telemetry/trending`. |
| `ability_lifecycle` (`0007`) | Public catalog ops | Admin-only writes (`/api/v1/admin/lifecycle/:id`) + Cron `drift-hold` transitions. |
| `runtime_config` (`0007`) | Internal flags (`auto_merge_enabled`) | Admin-only writes (`/api/v1/admin/config/auto-merge`). |
| `canonical_aliases` (`0007`) | Public redirect graph | Server-only reads (`tombstones.js`) with 8-hop cycle guard. |
| `seen_repos` (`0007`) | Discovery metadata (public GitHub repos) | Internal discovery/admin use; zero PII. |
| `remote_mcp_health` (`0008`) | Endpoint health probe state | Cron-only writes (`scheduler.js`); zero PII. |
| `budget_ledger` (`0008`) | Spend circuit breaker ledger | Admin-only read/write (`/api/v1/admin/budget*`). |
| `quota_counters` (`0008`) | Daily quota counters (e.g. `skillsmp`) | Admin/Cron writes (`scheduler.js`); purged daily. |
| `scheduler_runs` (`0008`) | Cron execution audit log | Cron-only writes (`scheduler.js`); pruned on cleanup. |
| `abilities_mirror` (`0009`) | Phase B catalog mirror (public) | Admin-only sync (`/api/v1/admin/catalog/sync`); gated OFF. |
| `abilities_fts` (`0009`) | Phase B FTS5 virtual table (public) | Synced with `abilities_mirror`; gated OFF (`ENABLE_D1_FTS_SEARCH`). |
