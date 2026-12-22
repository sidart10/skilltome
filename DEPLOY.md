# Skilltome — Production Deployment & Release Runbook

Personal side project (~$0/mo fixed on Cloudflare Pages + Workers + D1 free tier).
Verify `wrangler whoami` and `npm whoami` point to the intended maintainer accounts before running any deploy or publish command.

On macOS with Homebrew, invoke `/opt/homebrew/bin/wrangler` (or `wrangler` if it is on `PATH`) rather than `npx wrangler`.

## 1. Provision Cloudflare D1 Database

```bash
cd apps/mcp-worker
wrangler d1 create skilltome-db
# Copy the returned database_id into apps/mcp-worker/wrangler.jsonc
wrangler d1 migrations apply skilltome-db --remote
```

## 2. Deploy Hosted MCP Worker (`mcp.skilltome.xyz`)

```bash
cd apps/mcp-worker
wrangler deploy
```

## 3. Compile Catalog + Everyday Bundles & Deploy Storefront to Cloudflare Pages

```bash
npm run build:catalog
npm run build -w @skilltome/web
wrangler pages deploy apps/web/dist --project-name skilltome --branch main
```

Alternatively, trigger the gated GitHub Actions workflow `.github/workflows/release.yml` (`workflow_dispatch`, with `skip_deploy=false`) after ensuring `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets are configured.

## 4. Run Production Smoke Tests

```bash
node scripts/smoke-test.mjs \
  --web-url https://skilltome.xyz \
  --mcp-url https://mcp.skilltome.xyz
```

## 5. Stage & Publish Standalone `skilltome` CLI

```bash
npm run stage:npm -w @skilltome/cli
(cd .cache/npm-stage/skilltome && npm pack --dry-run)
# Only after explicit maintainer confirmation:
# (cd .cache/npm-stage/skilltome && npm publish --access public)
```

## 6. Automated Workflows

- Push to `main` activates PR gates (`pr-gate.yml`, `inspect-pr.yml`, `generated-files-guard.yml`), daily production smoke checks (`prod-smoke-test.yml`), weekly upstream SHA drift reporting (`upstream-outdated.yml`), and weekly discovery PRs (`discover-catalog.yml`).
- Optional: add `ANTHROPIC_API_KEY` as a repo secret to enable live Haiku Stage 2 grading (cached by content hash).
- Trigger `.github/workflows/discover-catalog.yml` once with `dry_run=true` before relying on scheduled Monday 06:00 UTC PRs.
