# Skilltome MCP Distribution & Client Verification Record

Last updated: 2026-12-21

## Hosted Endpoints
- Public + optional auth: `https://mcp.skilltome.xyz/mcp`
- OAuth-first authenticated: `https://mcp.skilltome.xyz/mcp/personal`
- Protected-resource metadata: `https://mcp.skilltome.xyz/.well-known/oauth-protected-resource/mcp/personal`
- Authorization-server metadata: `https://mcp.skilltome.xyz/.well-known/oauth-authorization-server`

## Client Verification Matrix

A client is marked **Verified** only after a live happy path has been executed against production and recorded here.

| Client | Auth Mode | Status | Date | Notes / What Was Called |
|---|---|---|---|---|
| **T3 Code / Antigravity (`skilltome` MCP)** | Public (`/mcp`) | Verified | 2026-12-21 | `list_categories` (124 abilities, 13 categories), `search_abilities(query="video", platform="antigravity")`, `inspect_ability(id="audio-transcriber")`, `get_my_kit` (clean auth error). Authenticated token mode pending user minting `st_live_...`. |
| **Isolated OAuth 2.1 DCR + PKCE Client (live Node probe)** | OAuth 2.1 (`/mcp/personal`) & `st_live_` (`/mcp`, `/mcp/personal`) | Verified | 2026-12-21 | Ephemeral QA user (`usr_qa_mcp_*`, deleted cleanly): DCR (`POST /oauth/register`), PKCE S256 (`POST /oauth/token`), `initialize` (`2025-11-25` + `_meta`), `get_my_kit` empty guidance (2 text items), `save_to_kit`, `get_my_kit`, `remove_from_kit`, `refresh_token` rotation, RFC 7009 revoke (`401 invalid_token`), `st_live_` CRUD + revoke (`401`), 10 zero-PII rows in `mcp_call_logs`. Final D1 counts unchanged (`users: 1, kits: 1, kit_items: 2, active_tokens: 0, active_oauth_tokens: 0, oauth_clients: 0`). |
| **Claude.ai Custom Connector** | OAuth 2.1 (`/mcp/personal`) | Untested | — | Requires owner browser sign-in click-through on Claude.ai after deploy. |
| **ChatGPT Custom Connector** | OAuth 2.1 (`/mcp/personal`) | Untested | — | Requires owner browser sign-in click-through in ChatGPT Developer Mode after deploy. |
| **Claude Code (`/mcp` HTTP)** | OAuth 2.1 or `st_live_` | Untested | — | Run `claude mcp add --transport http skilltome https://mcp.skilltome.xyz/mcp/personal` |
| **MCP Inspector** | OAuth 2.1 (DCR) | Untested | — | Point at `https://mcp.skilltome.xyz/mcp/personal` (callback `http://127.0.0.1:6276/oauth/callback`). |
| **Cursor / VS Code** | Public or OAuth 2.1 | Untested | — | Native `cursor:` / `vscode:` / `vscode-insiders:` redirect schemes allowed in DCR/CIMD. |

## Directory Listings

| Listing | State | Date | Update Trigger |
|---|---|---|---|
| Public website (`/setup`) | Live | 2026-12-21 | Updated with `/mcp`, `/mcp/personal`, Codex TOML, and all 7 tools |
| npm package (`skilltome`) | `0.1.0` published (`0.1.1` staged) | 2026-12-21 | Owner manual publish (`skilltome-cli-publish` expires Dec 27, 2026) |
| Official MCP Registry | Not submitted | — | Submit after owner OAuth client proof & explicit go |
| Glama / Smithery / Claude / ChatGPT directories | Not submitted | — | Submit after owner live OAuth verification & explicit go |
