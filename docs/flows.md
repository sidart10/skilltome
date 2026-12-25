# Skilltome Load-Bearing Flows

Security- and operations-relevant journeys across `apps/web`, `apps/mcp-worker`, Cloudflare D1 (`skilltome-db`), and external providers. For the static access matrix see [docs/permissions.md](permissions.md).

## 1. Public Browse, Search, Download & Anonymous Telemetry

- **Actor:** Anonymous visitor (no sign-in required)
- **Precondition:** None
- **Sequence:**
  1. Browser loads static `apps/web/dist/index.html` (18 SSR cards) and fetches minified `/api/v1/catalog-index.json` (`apps/web/src/components/SkilltomeGallery.tsx`).
  2. Clicking a card or opening `/ability/[id]` fetches `/api/v1/abilities/<id>.json` (cached client-side in `apps/web/src/lib/ability-cache.ts`). Bundle downloads hit `/bundles/<id>.{skill,zip,mcpb}` (or external vendor links for `remote-mcp` / `marketplace-listing`).
  3. Gallery fires `POST https://mcp.skilltome.xyz/api/v1/telemetry/event` (`keepalive: true`) unless `navigator.doNotTrack === '1'`.
- **Authz & deny cases:** Public; rate-limited in `apps/mcp-worker/src/telemetry.js`. Invalid `abilityId`/`eventType`/`platform` rejected with `400`; `DNT: 1` returns `204` without writing.
- **Trust boundaries:** Browser → Pages (static); Browser → Worker (CORS public wildcard).
- **Side effects:** Increments aggregate counter in `telemetry_daily` (zero IP, cookie, or user id).

## 2. Better Auth OAuth Sign-In, Legal Consent & Guest-to-Cloud Kit Merge

- **Actor:** Visitor signing in with GitHub or Google
- **Precondition:** `GITHUB_CLIENT_ID`/`SECRET` or `GOOGLE_CLIENT_ID`/`SECRET` configured on Worker; user accepts current Terms/Privacy version.
- **Sequence:**
  1. `AccountControl.tsx` saves `LEGAL_LAST_UPDATED_ISO` in `sessionStorage['skilltome-consent-pending']` and calls `POST /api/auth/sign-in/social`.
  2. Worker (`apps/mcp-worker/src/auth.js`, Better Auth + Drizzle D1) creates PKCE state in `verification` and redirects to GitHub/Google.
  3. Provider returns to `https://mcp.skilltome.xyz/api/auth/callback/{github,google}`; Better Auth upserts `user` + `account` (encrypts upstream OAuth tokens) and writes `session` + cookie (`HttpOnly; Secure; SameSite=Lax; Domain=.skilltome.xyz`, `90d` sliding expiry).
  4. Client posts `POST /api/v1/account/consent` with `{ accepted: true, legalVersion }` (`apps/mcp-worker/src/worker.js:649-695`).
  5. Client posts guest `localStorage['skilltome-my-kit']` IDs to `POST /api/v1/kit/merge` (`apps/mcp-worker/src/kits.js:347`) and clears `localStorage`.
- **Authz & deny cases:**
  - `POST /api/v1/account/consent`: session cookie only (`403` for `st_live_` / `st_oauth_`), CSRF `Origin` must pass `isTrustedCookieMutation` (`403`), `legalVersion` must exist in `ALLOWED_LEGAL_VERSIONS` (`400`).
  - `POST /api/v1/kit/merge`: session or `st_live_` (`401` if unauthenticated, `403` for `st_oauth_`).
- **Trust boundaries:** Browser → Worker → GitHub/Google OAuth → D1.
- **Side effects:** Writes `user`, `account`, `session`, `verification`, `kits`, `kit_items`. Clears guest `localStorage`.

## 3. Cloud My Kit CRUD & Public/Private Sharing

- **Actor:** Signed-in user (session or `st_live_`) for mutations; anyone for public kit reads
- **Precondition:** User owns one `kits` row (`user_id UNIQUE`, `is_public = 0` Private by default).
- **Sequence:**
  1. `GET /api/v1/kit`, `POST /api/v1/kit/items`, `DELETE /api/v1/kit/items/:id` (`apps/mcp-worker/src/kits.js`, `worker.js:753-892`).
  2. Visibility/name toggle via `PATCH /api/v1/kit` (`is_public: 0 | 1`).
  3. Anyone opens `https://skilltome.xyz/kit?id=<slug>`, which calls `GET /api/v1/kits/:slug` (falls back to D1-independent curated Starter Kits in `@skilltome/schema`).
- **Authz & deny cases:** `PATCH /api/v1/kit` is browser-session + CSRF only (`403` for `st_live_`). Private Kits return `404` on `GET /api/v1/kits/:slug`. Unknown `abilityId` rejected on add.
- **Trust boundaries:** Browser / client → Worker → D1.
- **Side effects:** Mutates `kits` / `kit_items`. Public toggle exposes Kit name, owner display name, and saved ability IDs at `/kit?id=<slug>`.

## 4. Personal MCP Token Lifecycle (`st_live_`)

- **Actor:** Signed-in browser user on `/account`
- **Precondition:** Valid Better Auth session cookie + trusted `Origin`.
- **Sequence:**
  1. `POST /api/v1/tokens` (`apps/mcp-worker/src/tokens.js:9-51`) generates `st_live_<48 hex>`, stores only `token_prefix` + SHA-256 `token_hash` via atomic guarded `INSERT` enforcing `MAX_ACTIVE_TOKENS = 10`.
  2. Raw token is returned **once** in `201` JSON and never readable again.
  3. `GET /api/v1/tokens` returns metadata only (no hashes or raw tokens).
  4. `DELETE /api/v1/tokens/:id` sets `revoked_at` scoped to `AND user_id = ?`.
- **Authz & deny cases:** Browser-session + CSRF only; `st_live_` and `st_oauth_` tokens receive `403` (prevents token self-minting or escalation). Missing/foreign token id returns `404`.
- **Trust boundaries:** Browser → Worker → D1 (`mcp_tokens`).
- **Side effects:** Writes/updates `mcp_tokens`. Revocation takes effect immediately on next request.

## 5. OAuth 2.1 DCR / CIMD Flow (PKCE S256 & Zero-Drop Rotation)

- **Actor:** External MCP client (e.g., Claude, ChatGPT, VS Code, MCP Inspector) + signed-in user
- **Precondition:** Client uses RFC 7591 DCR (`POST /oauth/register`) or an `https://` CIMD `client_id`.
- **Sequence:**
  1. Client fetches `/.well-known/oauth-protected-resource/mcp/personal` and `/.well-known/oauth-authorization-server`.
  2. For DCR, `POST /oauth/register` inserts into `oauth_clients` (durable rate limit `10/hr` per HMAC-bucketed IP, `200/day` global). For CIMD, `resolveOAuthClient` (`apps/mcp-worker/src/oauth.js:458`) fetches HTTPS metadata with private/reserved IP blocklist, `redirect: 'error'`, `5s` timeout, and `16 KB` cap.
  3. Client redirects user to `GET /oauth/authorize` (`oauth.js:600`); Worker validates redirect URI (exact match, RFC 8252 §7.3 loopback ephemeral port allowed), S256 PKCE, `resource`, and scopes (`kit:read`, `kit:write`), then redirects `302` to `https://skilltome.xyz/oauth/authorize`.
  4. `OAuthConsent.tsx` fetches `GET /api/v1/oauth/context` and posts approval to `POST /api/v1/oauth/approve`, issuing a single-use hashed code in `oauth_codes` (`5m` TTL).
  5. Client calls `POST /oauth/token` (`authorization_code`) to receive a `24h` `st_oauth_` access token and `90d` sliding refresh token (`family_id` tracked in `oauth_tokens`).
  6. Subsequent `refresh_token` rotations allow a **`30s` concurrent retry leeway** (max `3` uses) and keep the previous access token valid for a **`60s` in-flight grace window**.
  7. Explicit revoke (`POST /oauth/revoke` or `DELETE /api/v1/oauth/grants/:id` from `/account`) clears `rotated_at = NULL` and revokes the whole `family_id` immediately (zero grace).
- **Authz & deny cases:** Approval/grant routes require browser session + CSRF (`403` for bearer tokens). Replayed codes or delayed refresh replays (>30s or >3 uses) revoke that device's `family_id`. D1 outages return `503 temporarily_unavailable` + `Retry-After: 5` (never `400 invalid_grant`).
- **Trust boundaries:** AI client → Worker; Browser → Worker; Worker → external CIMD host.
- **Side effects:** Writes `oauth_clients`, `oauth_codes`, `oauth_tokens`.

## 6. MCP JSON-RPC Calls & `load_ability`

- **Actor:** Anonymous or authenticated MCP client
- **Precondition:** Client posts JSON-RPC `2.0` (`2025-11-25`, `2025-06-18`, or `2025-03-26`) to `POST /mcp` or `POST /mcp/personal`.
- **Sequence:**
  1. `apps/mcp-worker/src/worker.js:1943-2289` resolves optional/required auth (`allowOAuth: true`, checking audience matches the endpoint).
  2. `handleMcpRequest` (`apps/mcp-worker/src/mcp.js`) validates tool arguments strictly (`additionalProperties: false`).
  3. Public tools (`search_abilities`, `inspect_ability`, `list_categories`, `get_install_guide`, `load_ability`) read cached catalog + lifecycle overrides (`ability_lifecycle`). `load_ability` fetches `PUBLIC_BASE_URL/s/<id>` with `redirect: 'manual'` and explicitly rejects 3xx redirects; refuses `quarantined`, `tombstoned`, and `removed` items.
  4. Personal tools (`get_my_kit`, `save_to_kit`, `remove_from_kit`) require `st_live_` or `st_oauth_` with `kit:read` / `kit:write` (or session cookie).
  5. `writeMcpCallLog` inserts one row into `mcp_call_logs` (zero args, outputs, emails, raw tokens, client secrets, or IPs).
- **Authz & deny cases:** `/mcp/personal` returns `401` + `WWW-Authenticate` when unauthenticated; invalid bearer headers return `401`; missing scope returns `403 insufficient_scope`; tool-level errors return HTTP `200` with `isError: true` and no `structuredContent`. `GET /mcp` with `Accept: text/event-stream` and `DELETE`/`PUT`/`PATCH` return `405`.
- **Trust boundaries:** AI client → Worker → `PUBLIC_BASE_URL/s/<id>` → D1.
- **Side effects:** Writes `mcp_call_logs`; `save_to_kit` / `remove_from_kit` mutate `kit_items`.

## 7. In-App `/submit` Repository Intake

- **Actor:** Signed-in user submitting a public GitHub repository pointer
- **Precondition:** Authenticated session + valid `Origin` + manifest passing schema/SPDX/proprietary checks.
- **Sequence:**
  1. `SubmitRepoForm.tsx` sends `POST /api/v1/submissions` (`apps/mcp-worker/src/worker.js:1016`, `submissions.js`).
  2. Worker enforces durable per-IP rate limiting, `32 KB` body cap, allowlisted field canonicalization, catalog + partial-unique D1 deduplication (`status IN ('queued', 'issue_opened')`), and markdown sanitization.
  3. Inserts into `submissions`. If `GITHUB_SUBMISSIONS_TOKEN` is configured (and under `20` GitHub issues/day), calls GitHub REST API to open a public issue on `sidart10/skilltome` (`ability-submission`, `stage-1-gate`). Otherwise returns a pre-filled `fallbackIssueUrl`.
  4. When a maintainer applies `ready-for-pr`, `.github/workflows/ingest-submission.yml` runs isolated inspection (Job 1) and opens/updates a single-file manifest PR (Job 2).
- **Authz & deny cases:** Unauthenticated (`401`, includes `fallbackIssueUrl` if manifest parses validly), `st_live_` / `st_oauth_` (`403` on both `POST` and `GET /api/v1/submissions`), duplicate (`409`), disallowed license/path (`400`), rate limit (`429`, per-IP + `5/hr` per-user durable limit).
- **Trust boundaries:** Browser → Worker → D1 → GitHub Issues API → GitHub Actions.
- **Side effects:** Writes `submissions`; optionally creates a public GitHub Issue.

## 8. Self-Serve Account Deletion

- **Actor:** Signed-in browser user clicking *Delete account* on `/account`
- **Precondition:** Valid Better Auth session cookie + trusted `Origin`.
- **Sequence:**
  1. `DELETE /api/v1/account` (`apps/mcp-worker/src/worker.js:698-750`).
  2. Deletes user's `submissions`, deletes account-linked `mcp_call_logs`, deletes `user` (cascading `session`, `account`, `kits`, `kit_items`, `mcp_tokens`, `oauth_codes`, `oauth_tokens`).
  3. Forwards Better Auth clear-cookie headers so browser session ends immediately.
- **Authz & deny cases:** Browser-session + CSRF only (`403` for `st_live_` / `st_oauth_`).
- **Trust boundaries:** Browser → Worker → D1.
- **Side effects:** Permanent D1 removal of user records. (Public GitHub issues already created via `/submit` remain on GitHub and can be edited/closed there.)

## 9. Admin Lifecycle Quarantine, Kill Switch, Budget & FTS5 Sync

- **Actor:** Maintainer or CI workflow (`discover-catalog.yml`)
- **Precondition:** `Authorization: Bearer <ADMIN_API_TOKEN>` (configured secret length `>= 24`).
- **Sequence:**
  1. `verifyAdminBearerToken` (`apps/mcp-worker/src/worker.js:145-174`) rejects `st_live_` / `st_oauth_` prefixes and checks SHA-256 constant-time equality.
  2. Handles `GET/PUT /api/v1/admin/config/auto-merge` (`runtime_config`), `GET /api/v1/admin/lifecycle`, `PUT /api/v1/admin/lifecycle/:id` (`ability_lifecycle` + invalidates 15s cache), `GET /api/v1/admin/budget`, `POST /api/v1/admin/budget/record` (`budget_ledger`), `POST /api/v1/admin/quota/consume` (`quota_counters`), and `POST /api/v1/admin/catalog/sync` (`abilities_mirror` + `abilities_fts`, rejects empty wipes unless `allowEmpty: true`).
- **Authz & deny cases:** Returns `503` if `ADMIN_API_TOKEN` is unset/`<24` chars; `401` on missing/invalid/user/OAuth tokens.
- **Trust boundaries:** Operator/CI → Worker → D1.
- **Side effects:** Immediate suppression (`410` on bundles/docs/API, `isError: true` on `load_ability`) for quarantined/removed abilities; toggles `auto_merge_enabled`; updates budget/quota/search mirror rows.
