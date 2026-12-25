# Skilltome MCP Distribution & Client Verification Record

Last updated: 2026-12-24

## Hosted Endpoints
- Public + optional auth: `https://mcp.skilltome.xyz/mcp`
- OAuth-first authenticated: `https://mcp.skilltome.xyz/mcp/personal`
- Protected-resource metadata: `https://mcp.skilltome.xyz/.well-known/oauth-protected-resource/mcp/personal`
- Authorization-server metadata: `https://mcp.skilltome.xyz/.well-known/oauth-authorization-server`

## Client Verification Matrix

A client is marked **Verified** only after a live happy path has been executed against production and recorded here. Current hosted endpoints expose **8 MCP tools** (5 public + 3 personal Kit tools). Historical entries below preserve the tool counts verified on their recorded dates.

| Client | Auth Mode | Status | Date | Notes / What Was Called |
|---|---|---|---|---|
| **T3 Code / Antigravity (`skilltome` MCP)** | Public (`/mcp`) & `st_live_` (`/mcp/personal`) | Verified | 2026-12-21 | Public `/mcp` verified (`list_categories` 124/13, `search_abilities`, `inspect_ability`, clean auth error on `get_my_kit`). Authenticated `/mcp/personal` verified live via encrypted T3 Code `Authorization: Bearer` secret on protocol `2025-11-25` (`list_categories` 124/13, `get_my_kit(platform="antigravity")` returned real cloud Kit `6uap5asd` with `audio-transcriber` & `browser-pilot`, `auth_kind: token`, `200 ok`, `mcp_tokens.last_used_at` updated). Note: T3 Code's own local `127.0.0.1` OAuth callback server closed early on browser OAuth (both DCR + PKCE codes succeeded on Skilltome's side). |
| **Isolated OAuth 2.1 DCR + PKCE Client (live Node probe)** | OAuth 2.1 (`/mcp/personal`) & `st_live_` (`/mcp`, `/mcp/personal`) | Verified | 2026-12-21 | Ephemeral QA user (`usr_qa_mcp_*`, deleted cleanly): DCR (`POST /oauth/register`), PKCE S256 (`POST /oauth/token`), `initialize` (`2025-11-25` + `_meta`), `get_my_kit` empty guidance (2 text items), `save_to_kit`, `get_my_kit`, `remove_from_kit`, `refresh_token` rotation, RFC 7009 revoke (`401 invalid_token`), `st_live_` CRUD + revoke (`401`), 10 zero-PII rows in `mcp_call_logs`. Final D1 counts unchanged (`users: 1, kits: 1, kit_items: 2, active_tokens: 0, active_oauth_tokens: 0, oauth_clients: 0`). |
| **Claude.ai Custom Connector** | OAuth 2.1 (`/mcp/personal`) | Untested | — | Requires owner browser sign-in click-through on Claude.ai after deploy. |
| **ChatGPT Custom Connector** | OAuth 2.1 (`/mcp/personal`) | Untested | — | Requires owner browser sign-in click-through in ChatGPT Developer Mode after deploy. |
| **Claude Code (`/mcp` HTTP)** | OAuth 2.1 or `st_live_` | Untested | — | Configured in user scope (`claude mcp add --transport http --scope user skilltome https://mcp.skilltome.xyz/mcp/personal`); ready for interactive `/mcp` login. |
| **MCP Inspector** | OAuth 2.1 (DCR) | Verified | 2026-12-21 | Verified live via `@modelcontextprotocol/inspector@2.20.0` (Streamable HTTP `2025-11-25`) against `https://mcp.skilltome.xyz/mcp/personal` with browser OAuth 2.1 DCR + PKCE S256 via `https://skilltome.xyz/oauth/authorize` (`kit:read kit:write` consent UI, callback `http://127.0.0.1:6284/oauth/callback`): `tools/list` (7/7), `list_categories` (156/13), `get_my_kit(platform="antigravity")` returned Kit `6uap5asd` (`audio-transcriber`, `browser-pilot`), D1 `mcp_call_logs` recorded `auth_kind: oauth`, `200 ok`, and `/account` Connected MCP Apps **Revoke** immediately rejected subsequent `get_my_kit` calls (grant count `1 -> 0` after reload, Kit and `st_live_` token untouched). |
| **Codex** | Public or OAuth 2.1 | Untested | — | Requires live client verification against `/mcp` and `/mcp/personal` (tracked in [Issue #31](https://github.com/sidart10/skilltome/issues/31)). |
| **Grok Build (Cursor)** | Public or OAuth 2.1 | Untested | — | Native `cursor:` redirect scheme allowed in DCR/CIMD; pending live check ([Issue #31](https://github.com/sidart10/skilltome/issues/31)). |
| **VS Code** | Public or OAuth 2.1 | Untested | — | Native `vscode:` / `vscode-insiders:` redirect schemes allowed in DCR/CIMD; pending live check ([Issue #31](https://github.com/sidart10/skilltome/issues/31)). |

## Directory Listings

| Listing | State | Date | Update Trigger |
|---|---|---|---|
| Public website (`/setup`) | Live | 2026-12-21 | Updated with `/mcp`, `/mcp/personal`, Codex TOML, and all 8 tools |
| npm package (`skilltome`) | `0.2.0` published (`latest`) | 2026-12-22 | Standalone unscoped CLI updated for Platform v2 schema (`llm-reviewed`, `routine`, `remote-mcp`, `Zlib`, `grok-build`, `daily-grokbot-kit`) |
| Official MCP Registry | Live (`io.github.sidart10/skilltome` `v0.1.1`) | 2026-12-22 | `status: active`, `isLatest: true`, `publishedAt: 2026-12-22T08:14:48Z` — [query](https://registry.modelcontextprotocol.io/v0.1/servers?search=skilltome) |
| Glama / Smithery / Claude / ChatGPT directories | Not submitted | — | Submit after owner live OAuth verification & explicit go |

## Updating a Published Version (Official MCP Registry)

Root [`server.json`](../server.json) conforms to `2025-12-11/server.schema.json` (`io.github.sidart10/skilltome`, version `0.1.1`, both Streamable HTTP remotes `/mcp` and `/mcp/personal`, GitHub repo ID `1504940743`).

To publish a new version later (bump `version` in `server.json` first):

```bash
mcp-publisher validate
mcp-publisher login github
mcp-publisher publish
```
