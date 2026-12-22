# Skilltome MCP & API Contract

Last updated: 2026-12-21

## Product Shape & Locked Decisions
- **Individual-user catalog + cloud Kit:** One personal Kit per user (`kits.user_id UNIQUE`), Private by default (`is_public = 0`). Zero B2B organizations or billing.
- **Dual MCP endpoints (Cloudflare Worker `https://mcp.skilltome.xyz`):**
  - `POST /mcp` — **Public + optional auth.** Answers `initialize`, `ping`, `tools/list`, and the 4 public catalog tools without sign-in. Accepts `Bearer st_live_...` or `Bearer st_oauth_...` (with `resource = https://mcp.skilltome.xyz/mcp`) for personal Kit tools; rejects invalid bearer headers with HTTP `401` + `WWW-Authenticate`.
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
| `search_abilities` | Public (`noauth`) | Yes | No | `query?`, `category?`, `type?`, `platform?`, `limit?` (1–50, default 10) | Filters combine with AND; source of `id` values |
| `inspect_ability` | Public (`noauth`) | Yes | No | `id` | Returns provenance, license, scores, compatibility, download URLs |
| `list_categories` | Public (`noauth`) | Yes | No | `type?` | Live category slugs and counts |
| `get_install_guide` | Public (`noauth`) | Yes | No | `id`, `platform?` (default `claude-code`) | Everyday, MCP, and CLI setup steps |
| `get_my_kit` | `kit:read` or `st_live_` | Yes | No | `platform?` | Appends empty-Kit guidance text item when Kit is empty |
| `save_to_kit` | `kit:write` or `st_live_` | No | No | `id` | Idempotent add; rejects unknown ability ids |
| `remove_from_kit` | `kit:write` or `st_live_` | No | Yes | `id` | Removes item from saved Kit |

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
- `GET /oauth/authorize` (validates client, exact redirect URI, S256 PKCE, audience, scopes; redirects `302` to `https://skilltome.xyz/oauth/authorize`)
- `POST /oauth/token` (`authorization_code` with S256 PKCE + single-use replay revocation; rotating `refresh_token`)
- `POST /oauth/revoke` (RFC 7009)
- Browser-session-only endpoints (CSRF checked): `GET /api/v1/oauth/context`, `POST /api/v1/oauth/approve`, `GET /api/v1/oauth/grants`, `DELETE /api/v1/oauth/grants/:id`
- Supports both **DCR** and **CIMD** (`https://` Client ID Metadata Documents with SSRF protection, `redirect: 'error'`, 5s timeout, 16 KB cap).

## Observability (`mcp_call_logs`)
Every request to `/mcp` and `/mcp/personal` (including refused calls) logs: timestamp, endpoint, HTTP method, JSON-RPC method, tool name, auth kind, account user id (never token id), sanitized client app label (never raw `User-Agent`), protocol version, HTTP status, outcome code, and duration (ms). Zero arguments, content, emails, raw tokens, client secrets, or IPs are stored. Purged daily after 90 days, and all account-linked rows are deleted on account deletion.

## REST Routes Summary
- Public: `GET/HEAD /health`, `GET /api/v1/catalog.json`, `GET /api/v1/kits`, `GET /api/v1/kits/:slug`, `POST /api/v1/telemetry/event`, `GET /api/v1/telemetry/trending`, `GET /api/v1/auth/providers`.
- Session-only (CSRF checked, `st_live_` & `st_oauth_` denied): `PATCH /api/v1/kit`, `GET/POST /api/v1/tokens`, `DELETE /api/v1/tokens/:id`, `GET/POST /api/v1/submissions`, `POST /api/v1/account/consent`, `DELETE /api/v1/account`, `/api/v1/oauth/*`.
- Session or `st_live_` (never `st_oauth_`): `GET /api/v1/me` (omits `email` for `st_live_` tokens), `GET /api/v1/kit`, `POST /api/v1/kit/items`, `DELETE /api/v1/kit/items/:id`, `POST /api/v1/kit/merge`.
