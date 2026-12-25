---
trigger: model_decision
description: Apply when changing files under apps/mcp-worker/
paths:
  - "apps/mcp-worker/**"
---

# MCP Worker & D1 Rules

- **Cloudflare resources:** Worker `skilltome-mcp-worker` (`https://mcp.skilltome.xyz`), D1 database `skilltome-db` (`migrations/0001_*.sql` through `0009_*.sql`). Always use the installed `wrangler` binary on `PATH` (`/opt/homebrew/bin/wrangler` on Apple Silicon Homebrew), never `npx wrangler`.
- **Dual MCP endpoints:**
  - `POST /mcp` — public catalog + optional `st_live_` / `st_oauth_` (audience `https://mcp.skilltome.xyz/mcp`).
  - `POST /mcp/personal` — OAuth-first authenticated endpoint (audience `https://mcp.skilltome.xyz/mcp/personal`).
- **Strict auth boundaries:** Never accept `st_oauth_...` tokens on REST `/api/v1/*` routes (`allowOAuth` stays limited to `/mcp` and `/mcp/personal`). Never mint, list, or revoke tokens or read user emails inside MCP tools.
- **Persistent sessions & zero-drop OAuth 2.1:** Preserve Better Auth 90-day sliding idle sessions (forwarding slid `Set-Cookie` headers while preserving clear-cookies on `DELETE /api/v1/account`), 24-hour access tokens, 90-day sliding refresh tokens, 30s concurrent refresh leeway (max 3 retries), 60s in-flight access grace window, instant zero-grace explicit revocation, and `503 temporarily_unavailable` on D1 outages.
- **Zero-PII observability:** `mcp_call_logs` must never store arguments, outputs, emails, raw tokens, client secrets, raw `User-Agent`, or IP addresses. Keep `docs/mcp-contract.md` and `apps/web/src/pages/privacy.astro` in sync with any schema or route change.
- **Verification:** Run `npm test -w @skilltome/mcp-worker` (covers `worker.test.js`, `mcp-contract.test.js`, and `oauth-mcp.test.js`). Never mutate live D1 rows or deploy without explicit maintainer confirmation.
