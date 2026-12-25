# Skilltome System Architecture

Overview of Skilltome's monorepo structure, catalog verification pipeline, runtime services, and CI/CD workflows. For domain terms and locked invariants see [CONTEXT.md](../CONTEXT.md); for endpoint-level contracts see [docs/mcp-contract.md](mcp-contract.md).

## 1. Monorepo Package Map

```mermaid
flowchart TD
  REG["registry/ (pointer manifests only)"]
  SCHEMA["@skilltome/schema"]
  DK["@skilltome/design-kit"]
  INSP["@skilltome/inspector"]
  CAT["@skilltome/catalog"]
  CRAWL["@skilltome/crawler"]
  CLI["skilltome (@skilltome/cli)"]
  WEB["@skilltome/web (Astro 5 + React 19)"]
  WORKER["@skilltome/mcp-worker (Cloudflare Worker)"]
  SCRIPTS["scripts/ (smoke, OIDC, rollback, bench)"]

  REG --> CAT
  SCHEMA --> INSP
  SCHEMA --> CAT
  SCHEMA --> CRAWL
  SCHEMA --> CLI
  SCHEMA --> WEB
  SCHEMA --> WORKER
  INSP --> CAT
  INSP --> CRAWL
  DK --> WEB
  CAT --> WEB
  SCRIPTS --> WEB
  SCRIPTS --> WORKER
```

| Path | Package | Responsibility |
|---|---|---|
| `registry/` | — | Pointer-only JSON manifests across 6 subdirs (`skills/`, `plugins/`, `mcps/`, `agents/`, `teams/`, `routines/`). Zero vendored third-party code. |
| `packages/schema/` | `@skilltome/schema` | Manifest and Catalog API validators, SPDX allowlist, blocked proprietary paths, SHA-256 fingerprints, canonical keys, harnesses, and Starter Kits. |
| `packages/design-kit/` | `@skilltome/design-kit` | OKLCH-only Liquid Glass tokens (`tokens.css`) and primitives (`kit.css`) with 1:1 dark-mode parity and WCAG contrast tests. |
| `packages/inspector/` | `@skilltome/inspector` | Stage 1 (SkillSpector `v2.12.0`, SkillEvaluator `1.5.0`, SPDX, Git blob checks) and content-hash-cached Stage 2 security + anti-slop judge (Anthropic OIDC / deterministic). |
| `packages/catalog/` | `@skilltome/catalog` | Materializer, catalog compiler, split security report & short-doc emitter, `.skill`/`.zip`/`.mcpb` bundler, PR inspector, issue ingester, and upstream drift checker. |
| `packages/crawler/` | `@skilltome/crawler` | Scheduled discovery scouts, sub-skill tree expander, trust-tier classifier, and canonical deduplication. |
| `packages/cli/` | `skilltome` | Standalone unscoped CLI (`stage-npm-package.mjs` vendors zero workspace deps), lockfile (`skilltome.lock.json`), and multi-harness adapters. |
| `apps/web/` | `@skilltome/web` | Static Astro 5 + React 19 storefront deployed to Cloudflare Pages (`skilltome.xyz`). |
| `apps/mcp-worker/` | `@skilltome/mcp-worker` | Stateless Cloudflare Worker (`mcp.skilltome.xyz`) hosting `/mcp`, `/mcp/personal`, Better Auth, OAuth 2.1 DCR/CIMD, Kits, telemetry, submissions, lifecycle overrides, and Cron triggers. |
| `scripts/` | — | Production smoke tests (`smoke-test.mjs`), Anthropic OIDC token exchange (`exchange-anthropic-oidc.mjs`), rollback dry-run (`rollback-dry-run.mjs`), and scaling benchmarks (`benchmark-scaling.mjs`). |

## 2. Catalog & Verification Pipeline

```mermaid
flowchart LR
  M["registry/{type}/{id}.json"] --> S1["Stage 1 (deterministic)"]
  S1 -->|"git: SkillSpector v2.12.0 + SkillEvaluator 1.5.0 + SPDX + SHA/blob"| S2["Stage 2 (cached by contentHash + rubric)"]
  S1 -->|"remote-mcp / marketplace-listing: metadata & live probes"| S2
  S2 -->|"craft >= 70 (Listed) / >= 85 (Featured)"| COMP["@skilltome/catalog compiler"]
  COMP --> DATA["catalog.json + security-reports/ + security-summary.json"]
  COMP --> DOCS["short-docs/ (/s/<id>)"]
  COMP --> BUNDLES["public/bundles/ (.skill / .zip / .mcpb, gitignored)"]
  DATA --> PAGES["Cloudflare Pages (skilltome.xyz)"]
  DOCS --> PAGES
  BUNDLES --> PAGES
```

- **Fail-closed gate:** PRs modifying `registry/**` are inspected against the trusted `main` branch inspector (`inspect-pr.yml`) and blocked if any item is withheld (`<70`), rejected, or mixes `registry/**` with `packages/{schema,inspector,catalog}/**`.
- **Hosted pointers:** `remote-mcp` ([ADR 0001](adr/0001-dual-mcp-source-model.md)) and `marketplace-listing` ([ADR 0003](adr/0003-hosted-marketplace-listings.md)) ship no source code, never claim `sourceScanned: true`, and are scored with the deterministic hosted rubric (`HOSTED_RUBRIC_VERSION`, capped at `82`).
- **Split artifacts:** Per-item `security-reports/<id>.json` and compact `security-summary.json` keep page payloads small while `index.html` renders 18 SSR cards backed by minified `/api/v1/catalog-index.json`.

## 3. Runtime Architecture

```mermaid
flowchart LR
  USER["Browser / Everyday User"] --> PAGES["Cloudflare Pages (skilltome.xyz)"]
  CLIENT["AI Apps (Claude, ChatGPT, Antigravity, Codex, Grokbot, VS Code)"] --> WORKER["Cloudflare Worker (mcp.skilltome.xyz)"]
  PAGES -->|"Auth, Kits, Search, Telemetry, /submit"| WORKER
  WORKER --> D1["Cloudflare D1 (skilltome-db, migrations 0001-0009)"]
  WORKER -->|"Cron triggers (workflow_dispatch)"| GHA["GitHub Actions (discover-catalog.yml)"]
  WORKER -->|"HTTPS probes"| RMCP["Vendor remote-mcp endpoints"]
```

- **Dual MCP endpoints:** `/mcp` (public catalog + optional auth) and `/mcp/personal` (OAuth-first authenticated). See [docs/mcp-contract.md](mcp-contract.md) for all 8 tools and strict auth boundaries (`st_oauth_` tokens never access REST `/api/v1/*`).
- **Database (`skilltome-db`):** Drizzle + Better Auth (`user`, `session`, `account`, `verification`, `rate_limit`), Kits (`kits`, `kit_items`), tokens & OAuth (`mcp_tokens`, `oauth_clients`, `oauth_codes`, `oauth_tokens`), submissions, telemetry, lifecycle/orchestration (`ability_lifecycle`, `budget_ledger`, `canonical_aliases`, `quota_counters`, `remote_mcp_health`, `runtime_config`, `scheduler_runs`, `seen_repos`), and Phase B FTS5 mirror (`abilities_mirror`, `abilities_fts` — gated OFF until approved at ~1,000 items).
- **Cloudflare Cron triggers (`apps/mcp-worker/wrangler.jsonc`):** `0 3 * * *` (cleanup), `17 4 * * *` (`remote-mcp` probes + `official-sync`), `23 14 * * *` (quota check + `viral-scout`), `37 5 * * SUN` (deep audit dry-run).

## 4. CI/CD & Automation Workflows

Every file under `.github/workflows/` declares top-level `permissions: {}`, pins every `uses:` to a 40-char commit SHA, sets `persist-credentials: false`, avoids `${{` inside `run:`, and passes zero secret `env:` to `npm test` (enforced by `packages/catalog/test/catalog.test.js`).

| Workflow | Trigger | Purpose |
|---|---|---|
| `pr-gate.yml` | `pull_request`, `workflow_dispatch` | Required check `Test, Build, CSP & CLI Stage`: runs `npm test`, `@skilltome/web` build + CSP check, and CLI staging dry-run. |
| `inspect-pr.yml` | `pull_request`, `workflow_dispatch` | Required check `Registry Inspection`: runs trusted `main` inspector + SkillSpector `v2.12.0` + SkillEvaluator `1.5.0` against extracted PR manifests; enforces `registry/` vs code split. |
| `generated-files-guard.yml` | `pull_request` (artifact paths) | Rejects generated catalog JSON / bundle commits from external forks. |
| `ingest-submission.yml` | Issue label `ready-for-pr`, `workflow_dispatch` | Split-job `/submit` issue validator & PR opener (isolated inspection job + PR publishing job). |
| `discover-catalog.yml` | `workflow_dispatch` (from Worker Cron / manual) | Discovery & SHA drift scanner with `$15/$25` spend circuit breakers, keyless Anthropic OIDC (`main` only), and dual `AUTO_MERGE_ENABLED` kill switch. |
| `release.yml` | `workflow_dispatch` | 4-way SHA-sharded live audit, catalog build, Pages + Worker deploy, smoke check, and automatic rollback on failure. |
| `prod-smoke-test.yml` | Daily schedule, `workflow_dispatch` | Runs `scripts/smoke-test.mjs` against live production URLs. |
| `upstream-outdated.yml` | Weekly schedule, `workflow_dispatch` | Checks pinned manifest SHAs against upstream HEADs and updates the rolling drift issue. |
