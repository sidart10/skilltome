# Skilltome System Architecture

Root reviewer document for Skilltome's monorepo, storefront (`apps/web`), hosted MCP & API backend (`apps/mcp-worker`), catalog verification pipeline, runtime services, and CI/CD workflows. For domain terms and locked invariants see [CONTEXT.md](../CONTEXT.md); for endpoint-level wire contracts see [docs/mcp-contract.md](mcp-contract.md).

## 1. Product & Feature Map

| Surface | URL / Package | Live Features |
|---|---|---|
| **Storefront (`apps/web`)** | `https://skilltome.xyz` (Cloudflare Pages) | Explore gallery (18 SSR cards + minified `/api/v1/catalog-index.json`, natural-intent search, category/type/creator/sort filters), 7-app native switcher (Claude, ChatGPT, Antigravity, Codex, Grokbot / Grok Build + Cursor, VS Code / Copilot), `/ability/[id]` detail pages + SkillSpector scan excerpts, `/grokbot` redirect, `/kits` curated Starter Kits, guest (`localStorage`) + Cloud My Kit (`/kit?id=<slug>`), `/account` (OAuth sign-in, Kit visibility, `st_live_` tokens, OAuth grants, submission history, self-serve deletion), `/oauth/authorize` consent UI, `/setup` guides, `/trust` live scan summary, `/submit` repo pointer intake, `/links` official hub, `/privacy`, `/terms`, `/404`, `/s/<id>` plain Markdown instructions, `/llms.txt` + 6 type shards + `/llms-full.txt`, `sitemap.xml`, `robots.txt`. |
| **Hosted MCP & Backend (`apps/mcp-worker`)** | `https://mcp.skilltome.xyz` (Cloudflare Worker + D1) | Dual Streamable HTTP MCP endpoints (`/mcp` public + optional auth, `/mcp/personal` OAuth-first) serving 8 tools (`search_abilities`, `inspect_ability`, `list_categories`, `get_install_guide`, `load_ability`, `get_my_kit`, `save_to_kit`, `remove_from_kit`); Better Auth GitHub/Google OAuth (`90d` sliding sessions); OAuth 2.1 DCR + CIMD PKCE S256 (`24h` access, `90d` sliding refresh, `30s` refresh leeway, `60s` access grace); revocable SHA-256 `st_live_` tokens; Cloud Kits & curated Starter Kits REST API; `/submit` → GitHub Issue intake; anonymous `telemetry_daily` & trending API; 5-state lifecycle suppression (`active`, `drift-hold`, `quarantined`, `tombstoned`, `removed`) + dynamic alias redirects; zero-PII `mcp_call_logs`; admin kill-switch/lifecycle/budget/quota/FTS5-sync API; 4 Cron orchestrators. |
| **Registry & Verification (`registry/`, `packages/{schema,inspector,catalog,crawler}`)** | Pointer manifests only (`sidart10/skilltome`) | 6 component types (`skill`, `plugin`, `mcp`, `agent`, `team`, `routine`) across `git`, `remote-mcp` ([ADR 0001](adr/0001-dual-mcp-source-model.md)), and `marketplace-listing` ([ADR 0003](adr/0003-hosted-marketplace-listings.md)). Stage 1 (NVIDIA SkillSpector `v2.12.0`, SkillEvaluator `1.5.0`, SPDX allowlist, blocked path fingerprints, 40-char SHA & Git blob verification) + content-hash-cached Stage 2 anti-slop judge (`>=70` Listed, `>=85` Featured). Scheduled discovery scouts, sub-skill tree expansion, canonical dedup, `.skill`/`.zip`/`.mcpb` bundler, PR inspector, issue ingester, and upstream drift checker. |
| **CLI (`packages/cli`)** | `skilltome` (`npx skilltome`) | Standalone unscoped package (`stage-npm-package.mjs` vendors zero workspace deps), lockfile (`skilltome.lock.json`), multi-harness install adapters, `sync --kit <slug|me>`. |
| **Official MCP Registry** | `io.github.sidart10/skilltome` | Listed via root [`server.json`](../server.json) pointing to `/mcp` and `/mcp/personal`. |

### Live vs. Held vs. Phase B (Gated OFF)

| Capability | Status | Details |
|---|---|---|
| Storefront, catalog, hosted MCP, OAuth 2.1, Kits, `/submit`, telemetry, Cron triggers | **Live** | Deployed on Cloudflare Pages (`skilltome`), Worker (`skilltome-mcp-worker`), and D1 (`skilltome-db`, migrations `0001`–`0009`). |
| Multi-client live MCP verification matrix | **In progress / Ready for human** | Tracked in [GitHub Issue #31](https://github.com/sidart10/skilltome/issues/31) and [docs/mcp-distribution.md](mcp-distribution.md). |
| `skilltome@0.2.1` npm publish & MCP Registry update | **Held** | Version prepared in `packages/cli/package.json`; held until end-to-end MCP client verification completes and the maintainer approves publishing. |
| Phase B D1 SQLite FTS5 (`ENABLE_D1_FTS_SEARCH`) | **Gated OFF** | Code & migration `0009_catalog_fts5.sql` exist (`apps/mcp-worker/src/catalog-fts.js`); defaults to `false` in `wrangler.jsonc` until ~1,000 items and maintainer approval. |
| Phase B R2 Bundle Serving (`ENABLE_R2_BUNDLES`, `BUNDLES_BUCKET`) | **Gated OFF** | Code exists (`apps/mcp-worker/src/r2-bundles.js`); defaults to `false` with no bucket bound until ~1,000 items and maintainer approval. |
| Email/password sign-in (`ALLOW_EMAIL_PASSWORD`) | **Disabled in prod** | Code exists in `apps/mcp-worker/src/auth.js:48-50`; defaults to `false` (GitHub/Google OAuth only). |
| AgentMail critical email alerts (`AGENTMAIL_ALERTS_ENABLED`) | **Disabled by default** | Code exists in `apps/mcp-worker/src/scheduler.js:465-499`; GitHub-first rolling issues are used unless explicitly enabled for `severity === 'critical'`. |

## 2. Monorepo Package Map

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
| `apps/mcp-worker/` | `@skilltome/mcp-worker` | Stateless Cloudflare Worker (`mcp.skilltome.xyz`) backing MCP, auth, OAuth 2.1, Kits, telemetry, submissions, lifecycle overrides, and Cron triggers. |
| `scripts/` | — | Production smoke tests (`smoke-test.mjs`), Anthropic OIDC exchange (`exchange-anthropic-oidc.mjs`), rollback dry-run (`rollback-dry-run.mjs`), and scaling benchmarks (`benchmark-scaling.mjs`). |

## 3. Catalog & Verification Pipeline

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

## 4. Runtime, Auth & Trust Boundaries

```mermaid
flowchart LR
  USER["Browser / Everyday User"] --> PAGES["Cloudflare Pages (skilltome.xyz)"]
  CLIENT["AI Apps (Claude, ChatGPT, Antigravity, Codex, Grokbot, VS Code)"] --> WORKER["Cloudflare Worker (mcp.skilltome.xyz)"]
  PAGES -->|"Auth, Kits, Search, Telemetry, /submit"| WORKER
  WORKER --> D1["Cloudflare D1 (skilltome-db, migrations 0001-0009)"]
  WORKER -->|"Cron triggers (workflow_dispatch)"| GHA["GitHub Actions (discover-catalog.yml)"]
  WORKER -->|"HTTPS probes"| RMCP["Vendor remote-mcp endpoints"]
```

- **Browser → Pages (`skilltome.xyz`):** Static HTML/JS/CSS only; zero secrets bundled client-side; strict CSP hashes (`check-csp.mjs`), HSTS, `X-Frame-Options: DENY`, and `frame-ancestors 'none'`.
- **Browser / AI Client → Worker (`mcp.skilltome.xyz`):**
  - Cross-subdomain Better Auth cookie (`HttpOnly; Secure; SameSite=Lax; Domain=.skilltome.xyz`, `90d` sliding expiry) with `Origin` CSRF validation (`isTrustedCookieMutation` in `apps/mcp-worker/src/worker.js:270`).
  - Revocable personal bearer tokens (`st_live_...`, SHA-256 hashed in `mcp_tokens`) accepted on `/mcp`, `/mcp/personal`, and selected REST `/api/v1/*` routes (omitting `email`, blocked `403` on account/token/grant/consent/submission mutations).
  - OAuth 2.1 access tokens (`st_oauth_...`, DCR or CIMD with PKCE S256) accepted **only** on `/mcp` and `/mcp/personal` (`allowOAuth` boundary — rejected on all REST `/api/v1/*` routes).
  - Admin bearer token (`ADMIN_API_TOKEN`, SHA-256 constant-time comparison in `apps/mcp-worker/src/worker.js:145-174`) accepted **only** on `/api/v1/admin/*`.
- **Worker → External Providers:** GitHub/Google OAuth callbacks, GitHub REST API (`/submit` issue creation, Cron `workflow_dispatch`, alert issues), vendor `remote-mcp` health probes, `PUBLIC_BASE_URL/s/<id>` fetch inside `load_ability` (`redirect: 'manual'`, rejects 3xx), and CIMD metadata fetch (`redirect: 'error'`, SSRF private-IP blocklist, `16 KB` cap).
- **Database (`skilltome-db`):** 25 tables across migrations `0001`–`0009` (24 tables + `abilities_fts` virtual table). SQLite has no RLS; ownership is enforced in code via `WHERE user_id = ?` (see [docs/permissions.md](permissions.md)).

## 5. CI/CD & Automation Workflows

Every file under `.github/workflows/` declares top-level `permissions: {}`, pins every `uses:` to a 40-char commit SHA, sets `persist-credentials: false`, avoids `${{` inside `run:`, and passes zero secret `env:` to `npm test` (enforced by `packages/catalog/test/catalog.test.js`).

| Workflow | Trigger | Purpose |
|---|---|---|
| `pr-gate.yml` | `pull_request`, `workflow_dispatch` | Required check `Test, Build, CSP & CLI Stage`: runs `npm test`, `@skilltome/web` build + CSP check, Chromium browser tests (`npm run test:browser`), and CLI staging dry-run. |
| `inspect-pr.yml` | `pull_request`, `workflow_dispatch` | Required check `Registry Inspection`: runs trusted `main` inspector + SkillSpector `v2.12.0` + SkillEvaluator `1.5.0` against extracted PR manifests; enforces `registry/` vs code split. |
| `generated-files-guard.yml` | `pull_request` (artifact paths) | Rejects generated catalog JSON / bundle commits from external forks. |
| `ingest-submission.yml` | Issue label `ready-for-pr`, `workflow_dispatch` | Split-job `/submit` issue validator & PR opener (isolated inspection job + PR publishing job). |
| `discover-catalog.yml` | `workflow_dispatch` (from Worker Cron / manual) | Discovery & SHA drift scanner with `$15/$25` spend circuit breakers, keyless Anthropic OIDC (`main` only), and dual `AUTO_MERGE_ENABLED` kill switch. |
| `release.yml` | `workflow_dispatch` | 4-way SHA-sharded live audit, catalog build, Pages + Worker deploy, smoke check, and automatic rollback on failure. |
| `prod-smoke-test.yml` | Daily schedule (`0 12 * * *`), `workflow_dispatch` | Runs `scripts/smoke-test.mjs` against live production URLs. |
| `upstream-outdated.yml` | Weekly schedule (`0 13 * * 1`), `workflow_dispatch` | Checks pinned manifest SHAs against upstream HEADs and updates the rolling drift issue. |

## 6. Known Risks & Assumptions

- **SQLite D1 has no row-level security:** Multi-tenant isolation relies entirely on `WHERE user_id = ?` checks in `apps/mcp-worker/src/{kits,tokens,oauth,submissions,worker}.js`. Any new user-owned query must bind `user.id` explicitly.
- **Catalog cache & Pages origin separation:** `wrangler.jsonc` mounts the Worker on `mcp.skilltome.xyz`, while `skilltome.xyz` serves static Cloudflare Pages directly. Lifecycle suppression takes effect immediately on Worker routes (`/mcp`, `/api/v1/*`, `/bundles/*`, `/s/*` via Worker) and relies on the 120s `CATALOG_URL` cache (`15s` lifecycle cache) in `apps/mcp-worker/src/worker.js:110-112`.
- **`ALLOWED_LEGAL_VERSIONS` deploy coupling:** `apps/web/src/lib/legal.ts` (`LEGAL_LAST_UPDATED_ISO`) must match an entry in `ALLOWED_LEGAL_VERSIONS` (`apps/mcp-worker/src/worker.js:117`). When bumping legal versions, deploy the Worker before or alongside Pages so consent writes do not return `400`.
- **Unverified MCP consumer clients:** Several consumer hosts remain `Untested` in [docs/mcp-distribution.md](mcp-distribution.md) (tracked in [Issue #31](https://github.com/sidart10/skilltome/issues/31)).
- **Branch protection vs. auto-merge:** `main` requires `1` approving review with `enforce_admins: true`, so automated discovery PRs wait for a human approval before merging.
- **Conditional doc skip:** No embedded user-facing agent runtime exists inside Skilltome — CI inspection and scheduled discovery pipelines are documented here and in [docs/cron.md](cron.md) (no separate `automation.md`).

## 7. Related Documents

- **Core system docs:** [docs/flows.md](flows.md) · [docs/permissions.md](permissions.md) · [docs/variables.md](variables.md)
- **Conditional system docs:** [docs/cron.md](cron.md) · [docs/seo.md](seo.md) · [docs/emails.md](emails.md)
- **Contracts & distribution:** [docs/mcp-contract.md](mcp-contract.md) · [docs/mcp-distribution.md](mcp-distribution.md)
- **Service & package READMEs:** [`apps/mcp-worker/README.md`](../apps/mcp-worker/README.md) · [`apps/web/README.md`](../apps/web/README.md) · [`packages/design-kit/README.md`](../packages/design-kit/README.md) · [`registry/README.md`](../registry/README.md)
- **Domain, operations & onboarding:** [CONTEXT.md](../CONTEXT.md) · [DEPLOY.md](../DEPLOY.md) · [docs/onboarding.md](onboarding.md) · [CONTRIBUTING.md](../CONTRIBUTING.md)
