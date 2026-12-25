# Skilltome MCP & API Contract

Last updated: 2026-12-24

## Product Shape & Locked Decisions
- **Individual-user catalog + cloud Kit:** One personal Kit per user (`kits.user_id UNIQUE`), Private by default (`is_public = 0`). Zero B2B organizations or billing.
- **Dual MCP endpoints (Cloudflare Worker `https://mcp.skilltome.xyz`):**
  - `POST /mcp` — **Public + optional auth.** Answers `initialize`, `ping`, `tools/list`, and the 5 public catalog tools without sign-in. Accepts `Bearer st_live_...` or `Bearer st_oauth_...` (with `resource = https://mcp.skilltome.xyz/mcp`) for personal Kit tools; rejects invalid bearer headers with HTTP `401` + `WWW-Authenticate`.
  - `POST /mcp/personal` — **OAuth-first authenticated endpoint.** Every `POST` and `GET` requires a valid `st_oauth_...` (audience `https://mcp.skilltome.xyz/mcp/personal`), `st_live_...` token, or trusted-origin Better Auth session cookie. Unauthenticated requests return HTTP `401` + `WWW-Authenticate: Bearer resource_metadata="https://mcp.skilltome.xyz/.well-known/oauth-protected-resource/mcp/personal"`.
- **Reopen trigger:** Public catalog stays anonymous on `/mcp` to preserve zero-friction discovery. If a target directory requires separate hosts or disables mixed auth on `/mcp`, list `https://mcp.skilltome.xyz/mcp/personal` (pure OAuth 2.1).
- **Transport:** Stateless Streamable HTTP (`2025-11-25`, `2025-06-18`, `2025-03-26`). JSON responses only (no SSE streams on `GET`, no sessions, no JSON-RPC batch arrays). `DELETE`, `PUT`, `PATCH`, and `GET /mcp` with `Accept: text/event-stream` return `405` with `Allow: POST, OPTIONS`; `GET /mcp/personal` returns `401` when unauthenticated and `405` when authenticated. `HEAD /mcp` returns `404`. `params._meta` is accepted on every request; tool `arguments` are validated strictly.

## What MCP Tools Must Never Do (Held in Code)
1. Delete accounts or user records.
2. Read user email addresses or upstream OAuth tokens.
3. Mint, list, or revoke `st_live_` tokens or OAuth 2.1 grants.
4. Submit repositories to the Skilltome queue or open GitHub issues.
5. Execute code on the caller's machine.

OAuth 2.1 access tokens (`st_oauth_...`) are strictly refused on all REST `/api/v1/*` routes (`allowOAuth` is enabled only on `/mcp` and `/mcp/personal`).

## MCP Tools

| Tool | Auth / Scope | Read-Only | Destructive | Input Arguments | Notes |
|---|---|---|---|---|---|
| `search_abilities` | Public (`noauth`) | Yes | No | `query?`, `category?`, `type?`, `platform?`, `limit?` (1–50, default 10) | Plain-language `query` matched per word (common synonyms included), most relevant first (closest matches when nothing has every word); filters combine with AND; source of `id` values |
| `inspect_ability` | Public (`noauth`) | Yes | No | `id` | Returns provenance, license, scores, compatibility, download URLs |
| `list_categories` | Public (`noauth`) | Yes | No | `type?` | Live category slugs and counts |
| `get_install_guide` | Public (`noauth`) | Yes | No | `id`, `platform?` (default `claude-code`) | Plain in-app steps and MCP setup (no terminal commands) |
| `load_ability` | Public (`noauth`) | Yes | No | `id` | Returns raw `SKILL.md`/`ROUTINE.md`/`AGENT.md`/`PROFILE.md` instructions from `/s/<id>` with `contentKind: "instructions"`; abilities with no single instruction file return `contentKind: "overview"` plus a `nextStep` pointing at `get_install_guide`; refuses `quarantined`, `tombstoned`, and `removed` items |
| `get_my_kit` | `kit:read` or `st_live_` | Yes | No | `platform?` | Preserves saved `abilityIds` with `itemStatuses`; appends empty-Kit guidance when empty |
| `save_to_kit` | `kit:write` or `st_live_` | No | No | `id` | Idempotent add; rejects unknown ability ids |
| `remove_from_kit` | `kit:write` or `st_live_` | No | Yes | `id` | Removes item from saved Kit |

## Persistent Sessions & Zero-Drop OAuth 2.1
- **Browser sessions (Better Auth):** 90-day idle expiry (`SESSION_EXPIRES_IN_SEC = 7776000`) refreshed daily on activity (`SESSION_UPDATE_AGE_SEC = 86400`). `resolveAuthenticatedUser` calls `auth.api.getSession({ headers, returnHeaders: true })` and forwards every slid `Set-Cookie` header back through the Worker response pipeline.
- **OAuth 2.1 tokens:** 24-hour access tokens + **90-day sliding idle refresh tokens** (each valid rotation extends `refresh_expires_at` to `now + 90d`).
- **Concurrent refresh leeway:** Re-presenting a just-rotated refresh token within **30 seconds** (up to **3** retries) issues a sibling pair in the same `family_id` without killing active sessions — prevents Wi-Fi drops and parallel tool calls from logging users out. Replays after 30s or past 3 retries revoke only that device's `family_id` (other devices stay connected).
- **Mid-refresh access grace window:** A rotated access token stays valid for **60 seconds** for in-flight tool calls. Explicit revocation (`POST /oauth/revoke` or `DELETE /api/v1/oauth/grants/:id`) clears `rotated_at = NULL` and kills the entire `family_id` immediately (zero grace window).
- **Transient D1 resilience:** Outages on `POST /oauth/token` and `POST /oauth/revoke` return HTTP `503` + `Retry-After: 5` + `{ error: 'temporarily_unavailable' }` (never `400 invalid_grant`). Frontend `fetchMe()` retries once after 500ms on network/5xx/429 and preserves active session state instead of flashing "Sign in".
- **Cleanup retention:** Revoked/rotated `oauth_tokens` are retained for 30 days (delayed replay detection); never-used DCR clients are purged after 7 days; previously granted clients with zero active tokens are kept for 365 days.

## Three Error Layers
- **HTTP layer:** `400 unsupported_protocol`, `401` (`WWW-Authenticate`), `403 insufficient_scope` (`WWW-Authenticate`), `405` (`Allow: POST, OPTIONS`), `413`, `415`, `429` (`Retry-After`), `503 authorization_unavailable` (never `401` on D1/verifier outage).
- **JSON-RPC layer:** `-32700` parse error, `-32600` invalid/batch request, `-32601` unknown method, `-32602` unknown tool / invalid arguments.
- **Tool layer:** HTTP `200`, `isError: true`, JSON error message in `content[0].text`, **no `structuredContent`**.

## OAuth 2.1 Discovery & Endpoints
- `GET /.well-known/oauth-protected-resource` (alias for `/mcp/personal`)
- `GET /.well-known/oauth-protected-resource/mcp`
- `GET /.well-known/oauth-protected-resource/mcp/personal`
- `GET /.well-known/oauth-authorization-server`
- `POST /oauth/register` (RFC 7591 DCR; durable limit 10/hr per IP + 200/day global)
- `GET /oauth/authorize` (validates client, exact redirect URI — allowing RFC 8252 §7.3 dynamic ephemeral port matching for registered HTTP loopback `redirect_uri`s — S256 PKCE, audience, scopes; redirects `302` to `https://skilltome.xyz/oauth/authorize`)
- `POST /oauth/token` (`authorization_code` with exact `redirect_uri` including port, S256 PKCE + single-use replay revocation; rotating `refresh_token`)
- `POST /oauth/revoke` (RFC 7009)
- Browser-session-only endpoints (CSRF checked): `GET /api/v1/oauth/context`, `POST /api/v1/oauth/approve`, `GET /api/v1/oauth/grants`, `DELETE /api/v1/oauth/grants/:id`
- Supports both **DCR** and **CIMD** (`https://` Client ID Metadata Documents with SSRF protection, `redirect: 'error'`, 5s timeout, 16 KB cap).

## Observability (`mcp_call_logs`)
Every request to `/mcp` and `/mcp/personal` (including refused calls) logs: timestamp, endpoint, HTTP method, JSON-RPC method, tool name, auth kind, account user id (never token id), sanitized client app label (never raw `User-Agent`), protocol version, HTTP status, outcome code, and duration (ms). Zero arguments, content, emails, raw tokens, client secrets, or IPs are stored. Purged daily after 90 days, and all account-linked rows are deleted on account deletion.

## REST Routes Summary
- Public: `GET/HEAD /health`, `GET /api/v1/catalog.json` (lifecycle-filtered), `GET /api/v1/lifecycle` (public non-active overrides; `removed` redacted), `GET /api/v1/tombstones` (paginated `limit`/`offset`, `removed` redacted), `GET /api/v1/search` (query/category/type/platform search; uses `catalog.json` by default or D1 SQLite FTS5 when `ENABLE_D1_FTS_SEARCH="true"`, returns `400` on invalid `type`), `GET /api/v1/abilities/:id.json` (`200` quarantined notice / `301` superseded / `410` removed/tombstoned), `GET /bundles/:file` (`410` suppressed / `301` superseded; optional R2 single-archive serving when `ENABLE_R2_BUNDLES="true"`), `GET /s/:id` (`text/plain; charset=utf-8` / `410` / `301`), `GET /ability/:id`, `GET /api/v1/kits`, `GET /api/v1/kits/:slug`, `POST /api/v1/telemetry/event`, `GET /api/v1/telemetry/trending` (lifecycle-filtered), `GET /api/v1/auth/providers`.
- Admin (`Authorization: Bearer <ADMIN_API_TOKEN>`, never `st_live_`, `st_oauth_`, or cookies): `GET/PUT /api/v1/admin/config/auto-merge` (default `0`/disabled), `GET /api/v1/admin/lifecycle`, `PUT /api/v1/admin/lifecycle/:id`, `GET /api/v1/admin/budget`, `POST /api/v1/admin/budget/record`, `POST /api/v1/admin/quota/consume`, `POST /api/v1/admin/catalog/sync` (syncs catalog into `0009_catalog_fts5.sql` tables `abilities_mirror` and `abilities_fts`; rejects empty wipes unless `allowEmpty: true`).
- Phase B flags (strictly OFF by default until `~1,000+` items and owner approval): `ENABLE_D1_FTS_SEARCH="true"` switches `/api/v1/search` and MCP `search_abilities`/`inspect_ability`/`list_categories` to D1 FTS5; `ENABLE_R2_BUNDLES="true"` serves `.skill`/`.zip` from a single canonical R2 `.zip` object via `BUNDLES_BUCKET`.
- *Routing note:* `apps/mcp-worker/wrangler.jsonc` mounts this Worker on custom domain `https://mcp.skilltome.xyz`, while `https://skilltome.xyz` is served statically by Cloudflare Pages.
- Session-only (CSRF checked, `st_live_` & `st_oauth_` denied): `PATCH /api/v1/kit`, `GET/POST /api/v1/tokens`, `DELETE /api/v1/tokens/:id`, `GET/POST /api/v1/submissions`, `POST /api/v1/account/consent`, `DELETE /api/v1/account`, `/api/v1/oauth/*`.
- Session or `st_live_` (never `st_oauth_`): `GET /api/v1/me` (omits `email` for `st_live_` tokens), `GET /api/v1/kit`, `POST /api/v1/kit/items`, `DELETE /api/v1/kit/items/:id`, `POST /api/v1/kit/merge`.
