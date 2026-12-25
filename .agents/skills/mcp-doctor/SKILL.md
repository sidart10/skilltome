---
name: mcp-doctor
description: Diagnose Skilltome's hosted MCP endpoints (/mcp, /mcp/personal), OAuth 2.1 discovery metadata, D1 migrations, and contract parity against docs/mcp-contract.md.
---

# MCP Doctor

Use this workflow when investigating MCP client issues, OAuth 2.1 rotation/session drops, or `apps/mcp-worker` changes.

## Steps

1. **Run local contract & OAuth suites:**
   - `npm test -w @skilltome/mcp-worker` (runs `worker.test.js`, `mcp-contract.test.js`, `oauth-mcp.test.js`).
2. **Check live endpoints (read-only):**
   - `curl -sS -o /dev/null -w "health=%{http_code}\n" https://mcp.skilltome.xyz/health`
   - `curl -sS https://mcp.skilltome.xyz/.well-known/oauth-protected-resource/mcp/personal`
   - `curl -sS https://mcp.skilltome.xyz/.well-known/oauth-authorization-server`
   - `curl -sS -i -X POST https://mcp.skilltome.xyz/mcp/personal -H "content-type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"ping"}'` — expect HTTP `401` with `WWW-Authenticate` header.
   - `curl -sS https://mcp.skilltome.xyz/api/v1/auth/providers`
3. **Verify D1 migrations (read-only):**
   - `wrangler d1 migrations list skilltome-db --config apps/mcp-worker/wrangler.jsonc --remote` (use installed `wrangler`, e.g., `/opt/homebrew/bin/wrangler` on Apple Silicon Homebrew, never `npx wrangler`).
   - Never run destructive queries or mutate user/Kit rows without explicit confirmation.
4. **Verify client contract parity:**
   - Cross-check tool names, error layers, grace windows (`30s` leeway / `60s` access grace / `90d` sliding refresh), and `allowOAuth` boundary against `docs/mcp-contract.md` and `docs/mcp-distribution.md`.
5. **Note on privacy:** Never print bearer tokens, client secrets, cookies, or user emails in diagnostic output.
