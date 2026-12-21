# Skilltome v1.1 — Flight Deck

| Phase | Scope | Status | Automated Gate | Independent Review | Notes |
|---|---|---|---|---|---|
| Phase 1 | Real SkillSpector v2.12.0 + `pr-inspect.js` + Stage 2 v1.1 + `teams` fix | `done` | **58/58 pass** + live `skillspector==2.12.0` & `skillevaluator==1.5.0` verified | Round 2 **CLEAN** (0 Critical/High/Medium) | Committed @ `7f6d83d` |
| Phase 2 | Wave 1 Catalog Expansion (61 → 124 SkillSpector-verified abilities, 13 verticals, 8 Agent Teams) | `done` | **61/61 pass** + 128 Astro pages + 248 bundles | Round 2 **CLEAN** (0 Critical/High/Medium) | 20 v1 items honestly quarantined by real SkillSpector |
| Phase 3 | Multi-vertical 23-repo crawler + Official MCP Registry adapter + `ingest-issue.js` + Node 22 CI | `done` | **61/61 pass** + cloud `discover-catalog.yml` running (`50720629859`) | Round 2 **CLEAN** (0 Critical/High/Medium) | Pinned SkillSpector SHA `c7958a3268d9498644b22edb75d0f051bbc8cbfc` |
| Phase 4 | Standalone `skilltome` npm staging + `release.yml` + `trust.astro` + `smoke-test.mjs` + live Cloudflare deploy | `done` | **10/10 live cloud smoke tests PASS** + cloud `release.yml` dry-run **SUCCESS** (`50720633104`) | Round 2 **CLEAN** (0 Critical/High/Medium) | Modal/detail-sheet layout redesigned & redeployed |

## Live Cloud Infrastructure (Personal Accounts ONLY)
- **Storefront (Cloudflare Pages):** `https://skilltome.xyz` (project `skilltome`, 128 pages + 248 `.skill`/`.zip` bundles + Catalog API v1)
- **Hosted MCP Worker (Cloudflare Workers):** `https://mcp.skilltome.xyz` (version `8cf1d259-0bfe-4b5c-9f51-c58e54131be5`, bound to D1 `TELEMETRY_DB`)
- **Cloudflare D1:** `kisuke-telemetry` (`5e20eaa9-bb1f-4dbc-bd9f-dfaedd22d3ec`, migrations up to date, old smoke-test row cleaned → `events: 0`, `daily_rows: 0`)
- **GitHub Repos:** `https://github.com/sidart10/skilltome` (`main`) & `https://github.com/sidart10/skilltome-originals` (MIT @ `5c132ccf45d9ffc5277e91c4872dbad3a0bcc291`)
- **Cloud GitHub Actions:**
  - `release.yml` (`skip_deploy=true`): **`completed / success`** — `https://github.com/sidart10/skilltome/actions/runs/50720633104` (Node 22 + Python 3.12 + real pinned SkillSpector v2.12.0 + SkillEvaluator 1.5.0 + 61/61 tests + full 124-item compile + post-compile invariant check + 128 Astro pages)
  - `discover-catalog.yml` (`dry_run=true`): `https://github.com/sidart10/skilltome/actions/runs/50720629859` (verified Node 22 + Python 3.12 + SkillSpector install; running crawler scan)

## UI Polish Applied (2026-12-20)
- **Modal & standalone `/ability/[id]` detail sheet redesign:** Replaced the 140px wasted left icon rail with a compact horizontal `.fm-sheet-header` medallion lockup (`76px` desktop / `56px` mobile) and full-width single-column `.fm-sheet-content` below.
- **Unified `InstallPopover` hierarchy:** Moved `Full MCP & setup guide →` into the header row, eliminated competing double white primary buttons (one clear `.fm-btn-primary` + secondary `.fm-btn-glass` row per app), added live `Copied install prompt ✓` feedback, and wired `onDownload` telemetry on My Kit downloads.
- Zero raw color literals introduced (all 61/61 tests pass incl. design-kit & storefront token checks; 128 Astro pages built in 1.25s).

## Optional Owner-Only Credentials (Not Yet Configured)
1. `CLOUDFLARE_API_TOKEN` & `CLOUDFLARE_ACCOUNT_ID` GitHub Actions secrets → enables 1-click deploys via `release.yml` (`skip_deploy=false`).
2. `ANTHROPIC_API_KEY` GitHub Actions secret → enables live Stage 2 Haiku (`rubricVersion: "1.1"`) grading/auto-tagging in CI (~$1–$3 per 100 fresh abilities, content-hash cached).
3. `npm login` + `npm run stage:npm -w @skilltome/cli` → publishes standalone zero-dep unscoped `skilltome` CLI to npm.
