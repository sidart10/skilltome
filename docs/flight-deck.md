# Skilltome v1.1 — Flight Deck

| Phase | Scope | Status | Automated Gate | Independent Review | Notes |
|---|---|---|---|---|---|
| Phase 1 | Real SkillSpector v2.12.0 + `pr-inspect.js` + Stage 2 v1.1 + `teams` fix | `done` | **58/58 pass** + live `skillspector==2.12.0` & `skillevaluator==1.5.0` verified | Round 2 **CLEAN** (0 Critical/High/Medium; 7 minor Low notes) | Committed locally on `main` (no push/deploy/paid LLM calls) |
| Phase 2 | Wave 1 Catalog Expansion (61 → 120–150 abilities, 12+ verticals, 6–10 Agent Teams) | `pending` | — | — | Ready to start next |
| Phase 3 | Discovery Crawler (25–30 repos + Official MCP Registry + Node 22) + `ingest-issue` | `pending` | — | — | Can run after/alongside Phase 2 |
| Phase 4 | Public `skilltome` CLI bundle + `release.yml` + ops cleanup | `pending` | — | — | Requires Phases 2 & 3 |

## Phase 1 Evidence (2026-12-20)
- `npm test` in `app/`: **58/58 passing** across all 8 workspaces (`catalog` 6, `cli` 6, `crawler` 1, `design-kit` 4, `inspector` 12, `schema` 11, `mcp-worker` 10, `web` 8).
- Live `uv` temp venv (`skillspector==2.12.0` + `skillevaluator==1.5.0` on Python 3.12):
  - Clean `brand-keeper`: `nvidia-skillspector` risk `0/100`, `nvidia-skillevaluator` 6/6 harnesses `native`, `publish` (`86/100`).
  - Non-skill MCP without root `SKILL.md`: staging shim ran cleanly, `nvidia-skillspector` risk `0/100`, `leakedTempDirs: 0`.
  - Malicious SSH/AWS exfil fixture: `nvidia-skillspector` risk `59/100` (4 findings), `reject`.
  - `packages/catalog/src/pr-inspect.js --files registry/skills/brand-keeper.json --offline --require-external-cli --no-llm`: exit `0`, Markdown report emitted `SkillSpector 0/100 (pass)`.
- Fresh independent review:
  - Round 1 found 1 Critical (`1.1-haiku` vs `SEMVER_SHORT_RE`), 4 High, 8 Medium, 1 Low — all fixed.
  - Round 2 re-check: **CLEAN — zero findings above Low** (7 minor residual Low notes deferred cleanly: trim-before-dash in `baseRef`, strict numeric `craftScore`, `ETIMEDOUT` warning, `lstatSync` on `skill.md`, `</untrusted_submission>` delimiter escaping, CommonMark backtick edge case, stale `'1.1-haiku'` JSDoc + array `securityVerdict` + transient reject caching + `--diff-filter=AMT`).

## Current Active Context
- **Active branch:** `main` (Phase 1 committed locally; not pushed to `origin/main`)
- **Plan:** `docs/plans/v1.1-trust-and-catalog-expansion.md`
- **Production untouched:** No `git push`, no `wrangler deploy`, no `npm publish`, no live Anthropic API spend.
