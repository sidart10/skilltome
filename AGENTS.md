# Skilltome

Public MIT monorepo for Skilltome: the storefront (`https://skilltome.xyz`), the hosted MCP server (`https://mcp.skilltome.xyz`) and the `skilltome` CLI (`npx skilltome`).

Before you start, find your task under "When you are" and open what it names.

## Always

1. **This repo is public.** Never commit secrets, `.env*`, `.dev.vars`, `.codex/`, `.claude/settings.local.json`, `.cache/`, private filesystem paths, personal emails or anything about an employer.
2. **Ask the maintainer first.** Never publish to npm, deploy to Cloudflare, change live D1 data or turn on paid API spend without an explicit go for that one action.
3. **Commits stay signed.** Never bypass Git commit signing.

## When you are

| When you are | The rule that is easy to miss | Open first |
|---|---|---|
| changing `apps/web/` or `packages/design-kit/` | Colours come only from `--fm-*` tokens. An inline script change must match the hashes in `apps/web/public/_headers`. | `.agents/rules/web.md` |
| changing `apps/mcp-worker/` | `st_oauth_` tokens work only on `/mcp` and `/mcp/personal`. `mcp_call_logs` never stores arguments, outputs, emails, tokens or IP addresses. | `.agents/rules/mcp-worker.md`, `docs/mcp-contract.md` |
| changing `registry/`, or `schema`, `inspector`, `catalog` or `crawler` under `packages/` | Third-party code is never copied in: a manifest only points to it, and a Git source pins a 40-character commit and an allowlisted license. One pull request never mixes `registry/` changes with `schema`, `inspector` or `catalog` code. | `.agents/rules/registry.md` |
| changing `packages/cli/` | Every fetched file is checked against its Git blob hash and for path traversal. | `.agents/rules/cli.md` |
| changing `.github/workflows/` | Every workflow must pass the contract test in `packages/catalog/test/catalog.test.js`. | `.agents/rules/workflows.md` |
| deploying, releasing or rolling back | Use the installed `wrangler`, never `npx wrangler`. | `DEPLOY.md` |
| using a domain term or changing the architecture | Some decisions are locked. | `CONTEXT.md`, `docs/adr/` |

Step-by-step procedures (importing or reviewing a listing, building the catalog, checking a release, diagnosing the MCP server, checking pinned commits against upstream) are skills in `.agents/skills/`.

## Where things live

| Path | What it is |
|---|---|
| `apps/web/` | `@skilltome/web`: Astro storefront with React islands, on Cloudflare Pages |
| `apps/mcp-worker/` | `@skilltome/mcp-worker`: Cloudflare Worker for `/mcp`, `/mcp/personal`, sign-in, OAuth, Kits, telemetry and the D1 database |
| `packages/schema/` | `@skilltome/schema`: manifest and Catalog API validators, license allowlist, blocked paths, Starter Kits |
| `packages/design-kit/` | `@skilltome/design-kit`: design tokens (`tokens.css`) and base styles (`kit.css`) |
| `packages/inspector/` | `@skilltome/inspector`: the two-stage safety and quality audit |
| `packages/catalog/` | `@skilltome/catalog`: upstream fetcher, catalog compiler, pull request inspector, issue ingester, upstream drift checker |
| `packages/crawler/` | `@skilltome/crawler`: scheduled discovery crawler |
| `packages/cli/` | `@skilltome/cli`: the `skilltome` CLI and its npm staging script |
| `registry/` | Pointer manifests, one folder per ability type |
| `scripts/` | Production smoke test, rollback dry run and other ops scripts |

## Commands

```bash
npm test                                    # Every workspace's tests
npm run build:catalog                       # Compile catalog.json, security-reports.json and the bundles
npm run build -w @skilltome/web             # Astro build, then the CSP hash check
npm run check:outdated                      # Compare pinned registry commits with upstream
npm run stage:npm -w @skilltome/cli         # Stage the standalone CLI package in .cache/npm-stage/
npm run smoke-test -- --web-url https://skilltome.xyz --mcp-url https://mcp.skilltome.xyz
```

## Where docs live

- `CONTEXT.md`: domain terms and locked architecture decisions
- `DEPLOY.md`: deploy, release and rollback runbook
- `docs/mcp-contract.md`: the two MCP endpoints, OAuth, error layers and logging
- `docs/mcp-distribution.md`: which clients are verified, and directory listings
- `docs/adr/`: decision records, one file per decision
- `docs/plans/`: version plans
- `docs/flight-deck.md`: phase status and review history
