# AGENTS.md — Skilltome Monorepo Guide

Public MIT repository for **Skilltome** (`https://skilltome.xyz`, `https://mcp.skilltome.xyz`, `npx skilltome`).
`CLAUDE.md` is a symlink to this file so Claude Code, Codex, Antigravity, and other agents read one source of truth.

## Monorepo Map

| Path | Package / Role |
|---|---|
| `apps/web/` | `@skilltome/web` — Astro 5 static storefront + React 19 islands (`skilltome.xyz`, Cloudflare Pages) |
| `apps/mcp-worker/` | `@skilltome/mcp-worker` — Cloudflare Worker hosting `/mcp`, `/mcp/personal`, Better Auth, OAuth 2.1, Kits, Telemetry & D1 (`skilltome-db`) |
| `packages/schema/` | `@skilltome/schema` — Manifest validator, Catalog API v1 validator, permissive SPDX allowlist, blocked paths, Starter Kits |
| `packages/design-kit/` | `@skilltome/design-kit` — Canonical OKLCH `--fm-*` design tokens (`tokens.css`) and base glass primitives (`kit.css`) |
| `packages/inspector/` | `@skilltome/inspector` — Stage 1 (SkillSpector `v2.12.0` + SkillEvaluator `1.5.0`) and cached Stage 2 audit pipeline |
| `packages/catalog/` | `@skilltome/catalog` — Upstream fetcher, catalog compiler, PR inspector, issue ingester, upstream drift checker |
| `packages/crawler/` | `@skilltome/crawler` — Scheduled multi-repo & Official MCP Registry discovery crawler (`src/sources.json`) |
| `packages/cli/` | `@skilltome/cli` — Standalone unscoped `skilltome` CLI + zero-workspace-dep npm staging script |
| `registry/` | SHA-pinned pointer manifests (`skills/`, `plugins/`, `mcps/`, `agents/`, `teams/`, `routines/`) — no third-party code committed |
| `scripts/` | Production smoke test (`scripts/smoke-test.mjs`) |
| `docs/` | Contracts, distribution matrix, and plans |

## Authoritative Docs (Read On Demand)

- `CONTEXT.md` — Domain glossary and locked architectural invariants
- `DEPLOY.md` — Cloudflare Pages/Worker/D1 & npm release runbook
- `docs/mcp-contract.md` — Dual MCP endpoints, OAuth 2.1 rotation, error layers, observability
- `docs/mcp-distribution.md` — Live client verification matrix & directory status

## Non-Negotiable Invariants

1. **Public MIT hygiene:** Never commit secrets, `.env*`, `.dev.vars`, `.codex/`, `.claude/settings.local.json`, `.cache/`, private filesystem paths, personal emails, or internal employer details.
2. **OKLCH tokens only (`apps/web`):** Use `--fm-*` custom properties defined in `packages/design-kit/tokens.css`, `kit.css`, or `apps/web/src/styles/app.css`. Zero raw hex, `rgb()`, `rgba()`, `hsl()`, or `hsla()` literals; enforced by `apps/web/test/storefront.test.js`.
3. **Pointer-first permissive registry:** Every manifest pins a 40-char commit SHA and an allowlisted permissive SPDX license. Never redistribute blocked proprietary document-skills (`docx`, `pdf`, `pptx`, `xlsx` variants).
4. **CSP parity:** `npm run build -w @skilltome/web` runs `apps/web/scripts/check-csp.mjs`. Any inline script change must match `apps/web/public/_headers`.
5. **MCP/OAuth boundary:** `st_oauth_...` tokens are accepted only on `/mcp` and `/mcp/personal` (`allowOAuth` disabled on all `/api/v1/*` routes). Keep `mcp_call_logs` strictly PII-free.
6. **GitHub Actions security contract:** Every `.github/workflows/*.yml` file must declare top-level `permissions: {}`, pin every `uses:` to a 40-char commit SHA, set `persist-credentials: false` on every checkout, never interpolate `${{` inside `run:`, and pass no `env:` block to `npm test`. Enforced by `packages/catalog/test/catalog.test.js`.
7. **Tooling & safety:** Use `/opt/homebrew/bin/wrangler` (or `wrangler` on PATH) rather than `npx wrangler`. Never bypass Git commit signing. Never publish to npm, deploy to Cloudflare, mutate live D1 data, or enable paid API spend without explicit maintainer confirmation.

## Common Commands

```bash
npm test                                    # Full test suite across all 8 workspaces
npm run build:catalog                       # Compile catalog.json, security-reports.json & everyday bundles
npm run build -w @skilltome/web             # Astro static build + CSP hash verification
npm run check:outdated                      # Check pinned registry SHAs against upstream GitHub HEADs
npm run stage:npm -w @skilltome/cli         # Stage standalone unscoped skilltome CLI tarball
npm run smoke-test -- --web-url https://skilltome.xyz --mcp-url https://mcp.skilltome.xyz
```

## Path-Scoped Rules & Repo-Ops Skills

- Path-scoped rules live in `.claude/rules/` (`web.md`, `mcp-worker.md`, `cli.md`, `registry.md`).
- Repo-ops skills live in `.agents/skills/` (symlinked from `.claude/skills`): `ability-reviewer`, `ability-importer`, `catalog-builder`, `release-checker`, `mcp-doctor`, `upstream-drift-check`.
