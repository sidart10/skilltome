# CONTEXT.md — Skilltome Domain & Architecture

## Core Ubiquitous Language

- **Ability:** The everyday storefront term for any installable AI extension listed in Skilltome across 5 component types: `skill`, `plugin`, `mcp` (MCP Server), `agent`, and `team` (Agent Teams, experimental).
- **Pointer Manifest:** A lightweight JSON entry in `registry/{skills,plugins,mcps,agents,teams}/<id>.json` referencing an upstream GitHub repository, safe relative path, pinned 40-character commit SHA, permissive SPDX license, everyday storefront copy, and cached audit results. Third-party code is never committed to this repo.
- **Harness / AI App:** Any AI assistant or coding agent that consumes Skilltome abilities. The storefront front-door switcher highlights 5 apps (`Claude`, `ChatGPT`, `Antigravity`, `Codex`, `Grokbot`); the CLI installs canonically to `.agents/skills/` with harness symlinks (including `.agent/skills/` for Antigravity, plus Claude Code, Codex, Cursor, OpenCode, and Gemini CLI adapters).
- **Stage 1 Gate:** Deterministic verification (real NVIDIA SkillSpector `v2.12.0` static risk rules, NVIDIA SkillEvaluator `1.5.0` compatibility matrix, permissive SPDX allowlist, blocked proprietary path check, 40-char SHA & Git blob verification, manifest schema).
- **Stage 2 Gate:** Content-hash-cached agentic inspection comprising an Agentic Security Auditor and a 5-axis 0–100 Anti-Slop Quality Judge (`>= 70` Listed, `>= 85` Featured) plus plain-English storefront copy translation.
- **Starter Kit:** Curated, collision-proof stack of verified abilities (`packages/schema/src/starter-kits.js`, browsable at `/kits`, served at `GET /api/v1/kits` and `/api/v1/kits/:slug`) installable in one command with zero sign-in required.
- **My Kit:** Saved collection of abilities. Guests persist locally in `localStorage` (`skilltome-my-kit`) with read-only `#kit=...` share previews; signed-in users sync to a Private-by-default cloud Kit in Cloudflare D1 (`skilltome-db`) via Better Auth (`90d` sliding sessions), revocable `st_live_` tokens, or OAuth 2.1 (`/mcp/personal`, `30s` refresh leeway, `60s` access grace).

## Locked Invariants

1. **Positioning v2 & everyday-first surface:** Lead with AI agent abilities, open-source tools, Starter Kits, and practical workflows — never expose terminal syntax, raw JSON, risk scores, or SHA hashes on primary storefront cards. Keep NVIDIA SkillSpector verification as quiet table stakes behind subtle badges, tooltips, tabs, and `/trust`.
2. **Permissive license boundary:** Only verified permissive licenses (`MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `CC0-1.0`, `CC-BY-4.0`) may enter the catalog. Never vendor or redistribute Anthropic's 13 proprietary document-skills (`docx`, `pdf`, `pptx`, `xlsx` variants).
3. **Single design kit (OKLCH only):** All visual values live in `packages/design-kit/tokens.css` using OKLCH only. `packages/design-kit/kit.css` and all `apps/web` surfaces compose from `--fm-*` tokens with zero raw color literals and zero undefined tokens.
4. **Strict CSP & auth boundaries:** Every inline script hash in `apps/web/dist` must match `apps/web/public/_headers` (`check-csp.mjs`). OAuth 2.1 access tokens (`st_oauth_...`) are accepted only on `/mcp` and `/mcp/personal` — never on REST `/api/v1/*`.
5. **Zero-cost static-first hosting:** Cloudflare Pages (`skilltome`) + Workers (`skilltome-mcp-worker`) + D1 (`skilltome-db`) free tier (`~$0/mo` fixed); Stage 2 LLM grading is strictly cached by `(contentHash, rubricVersion)`.
