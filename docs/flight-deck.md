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

## v1.2 Wave 1 — Hardening, Antigravity, Live SkillSpector Visuals & `/submit` Redesign (`0986d1f`)
- **Full-repo audit hardening (H1–H6, M1–M9, L1–L9):** Lockfile path-traversal defense (`assertSafeTargetPath`), Official MCP Registry `server.json` parsing & removal of fake `@skilltome-mcp/*`, uncontrolled `/ability/[id]` switcher + telemetry, bounded/encoded CLI fetches, Worker `day`-spoofing fix + 120s catalog cache + `DNT: 1`, `/submit` pending-SHA resolution + 13 canonical categories, keyboard/focus a11y, mobile overflow fixes, Stage 2 executable-file prioritization, `.skilltome-materialized.json` exclusion, `--strict` compile gate, `LICENSE` (MIT), Node 24-compatible Actions (`@v7`/`@v9`), and Cloudflare `_headers` (`must-revalidate`, `nosniff`, `Referrer-Policy`).
- **Logos & 5-app front-door switcher:** Replaced placeholder icons in `PlatformLogo.tsx` with verified official monochrome `currentColor` SVGs (`Claude`, `ChatGPT`, `Antigravity`, `Codex`, `Grokbot`, `NVIDIA`). Removed `Cursor` from front-door pills and replaced `Gemini` with first-class `Antigravity` across Web, MCP Worker, CLI (`--agent antigravity` targeting `.agent/skills/`), and all 124 compiled manifests.
- **Live NVIDIA SkillSpector `v2.12.0` visuals:** Persisted full finding telemetry + 317 line-numbered code excerpts into `security-reports.json` (`47` clean, `77` reviewed, `maxRisk: 49`, `0` critical/high) and `/api/v1/abilities/[id].json`. Added `SecurityScanPanel.tsx` + `AbilityDetailTabs.tsx` (`Overview` | `Security scan` | `Compatibility`) across `/ability/[id]`, quick-view modal, and `/trust` live dashboard.
- **Modal & `/submit` polish:** Fixed modal `×` overlap on desktop & mobile, tightened hero/card/medallion spacing, and rebuilt `/submit` with `GlassDropdown` and a transparent 3-step pipeline card.
- **Live verified (`https://skilltome.xyz` / `https://bbf6d9af.skilltome.pages.dev`, Worker `f2aa4e40-c280-4f29-b2c9-a1c70dec8aa6`):** All 8 test suites passed, 128 Astro pages built, **10/10** smoke checks passed, live `Cache-Control: public, max-age=0, must-revalidate`, live `audio-transcriber.json` `securityReport` verified (`scanner: "2.12.0"`, `risk: 29`, `obs: 4`, `snippetLen: 3`, `agCompat: "native"`), MCP `notifications/cancelled=202`, `antigravity` guide verified, `copilot-cli` guide fixed, `DNT: 1` returns `204`.

## Next Up — Wave 2 (Better Auth on Cloudflare Worker + D1)
- Better Auth (`nodejs_compat` + D1 Drizzle/Kysely adapter) with GitHub + Google OAuth, cross-subdomain `.skilltome.xyz` session cookie, `apiKey`/MCP auth plugin (`get_my_kit`, `save_to_kit`, `remove_from_kit`), cloud-synced **My Kit** + shareable `/kit/<slug>`, and direct in-app `POST /api/v1/submissions` + D1 tracking.
